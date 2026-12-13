import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { createTestDb } from "../helpers/db";
import { seedAnsweredInterview } from "../helpers/interview";
import { addMember, enableAi, makeProject, signUp } from "../helpers/world";
import { createAuth } from "@/lib/auth";
import { ForbiddenError } from "@/lib/access";
import type { Db } from "@/lib/db";
import { jobs, ticketEmbeddings, tickets } from "@/lib/db/schema";
import type { runRoleAgent } from "@/lib/ai/run-agent";
import { createDraft, getActorCtx, performAction } from "@/lib/tickets/service";
import { editTicket } from "@/lib/tickets/edit";
import { submitTicket, type ReviewDeps } from "@/lib/review/pipeline";
import { summarizeTicket } from "@/lib/review/summary";
import { NO_TARGET } from "@/lib/tickets/targets";
import { MAX_ATTEMPTS, runPending } from "@/lib/jobs/queue";
import { handlers } from "@/lib/jobs/handlers";
import { ADMIN_ACTION_NEED, requireAdminAccess } from "@/lib/projects/admin-access";
import { INDEX_TIMEOUT_MS, indexTicket, reindexProject, runIndexJob } from "@/lib/search/index-ticket";
import { createSearchClient, type SearchClient } from "@/lib/search/client";

const afterSpy = vi.hoisted(() => ({ calls: 0 }));
// kickJobs()는 after()로 큐를 돌린다. 호출 횟수만 센다(실제로 돌리지는 않음).
vi.mock("next/server", () => ({ after: () => void afterSpy.calls++, connection: async () => {} }));

type Run = typeof runRoleAgent;
const SUMMARY = { summary: "요약문", fields: [{ key: "steps", value: "클릭" }], fillRate: 0.5, urgencyNote: null };
const deps = (): ReviewDeps => ({
  runRoleAgent: (async () => ({ output: SUMMARY, steps: [], usage: { inputTokens: 1, outputTokens: 1 }, traceId: null })) as Run,
});

/** 호출 횟수를 세는 가짜 검색 클라이언트. */
function fakeClient(model = "m-1") {
  const calls = { analyze: 0, embed: 0, lastText: "", kinds: [] as string[] };
  const c: SearchClient = {
    async analyze(texts) {
      calls.analyze++;
      calls.lastText = texts[0];
      return texts.map(() => ["로그인", "안", "되", "다"]);
    },
    async embed(texts, kind) {
      calls.embed++;
      calls.kinds.push(kind);
      return { model, vectors: texts.map(() => [0.1, 0.2, 0.3]) };
    },
  };
  return { c, calls };
}
const nullClient = (enabled: boolean): SearchClient => ({ enabled, analyze: async () => null, embed: async () => null });

