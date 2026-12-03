import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { and, asc, eq } from "drizzle-orm";
import { createTestDb } from "../helpers/db";
import { seedAnsweredInterview } from "../helpers/interview";
import { addMember, enableAi, makeProject, signUp } from "../helpers/world";
import { createAuth } from "@/lib/auth";
import { ForbiddenError } from "@/lib/access";
import type { Db } from "@/lib/db";
import { aiJudgments, jobs, notifications, ticketEvents, ticketSummaries, tickets } from "@/lib/db/schema";
import type { runRoleAgent } from "@/lib/ai/run-agent";
import { deleteAiKey } from "@/lib/ai/keys";
import { NO_TARGET, type Target } from "@/lib/tickets/targets";
import { createDraft, getActorCtx, performAction } from "@/lib/tickets/service";
import { AiUnavailableError } from "@/lib/review/pipeline";
import { lastSummarizeFailure, requestRereview } from "@/lib/review/rereview";
import { summarizeTicket } from "@/lib/review/summary";
import { handlers } from "@/lib/jobs/handlers";
import { runPending } from "@/lib/jobs/queue";

vi.mock("next/server", () => ({ after: () => {}, connection: async () => {} }));

type Run = typeof runRoleAgent;
const SUMMARY = { summary: "새 요약이에요.", fields: [], fillRate: 0, urgencyNote: null };
const runner =
  (output: unknown = SUMMARY): Run =>
  (async () => ({ output, steps: [], usage: { inputTokens: 3, outputTokens: 4 }, traceId: null })) as Run;