describe("검색 색인 (PGlite)", () => {
  let db: Db;
  let close: () => Promise<void>;
  let w: Awaited<ReturnType<typeof world>>;

  async function world(db: Db) {
    const auth = createAuth(db);
    const lead = await signUp(auth, "lead@i.com", "리드");
    const dev = await signUp(auth, "dev@i.com", "개발");
    const req = await signUp(auth, "req@i.com", "요청자");
    const { project, orgId } = await makeProject(db, auth, "idx-proj", lead.id, { isDemo: true });
    await enableAi(db, project.id, lead.id);
    await addMember(auth, orgId, dev.id, "developer");
    await addMember(auth, orgId, req.id, "requester");
    return { lead, dev, req, project };
  }

  const draft = () =>
    createDraft(db, { projectId: w.project.id, authorId: w.req.id, title: "로그인이 안 돼요", body: "버튼을 눌러요", category: "defect", urgency: "normal" });
  async function submit() {
    const d = await draft();
    const t = await performAction(db, { ticketId: d.id, expectedVersion: d.version, action: { type: "submit", target: NO_TARGET }, actor: await getActorCtx(db, w.project.id, w.req.id) });
    return t;
  }
  const indexJobs = async (ticketId: string) =>
    (await db.select().from(jobs).where(eq(jobs.kind, "ticket.index"))).filter((j) => (j.payload as { ticketId: string }).ticketId === ticketId);
  const get = async (id: string) => (await db.select().from(tickets).where(eq(tickets.id, id)))[0];
  const emb = async (id: string) => (await db.select().from(ticketEmbeddings).where(eq(ticketEmbeddings.ticketId, id)))[0];

  beforeAll(async () => {
    ({ db, close } = await createTestDb());
    w = await world(db);
  });
  afterAll(async () => close());

  test("색인하면 토큰(공백 연결)과 passage 벡터가 저장된다", async () => {
    const t = await submit();
    const { c, calls } = fakeClient();
    expect(await indexTicket(db, t.id, c)).toBe("indexed");
    expect((await get(t.id)).searchTokens).toBe("로그인 안 되 다");
    const e = await emb(t.id);
    expect(e).toMatchObject({ model: "m-1", dim: 3, projectId: w.project.id, embedding: [0.1, 0.2, 0.3] });
    expect(e.contentHash).toMatch(/^[0-9a-f]{64}$/);
    expect(calls.kinds).toEqual(["passage"]);
    expect(calls.lastText).toBe("로그인이 안 돼요\n버튼을 눌러요");
  });

  test("같은 내용으로 다시 돌리면 skipped이고 클라이언트를 부르지 않는다", async () => {
    const t = await submit();
    const { c, calls } = fakeClient();
    await indexTicket(db, t.id, c);
    expect(await indexTicket(db, t.id, c)).toBe("skipped");
    expect(calls.analyze + calls.embed).toBe(2);
  });

  test("본문을 고치면 다시 indexed", async () => {
    const t = await submit();
    const { c, calls } = fakeClient();
    await indexTicket(db, t.id, c);
    const before = (await emb(t.id)).contentHash;
    await editTicket(db, { ticketId: t.id, actorId: w.req.id, expectedVersion: t.version, patch: { body: "다른 내용" } });
    expect(await indexTicket(db, t.id, c)).toBe("indexed");
    expect((await emb(t.id)).contentHash).not.toBe(before);
    expect(calls.embed).toBe(2);
  });

  test("정리본이 있으면 글에 들어가고, 정리본이 바뀌면 다시 색인한다", async () => {
    const t = await submit();
    const { c, calls } = fakeClient();
    await indexTicket(db, t.id, c);
    await seedAnsweredInterview(db, t.id);
    await summarizeTicket(db, t.id, deps());
    expect(await indexTicket(db, t.id, c)).toBe("indexed");
    expect(calls.lastText).toContain("요약문");
  });

  test("client가 null을 주면 unavailable이고 아무것도 쓰지 않는다", async () => {
    const t = await submit();
    expect(await indexTicket(db, t.id, nullClient(true))).toBe("unavailable");
    expect(await emb(t.id)).toBeUndefined();
    expect((await get(t.id)).searchTokens).toBeNull();
  });

  test("제출 전 티켓은 색인하지 않는다(skipped, 호출 0회)", async () => {
    const d = await draft();
    const { c, calls } = fakeClient();
    expect(await indexTicket(db, d.id, c)).toBe("skipped");
    expect(calls.analyze + calls.embed).toBe(0);
  });

  test("모델이 바뀐 뒤 force면 해시가 같아도 새 모델로 다시 임베딩한다", async () => {
    const t = await submit();
    await indexTicket(db, t.id, fakeClient("m-1").c);
    const second = fakeClient("m-2");
    expect(await indexTicket(db, t.id, second.c)).toBe("skipped");
    expect(await indexTicket(db, t.id, second.c, { force: true })).toBe("indexed");
    expect((await emb(t.id)).model).toBe("m-2");
    expect(second.calls.embed).toBe(1);
  });

  test("작업 처리기: 설정 없음(no-op)이면 던지지 않고 끝, 설정했는데 실패면 던진다", async () => {
    const t = await submit();
    await expect(runIndexJob(db, { ticketId: t.id }, nullClient(false))).resolves.toBeUndefined();
    await expect(runIndexJob(db, { ticketId: t.id }, nullClient(true))).rejects.toThrow();
    // 환경 변수가 없을 때 만드는 실제 클라이언트는 enabled=false.
    expect(createSearchClient({ url: undefined, token: undefined }).enabled).toBe(false);
    expect(createSearchClient({ url: "http://x", token: "t" }).enabled).toBe(true);
  });

  test("ticket.index 작업이 실패하면 재시도 대기로 돌아간다", async () => {
    expect(MAX_ATTEMPTS).toBeGreaterThan(1);
    const t = await submit();
    const only = { "ticket.index": async (p: unknown, d: Db) => runIndexJob(d, p, nullClient(true)) };
    await runPending(db, only, 100);
    const [j] = await indexJobs(t.id);
    expect(j.status).toBe("pending");
    expect(j.attempts).toBe(1);
    expect(handlers["ticket.index"]).toBeTypeOf("function");
  });

  test("제출 액션 후 ticket.index 작업이 정확히 1건", async () => {
    const t = await submit();
    expect(await indexJobs(t.id)).toHaveLength(1);
  });

  test("AI 검토 경로(submitTicket)로 제출해도 1건", async () => {
    const d = await draft();
    await submitTicket(db, { ticketId: d.id, expectedVersion: d.version, actor: await getActorCtx(db, w.project.id, w.req.id), target: NO_TARGET });
    expect(await indexJobs(d.id)).toHaveLength(1);
  });

  test("초안 만들기·초안 상태에서는 작업이 없다", async () => {
    const d = await draft();
    expect(await indexJobs(d.id)).toHaveLength(0);
  });

  test("제출된 티켓의 제목·본문 수정은 작업을 더한다. 긴급도만 바꾸면 더하지 않는다", async () => {
    const t = await submit();
    const u = await editTicket(db, { ticketId: t.id, actorId: w.req.id, expectedVersion: t.version, patch: { title: "새 제목" } });
    expect(await indexJobs(t.id)).toHaveLength(2);
    await editTicket(db, { ticketId: t.id, actorId: w.req.id, expectedVersion: u.version, patch: { urgency: "high" } });
    expect(await indexJobs(t.id)).toHaveLength(2);
  });

  test("정리본 저장 때 작업이 1건 더 생긴다", async () => {
    const t = await submit();
    await seedAnsweredInterview(db, t.id);
    await summarizeTicket(db, t.id, deps());
    expect(await indexJobs(t.id)).toHaveLength(2);
  });

  test("reindexProject는 제출된 티켓마다 force 작업을 넣고 개수를 돌려준다", async () => {
    const { db: db2, close: close2 } = await createTestDb();
    try {
      const auth = createAuth(db2);
      const lead = await signUp(auth, "l@r.com", "리드");
      const req = await signUp(auth, "r@r.com", "요청자");
      const { project, orgId } = await makeProject(db2, auth, "re-proj", lead.id, { isDemo: true });
      await addMember(auth, orgId, req.id, "requester");
      const mk = (title: string) => createDraft(db2, { projectId: project.id, authorId: req.id, title, body: "b", category: "defect", urgency: "normal" });
      const a = await mk("a");
      await performAction(db2, { ticketId: a.id, expectedVersion: a.version, action: { type: "submit", target: NO_TARGET }, actor: await getActorCtx(db2, project.id, req.id) });
      await mk("초안");
      await db2.delete(jobs);
      expect(await reindexProject(db2, project.id)).toEqual({ queued: 1, alreadyQueued: 0 });
      const rows = await db2.select().from(jobs).where(and(eq(jobs.kind, "ticket.index")));
      expect(rows.map((r) => r.payload)).toEqual([{ ticketId: a.id, force: true }]);
    } finally {
      await close2();
    }
  });

  test("reindexProject는 한 번에 넣고 개수를 맞게 돌려주며, 두 번 눌러도 대기 중인 작업을 겹치지 않는다", async () => {
    const { db: db2, close: close2 } = await createTestDb();
    try {
      const auth = createAuth(db2);
      const lead = await signUp(auth, "l2@r.com", "리드");
      const req = await signUp(auth, "r2@r.com", "요청자");
      const { project, orgId } = await makeProject(db2, auth, "re-proj2", lead.id, { isDemo: true });
      await addMember(auth, orgId, req.id, "requester");
      const actor = await getActorCtx(db2, project.id, req.id);
      const ids: string[] = [];
      for (const title of ["a", "b", "c"]) {
        const d = await createDraft(db2, { projectId: project.id, authorId: req.id, title, body: "b", category: "defect", urgency: "normal" });
        await performAction(db2, { ticketId: d.id, expectedVersion: d.version, action: { type: "submit", target: NO_TARGET }, actor });
        ids.push(d.id);
      }
      await createDraft(db2, { projectId: project.id, authorId: req.id, title: "초안", body: "b", category: "defect", urgency: "normal" });
      // 제출 때 생긴 작업 중 a는 아직 대기(force 아님), b는 끝남, c는 실행 중
      const all = await db2.select().from(jobs).where(eq(jobs.kind, "ticket.index"));
      const jobOf = (id: string) => all.find((j) => (j.payload as { ticketId: string }).ticketId === id)!;
      await db2.update(jobs).set({ status: "done" }).where(eq(jobs.id, jobOf(ids[1]).id));
      await db2.update(jobs).set({ status: "running" }).where(eq(jobs.id, jobOf(ids[2]).id));

      expect(await reindexProject(db2, project.id)).toEqual({ queued: 1, alreadyQueued: 2 }); // b만 새로 넣고 a(대기)·c(실행 중)는 이미 있음
      expect(await reindexProject(db2, project.id)).toEqual({ queued: 0, alreadyQueued: 3 }); // 두 번째는 겹치지 않는다
      const open = (await db2.select().from(jobs).where(eq(jobs.kind, "ticket.index"))).filter((j) => j.status === "pending" || j.status === "running");
      expect(open).toHaveLength(3);
      // 대기 중이던 a 작업은 force로 바뀌어 모델이 바뀐 뒤에도 다시 만든다
      expect(open.find((j) => j.id === jobOf(ids[0]).id)?.payload).toEqual({ ticketId: ids[0], force: true });
      expect(open.filter((j) => (j.payload as { ticketId: string }).ticketId === ids[1]).map((j) => j.payload)).toEqual([{ ticketId: ids[1], force: true }]);
    } finally {
      await close2();
    }
  });

  test("색인 작업의 서비스 대기 시간은 45초(깨어나는 시간 포함)", () => {
    expect(INDEX_TIMEOUT_MS).toBe(45_000);
  });

  test("제출된 티켓의 제목·본문 수정은 작업 큐를 깨운다(kickJobs)", async () => {
    const t = await submit();
    const before = afterSpy.calls;
    await editTicket(db, { ticketId: t.id, actorId: w.req.id, expectedVersion: t.version, patch: { body: "고친 본문" } });
    expect(afterSpy.calls).toBe(before + 1);
  });

  test("AI를 쓸 수 없는 프로젝트에서 submitTicket으로 제출해도 작업 큐를 깨운다", async () => {
    const auth = createAuth(db);
    const lead = await signUp(auth, "noai-lead@i.com", "리드");
    const { project } = await makeProject(db, auth, "noai-proj", lead.id, { isDemo: true });
    const d = await createDraft(db, { projectId: project.id, authorId: lead.id, title: "AI 없음", body: "b", category: "defect", urgency: "normal" });
    const before = afterSpy.calls;
    await submitTicket(db, { ticketId: d.id, expectedVersion: d.version, actor: await getActorCtx(db, project.id, lead.id), target: NO_TARGET });
    expect(await indexJobs(d.id)).toHaveLength(1);
    expect(afterSpy.calls).toBe(before + 1);
  });

  test("다시 만들기는 리드만: 리드가 아니면 Forbidden", async () => {
    expect(ADMIN_ACTION_NEED.reindexSearch).toBe("lead");
    await expect(requireAdminAccess(db, w.project.id, w.dev.id, "lead")).rejects.toBeInstanceOf(ForbiddenError);
    await expect(requireAdminAccess(db, w.project.id, w.req.id, "lead")).rejects.toBeInstanceOf(ForbiddenError);
    await expect(requireAdminAccess(db, w.project.id, w.lead.id, "lead")).resolves.toBeTruthy();
  });
});