describe("AI 다시 검토 (PGlite)", () => {
  let db: Db;
  let close: () => Promise<void>;
  let w: Awaited<ReturnType<typeof world>>;

  async function world(db: Db) {
    const auth = createAuth(db);
    const lead = await signUp(auth, "lead@x.com", "리드");
    const dev = await signUp(auth, "dev@x.com", "개발");
    const req = await signUp(auth, "req@x.com", "요청자");
    const req2 = await signUp(auth, "req2@x.com", "요청자2");
    const { project, orgId } = await makeProject(db, auth, "rr-proj", lead.id, { isDemo: true });
    await enableAi(db, project.id, lead.id);
    await addMember(auth, orgId, dev.id, "developer");
    await addMember(auth, orgId, req.id, "requester");
    await addMember(auth, orgId, req2.id, "requester");
    return { project, lead, dev, req, req2 };
  }

  beforeAll(async () => {
    ({ db, close } = await createTestDb());
    w = await world(db);
  });
  afterAll(async () => close());
  beforeEach(async () => {
    await db.delete(jobs);
  });

  /** 기본은 인터뷰 답변이 있는 제출 티켓. withInterview=false면 초안에서 바로 제출한 티켓. */
  async function submitted(target: Target = NO_TARGET, withInterview = true) {
    const d = await createDraft(db, { projectId: w.project.id, authorId: w.req.id, title: "제목", body: "본문", category: "defect", urgency: "normal" });
    const t = await performAction(db, {
      ticketId: d.id,
      expectedVersion: d.version,
      action: { type: "submit", target },
      actor: await getActorCtx(db, w.project.id, w.req.id),
    });
    if (withInterview) await seedAnsweredInterview(db, t.id);
    await db.delete(notifications).where(eq(notifications.ticketId, t.id)); // 제출 알림은 이 시험의 관심사가 아니다
    return t;
  }
  const summaryOf = async (id: string) => (await db.select().from(ticketSummaries).where(eq(ticketSummaries.ticketId, id)))[0];
  const queued = (id: string) =>
    db.select().from(jobs).where(eq(jobs.kind, "ticket.summarize")).then((rows) => rows.filter((j) => (j.payload as { ticketId?: string }).ticketId === id));

  test("작성자: 작업 하나(force)와 '다시 검토 요청' 이벤트, 알림 없음, 티켓은 그대로", async () => {
    const t = await submitted();
    const r = await requestRereview(db, { ticketId: t.id, actorId: w.req.id });
    expect(r).toEqual({ queued: true });
    const js = await queued(t.id);
    expect(js).toHaveLength(1);
    expect(js[0].payload).toEqual({ ticketId: t.id, force: true });
    const evs = await db.select().from(ticketEvents).where(and(eq(ticketEvents.ticketId, t.id), eq(ticketEvents.type, "rereview_requested"))).orderBy(asc(ticketEvents.createdAt));
    expect(evs).toHaveLength(1);
    expect(evs[0]).toMatchObject({ actorId: w.req.id, actorKind: "user" });
    expect(await db.select().from(notifications).where(eq(notifications.ticketId, t.id))).toHaveLength(0);
    const after = (await db.select().from(tickets).where(eq(tickets.id, t.id)))[0];
    expect(after.version).toBe(t.version);
    expect(after.editedAt).toBeNull();
  });

  test("리드는 가능, 다른 요청자·개발자는 거부", async () => {
    const t = await submitted();
    expect(await requestRereview(db, { ticketId: t.id, actorId: w.lead.id })).toEqual({ queued: true });
    await db.delete(jobs);
    for (const actorId of [w.req2.id, w.dev.id]) {
      await expect(requestRereview(db, { ticketId: t.id, actorId })).rejects.toBeInstanceOf(ForbiddenError);
    }
  });

  test("이미 대기·실행 중인 작업이 있으면 또 넣지 않는다(이벤트도 없음)", async () => {
    const t = await submitted();
    await requestRereview(db, { ticketId: t.id, actorId: w.req.id });
    expect(await requestRereview(db, { ticketId: t.id, actorId: w.req.id })).toEqual({ queued: false });
    expect(await queued(t.id)).toHaveLength(1);
    await db.update(jobs).set({ status: "running" });
    expect(await requestRereview(db, { ticketId: t.id, actorId: w.lead.id })).toEqual({ queued: false });
    expect(await queued(t.id)).toHaveLength(1);
    const evs = await db.select().from(ticketEvents).where(and(eq(ticketEvents.ticketId, t.id), eq(ticketEvents.type, "rereview_requested")));
    expect(evs).toHaveLength(1);
    // 끝난 작업은 막지 않는다
    await db.update(jobs).set({ status: "done" });
    expect(await requestRereview(db, { ticketId: t.id, actorId: w.req.id })).toEqual({ queued: true });
  });

  test("제출된 티켓만: 종결·초안은 거부, 진행 중·보류·처리 완료는 가능", async () => {
    const closedT = await submitted();
    await performAction(db, {
      ticketId: closedT.id,
      expectedVersion: closedT.version,
      action: { type: "close", reason: "requester_withdrawn" },
      actor: await getActorCtx(db, w.project.id, w.req.id),
    });
    await expect(requestRereview(db, { ticketId: closedT.id, actorId: w.req.id })).rejects.toBeInstanceOf(ForbiddenError);
    const d = await createDraft(db, { projectId: w.project.id, authorId: w.req.id, title: "초안", body: "", category: "defect", urgency: "low" });
    await expect(requestRereview(db, { ticketId: d.id, actorId: w.req.id })).rejects.toBeInstanceOf(ForbiddenError);
    for (const status of ["in_progress", "on_hold", "resolved"] as const) {
      const t = await submitted();
      await db.update(tickets).set({ status }).where(eq(tickets.id, t.id));
      expect(await requestRereview(db, { ticketId: t.id, actorId: w.req.id })).toEqual({ queued: true });
    }
  });

  test("summarizer 제공자 키가 없으면 거부(안내 문구), 작업·이벤트 없음", async () => {
    const t = await submitted();
    await deleteAiKey(db, w.project.id, "anthropic");
    const err = await requestRereview(db, { ticketId: t.id, actorId: w.req.id }).catch((e) => e);
    expect(err).toBeInstanceOf(AiUnavailableError);
    expect(err.message).toBe("AI 검토에는 AI API 키가 필요해요.");
    expect(await queued(t.id)).toHaveLength(0);
    const evs = await db.select().from(ticketEvents).where(and(eq(ticketEvents.ticketId, t.id), eq(ticketEvents.type, "rereview_requested")));
    expect(evs).toHaveLength(0);
    await enableAi(db, w.project.id, w.lead.id); // 이후 테스트를 위해 키 복구
  });

  test("인터뷰 없이 제출한 티켓은 다시 검토를 요청할 수 없다(작업·이벤트 없음)", async () => {
    const t = await submitted(NO_TARGET, false);
    const err = await requestRereview(db, { ticketId: t.id, actorId: w.req.id }).catch((e) => e);
    expect(err).toBeInstanceOf(ForbiddenError);
    expect(err.message).toBe("AI 인터뷰를 거친 티켓만 다시 검토할 수 있어요.");
    expect(await queued(t.id)).toHaveLength(0);
    const evs = await db.select().from(ticketEvents).where(and(eq(ticketEvents.ticketId, t.id), eq(ticketEvents.type, "rereview_requested")));
    expect(evs).toHaveLength(0);
  });

  test("결과가 없던 티켓: 다시 검토가 처음 결과를 만든다(interview)", async () => {
    const t = await submitted();
    expect(await summaryOf(t.id)).toBeUndefined();
    await requestRereview(db, { ticketId: t.id, actorId: w.req.id });
    await summarizeTicket(db, t.id, { runRoleAgent: runner() }, { force: true });
    const s = await summaryOf(t.id);
    expect(s.generatedFrom).toBe("interview");
    expect(s.markdown).toContain("새 요약이에요.");
  });

  test("force: 사람이 고친 결과(editedAt)도 덮어쓰고 고침 표시를 지운다 / force 없으면 건너뛴다", async () => {
    const t = await submitted();
    await db.insert(ticketSummaries).values({
      ticketId: t.id,
      markdown: "사람이 고친 글",
      data: {},
      generatedFrom: "original_only",
      editedBy: w.req.id,
      editedAt: new Date(),
    });
    await summarizeTicket(db, t.id, { runRoleAgent: runner() });
    expect((await summaryOf(t.id)).markdown).toBe("사람이 고친 글");
    const before = (await summaryOf(t.id)).createdAt;
    await new Promise((r) => setTimeout(r, 15));
    await summarizeTicket(db, t.id, { runRoleAgent: runner() }, { force: true });
    const s = await summaryOf(t.id);
    expect(s.markdown).toContain("새 요약이에요.");
    expect(s.editedAt).toBeNull();
    expect(s.editedBy).toBeNull();
    expect(s.createdAt.getTime()).toBeGreaterThan(before.getTime()); // 결과 생성 시각이 새로 찍힌다
    const js = await db.select().from(aiJudgments).where(and(eq(aiJudgments.ticketId, t.id), eq(aiJudgments.role, "summarizer")));
    expect(js.length).toBe(1);
  });

  test("작업 핸들러가 payload.force를 넘긴다", async () => {
    const t = await submitted();
    await db.insert(ticketSummaries).values({ ticketId: t.id, markdown: "고친 글", data: {}, generatedFrom: "original_only", editedAt: new Date() });
    await db.insert(jobs).values({ kind: "ticket.summarize", payload: { ticketId: t.id, force: true } });
    const calls: unknown[] = [];
    const h = { "ticket.summarize": async (p: unknown, d: Db) => { calls.push(p); await summarizeTicket(d, (p as { ticketId: string }).ticketId, { runRoleAgent: runner() }, { force: (p as { force?: boolean }).force }); } };
    await runPending(db, h);
    expect((await summaryOf(t.id)).markdown).toContain("새 요약이에요.");
    expect(calls).toHaveLength(1);
    expect(handlers["ticket.summarize"]).toBeTypeOf("function");
  });
  test("마지막 만들기가 실패면 실패 시각·고정 문구, 이후 성공하면 null", async () => {
    const t = await submitted();
    await summarizeTicket(db, t.id, { runRoleAgent: runner() });
    const ok = await summaryOf(t.id);
    expect(await lastSummarizeFailure(db, t.id, ok.createdAt)).toBeNull();

    const boom = (async () => {
      throw new Error("provider said sk-ant-SECRET");
    }) as unknown as Run;
    await expect(summarizeTicket(db, t.id, { runRoleAgent: boom }, { force: true })).rejects.toThrow();
    const f = await lastSummarizeFailure(db, t.id, (await summaryOf(t.id)).createdAt);
    expect(f?.message).toBe("AI 처리 중 문제가 생겼어요.");
    expect(f?.message).not.toContain("SECRET");

    await summarizeTicket(db, t.id, { runRoleAgent: runner() }, { force: true });
    expect(await lastSummarizeFailure(db, t.id, (await summaryOf(t.id)).createdAt)).toBeNull();
  });
});
