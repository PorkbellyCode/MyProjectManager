import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { and, asc, eq, ne } from "drizzle-orm";
import { createTestDb } from "../helpers/db";
import { seedAnsweredInterview } from "../helpers/interview";
import { ensureDefaultProfiles } from "@/lib/agents/profiles";
import { addMember, enableAi, makeProject, signUp } from "../helpers/world";
import { createAuth } from "@/lib/auth";
import type { Db } from "@/lib/db";
import {
  aiJudgments,
  groupMembers,
  groups,
  jobs,
  ticketEvents,
  ticketReviewTurns,
  ticketSummaries,
  tickets,
} from "@/lib/db/schema";
import { APICallError } from "ai";
import { deleteAiKey } from "@/lib/ai/keys";
import type { runRoleAgent } from "@/lib/ai/run-agent";
import { createDraft, getActorCtx } from "@/lib/tickets/service";
import { InvalidTargetError, NO_TARGET } from "@/lib/tickets/targets";
import { answerQuestions, requestReview, runReviewStage, submitTicket, type ReviewDeps } from "@/lib/review/pipeline";
import { summarizeTicket } from "@/lib/review/summary";
import { handlers } from "@/lib/jobs/handlers";

vi.mock("next/server", () => ({ after: () => {}, connection: async () => {} }));

type Run = typeof runRoleAgent;
const fakeRun =
  (...outputs: unknown[]): Run =>
  (async () => {
    const output = outputs.shift();
    if (output instanceof Error) throw output;
    return { output, steps: [], usage: { inputTokens: 3, outputTokens: 4 }, traceId: null };
  }) as Run;
const deps = (...outputs: unknown[]): ReviewDeps => ({ runRoleAgent: fakeRun(...outputs) });

const NONE_REC = { groupId: null, userId: null, reason: "", evidence: [] };

describe("제출, 정리본, 바로 제출 (PGlite)", () => {
  let db: Db;
  let close: () => Promise<void>;
  let w: Awaited<ReturnType<typeof world>>;

  async function world(db: Db) {
    const auth = createAuth(db);
    const lead = await signUp(auth, "lead@x.com", "리드");
    const dev = await signUp(auth, "dev@x.com", "개발");
    const dev2 = await signUp(auth, "dev2@x.com", "개발2");
    const req = await signUp(auth, "req@x.com", "요청자");
    const req2 = await signUp(auth, "req2@x.com", "요청자2");
    const { project, orgId } = await makeProject(db, auth, "sub-proj", lead.id, { isDemo: true });
    const plain = await makeProject(db, auth, "sub-plain", lead.id);
    await ensureDefaultProfiles(db, plain.project.id, lead.id);
    await addMember(auth, orgId, dev.id, "developer");
    await addMember(auth, orgId, dev2.id, "developer");
    await addMember(auth, orgId, req.id, "requester");
    await addMember(auth, orgId, req2.id, "requester");
    await enableAi(db, project.id, lead.id);
    const [group] = await db.insert(groups).values({ projectId: project.id, name: "프론트", scopeDescription: "화면" }).returning();
    return { auth, lead, dev, dev2, req, req2, project, plain: plain.project, group };
  }

  const ctxOf = (userId: string) => getActorCtx(db, w.project.id, userId);
  const get = async (id: string) => (await db.select().from(tickets).where(eq(tickets.id, id)))[0];
  const events = (id: string, type?: string) =>
    db
      .select()
      .from(ticketEvents)
      .where(type ? and(eq(ticketEvents.ticketId, id), eq(ticketEvents.type, type)) : eq(ticketEvents.ticketId, id))
      .orderBy(asc(ticketEvents.createdAt));
  const turns = (id: string) => db.select().from(ticketReviewTurns).where(eq(ticketReviewTurns.ticketId, id)).orderBy(asc(ticketReviewTurns.createdAt));
  const judgments = (id: string) => db.select().from(aiJudgments).where(eq(aiJudgments.ticketId, id)).orderBy(asc(aiJudgments.createdAt));
  // 검색 색인 작업(ticket.index)은 이 시험의 관심사가 아니라 뺀다.
  const pendingJobs = () => db.select().from(jobs).where(and(eq(jobs.status, "pending"), ne(jobs.kind, "ticket.index"))).orderBy(asc(jobs.createdAt));
  const summaryOf = async (id: string) => (await db.select().from(ticketSummaries).where(eq(ticketSummaries.ticketId, id)))[0];

  const draft = (over: Partial<Parameters<typeof createDraft>[1]> = {}) =>
    createDraft(db, {
      projectId: w.project.id,
      authorId: w.req.id,
      title: "로그인이 안 돼요",
      body: "로그인 버튼을 누르면 아무 반응이 없어요",
      category: "defect",
      urgency: "high",
      ...over,
    });

  /** 추천까지 끝나 awaiting_requester인 티켓. */
  async function readyTicket(rec: unknown = { groupId: w.group.id, userId: null, reason: "화면 문제예요", evidence: [] }) {
    const d = await draft();
    const t = await requestReview(db, { ticketId: d.id, expectedVersion: d.version, actor: await ctxOf(w.req.id) });
    await db.update(tickets).set({ reviewStage: "recommend" }).where(eq(tickets.id, t.id));
    await runReviewStage(db, { ticketId: t.id, stage: "recommend", version: t.version }, deps(rec));
    await db.delete(jobs);
    return get(t.id);
  }

  const submit = async (t: { id: string; version: number }, target: Parameters<typeof submitTicket>[1]["target"], by = w.req.id) =>
    submitTicket(db, { ticketId: t.id, expectedVersion: t.version, actor: await ctxOf(by), target });

  beforeAll(async () => {
    ({ db, close } = await createTestDb());
    w = await world(db);
  });
  afterAll(async () => close());
  beforeEach(async () => {
    await db.delete(jobs);
  });

  // ---------- 제출 ----------

  test("고른 담당자가 그사이 그룹에서 빠졌어도 제출은 된다(그룹만 비우고 담당자 유지)", async () => {
    await db.insert(groupMembers).values({ groupId: w.group.id, userId: w.dev.id });
    const d = await createDraft(db, { projectId: w.project.id, authorId: w.req.id, title: "낡은 대상", body: "", category: "defect", urgency: "normal", target: { groupId: w.group.id, userId: w.dev.id } });
    await db.delete(groupMembers).where(eq(groupMembers.userId, w.dev.id));
    const after = await submit(d, { groupId: w.group.id, userId: w.dev.id });
    expect(after).toMatchObject({ status: "assigned", targetGroupId: null, assigneeId: w.dev.id });
  });

  test("추천과 다른 대상으로 제출 → target_recommendation 이벤트에 둘 다, summarize 작업", async () => {
    const t = await readyTicket();
    const after = await submit(t, { groupId: null, userId: w.dev.id });
    expect(after.status).toBe("assigned");
    expect(after.assigneeId).toBe(w.dev.id);
    const [ev] = await events(t.id, "target_recommendation");
    expect(ev.actorId).toBe(w.req.id);
    expect(ev.from).toEqual({ target: { groupId: w.group.id, userId: null } });
    expect(ev.to).toEqual({ target: { groupId: null, userId: w.dev.id } });
    expect((await pendingJobs()).map((j) => [j.kind, j.payload])).toEqual([["ticket.summarize", { ticketId: t.id, version: after.version }]]);
    const ready = (await turns(t.id)).find((x) => x.kind === "ready")!;
    expect(ready.respondedAt).toBeTruthy();
  });

  test("추천을 그대로 받아들이면 같은 값으로 기록(적중)", async () => {
    const t = await readyTicket();
    await submit(t, { groupId: w.group.id, userId: null });
    const [ev] = await events(t.id, "target_recommendation");
    expect(ev.from).toEqual(ev.to);
    expect((await get(t.id)).status).toBe("queued");
  });

  test("추천이 없던 티켓(null)은 null → 선택으로 기록", async () => {
    const t = await readyTicket(NONE_REC);
    await submit(t, NO_TARGET);
    const [ev] = await events(t.id, "target_recommendation");
    expect(ev.from).toEqual({ target: NO_TARGET });
    expect(ev.to).toEqual({ target: NO_TARGET });
  });

  test("바로 제출(초안): AI 작업 없음, ai_note·추천 이벤트 없음", async () => {
    const d = await draft();
    const after = await submit(d, NO_TARGET);
    expect(after.status).toBe("queued");
    expect(await pendingJobs()).toHaveLength(0);
    expect(await events(d.id, "target_recommendation")).toHaveLength(0);
    expect(await events(d.id, "ai_note")).toHaveLength(0);
  });

  test("AI 검토 중 제출도 성공하고 summarize 작업이 생긴다", async () => {
    const d = await draft();
    const t = await requestReview(db, { ticketId: d.id, expectedVersion: d.version, actor: await ctxOf(w.req.id) });
    await db.delete(jobs);
    const after = await submit(t, NO_TARGET);
    expect(after.status).toBe("queued");
    expect((await pendingJobs()).map((j) => j.kind)).toEqual(["ticket.summarize"]);
  });

  test("AI를 쓸 수 없는 프로젝트의 제출은 AI 작업을 만들지 않는다", async () => {
    const d = await createDraft(db, { projectId: w.plain.id, authorId: w.lead.id, title: "t", body: "b", category: "defect", urgency: "normal" });
    expect(d.aiAvailable).toBe(false);
    const after = await submitTicket(db, { ticketId: d.id, expectedVersion: d.version, actor: await getActorCtx(db, w.plain.id, w.lead.id), target: NO_TARGET });
    expect(after.status).toBe("queued");
    expect(await pendingJobs()).toHaveLength(0);
    expect(await events(d.id, "target_recommendation")).toHaveLength(0);
  });

  test("제출 시점에 키가 없으면(초안은 AI 가능이었어도) AI 작업을 만들지 않는다", async () => {
    const d = await draft();
    expect(d.aiAvailable).toBe(true);
    await deleteAiKey(db, w.project.id, "anthropic");
    try {
      const after = await submit(d, NO_TARGET);
      expect(after.status).toBe("queued");
      expect(await pendingJobs()).toHaveLength(0);
    } finally {
      await enableAi(db, w.project.id, w.lead.id);
    }
  });

  test("프로젝트에 없는 대상은 거부, 아무것도 바뀌지 않는다", async () => {
    const t = await readyTicket();
    await expect(submit(t, { groupId: null, userId: w.req.id })).rejects.toBeInstanceOf(InvalidTargetError);
    expect((await get(t.id)).status).toBe("awaiting_requester");
    expect(await pendingJobs()).toHaveLength(0);
    expect(await events(t.id, "target_recommendation")).toHaveLength(0);
  });

  test("작성자만, 낡은 version은 충돌", async () => {
    const t = await readyTicket();
    await expect(submit(t, NO_TARGET, w.req2.id)).rejects.toThrow();
    await expect(submit({ id: t.id, version: t.version - 1 }, NO_TARGET)).rejects.toThrow();
    expect((await get(t.id)).status).toBe("awaiting_requester");
  });

  // ---------- 정리본 ----------

  const SUMMARY = {
    summary: "로그인 버튼이 반응하지 않아요.",
    fields: [
      { key: "steps", value: "로그인 버튼 클릭" },
      { key: "expected", value: "로그인됨" },
      { key: "actual", value: null },
      { key: "environment", value: "무시됨" },
      { key: "frequency", value: "알 수 없음" },
      { key: "zzz", value: "목록에 없는 키" },
    ],
    fillRate: 0.99,
    urgencyNote: "요청자가 긴급도를 높음으로 표시했어요",
  };

  async function interviewed() {
    const d = await draft();
    const t = await requestReview(db, { ticketId: d.id, expectedVersion: d.version, actor: await ctxOf(w.req.id) });
    await db.update(tickets).set({ reviewStage: "interview" }).where(eq(tickets.id, t.id));
    await runReviewStage(
      db,
      { ticketId: t.id, stage: "interview", version: t.version },
      deps({
        done: false,
        questions: [
          { id: "a", fillsKey: "environment", type: "single", prompt: "어디서 겪으셨나요?", options: ["PC 웹"], why: "w", justification: null },
          { id: "b", fillsKey: "frequency", type: "scale", prompt: "매번 그런가요?", options: ["매번"], why: "w", justification: null },
        ],
      }),
    );
    const cur = await get(t.id);
    await answerQuestions(db, {
      ticketId: t.id,
      expectedVersion: cur.version,
      actor: await ctxOf(w.req.id),
      answers: [
        { questionId: "r1-q1", value: "PC 웹" },
        { questionId: "r1-q2", value: "unknown" },
      ],
    });
    return submit(await get(t.id), NO_TARGET);
  }

  test("정리본: 인터뷰 기록이 있으면 interview, 긴급도는 그대로, 채움률·알 수 없음은 코드가 정한다", async () => {
    const t = await interviewed();
    const calls: Parameters<Run>[0][] = [];
    const runner: Run = (async (o: Parameters<Run>[0]) => {
      calls.push(o);
      return { output: SUMMARY, steps: [], usage: { inputTokens: 7, outputTokens: 8 }, traceId: null };
    }) as Run;
    await summarizeTicket(db, t.id, { runRoleAgent: runner });

    expect(calls[0].prompt).toContain("PC 웹");
    expect(calls[0].prompt).toContain("어디서 겪으셨나요?");
    const s = await summaryOf(t.id);
    expect(s.generatedFrom).toBe("interview");
    expect(s.editedBy).toBeNull();
    expect(s.editedAt).toBeNull();
    const data = s.data as { fields: Record<string, string | null>; fillRate: number; urgencyNote: string | null };
    // 인터뷰에서 모르겠어요로 답한 키는 알 수 없음, 목록에 없는 키는 버림
    expect(data.fields.frequency).toBe("알 수 없음");
    expect(data.fields).not.toHaveProperty("zzz");
    // 필수(재현 순서, 기대 결과, 실제 결과, 환경) 중 값이 있는 것: steps, expected, environment → 3/4
    expect(data.fillRate).toBe(0.75);
    expect(data.urgencyNote).toBe("요청자가 긴급도를 높음으로 표시했어요");
    expect(s.markdown).toContain("로그인 버튼이 반응하지 않아요.");
    expect(s.markdown).toContain("재현 순서");
    expect(s.markdown).toContain("알 수 없음");
    expect(s.markdown).toContain("75%");
    expect(s.markdown).toContain("긴급도 참고");
    expect(s.markdown).not.toContain("인터뷰 없이 제출됨");
    // 긴급도는 요청자가 정한 값 그대로, 대상·상태도 그대로
    const after = await get(t.id);
    expect(after.urgency).toBe("high");
    expect(after.status).toBe("queued");
    const [j] = (await judgments(t.id)).filter((x) => x.role === "summarizer");
    expect(j).toMatchObject({ status: "ok", inputTokens: 7, outputTokens: 8 });
    expect(j.profileVersionId).toBeTruthy();
  });

  test("정리본은 긴급도를 바꾸지 않는다(urgencyNote가 달라도)", async () => {
    const d = await draft({ urgency: "low" });
    await submit(d, NO_TARGET);
    await seedAnsweredInterview(db, d.id);
    await summarizeTicket(db, d.id, deps({ ...SUMMARY, urgencyNote: "매우 급해 보여요 (urgent)" }));
    const after = await get(d.id);
    expect(after.urgency).toBe("low");
    expect(after.version).toBe(d.version + 1); // 제출로 올라간 것뿐, 정리본이 티켓을 바꾸지 않았다
    expect(((await summaryOf(d.id)).data as { urgencyNote: string }).urgencyNote).toBe("매우 급해 보여요 (urgent)");
  });

  test("인터뷰 답변이 없으면 AI를 부르지 않고 정리본도 판단 기록도 만들지 않는다", async () => {
    const d = await draft();
    await submit(d, NO_TARGET);
    const runner = vi.fn();
    await summarizeTicket(db, d.id, { runRoleAgent: runner as unknown as Run });
    expect(runner).not.toHaveBeenCalled();
    expect(await summaryOf(d.id)).toBeUndefined();
    expect(await judgments(d.id)).toHaveLength(0);
  });

  test("제출 전 티켓은 정리하지 않는다", async () => {
    const d = await draft();
    const runner = vi.fn();
    await summarizeTicket(db, d.id, { runRoleAgent: runner as unknown as Run });
    expect(runner).not.toHaveBeenCalled();
    expect(await summaryOf(d.id)).toBeUndefined();
  });

  test("정리 실패(401)는 제공자 메시지 대신 고정 문구를 저장한다", async () => {
    const d = await draft();
    await submit(d, { groupId: null, userId: w.dev.id });
    await seedAnsweredInterview(db, d.id);
    const err = new APICallError({ message: "Incorrect API key provided: sk-proj-****…Ab1c.", url: "https://x", requestBodyValues: {}, statusCode: 401 });
    await expect(summarizeTicket(db, d.id, deps(err))).rejects.toThrow();
    const j = (await judgments(d.id)).at(-1)!;
    expect(j.status).toBe("failed");
    expect(j.error).not.toMatch(/Ab1c|sk-/);
    expect(j.error).toBe("AI 제공자가 키를 거절했어요. 키를 확인해 주세요.");
  });

  test("정리 실패는 판단 failed를 남기고 던진다(작업 재시도), 예전에 요청자가 고친 결과는 다시 쓰지 않는다", async () => {
    const d = await draft();
    const t = await submit(d, { groupId: null, userId: w.dev.id });
    await seedAnsweredInterview(db, d.id);
    await expect(summarizeTicket(db, d.id, deps(new Error("boom")))).rejects.toThrow("boom");
    expect((await judgments(d.id)).at(-1)).toMatchObject({ role: "summarizer", status: "failed" });
    expect(await summaryOf(d.id)).toBeUndefined();

    await summarizeTicket(db, d.id, deps(SUMMARY));
    // 고치기 기능은 없어졌지만 예전에 고쳐진 행은 그대로 둔다.
    await db.update(ticketSummaries).set({ markdown: "내가 고친 정리본", editedBy: w.req.id, editedAt: new Date() }).where(eq(ticketSummaries.ticketId, d.id));
    await summarizeTicket(db, d.id, deps({ ...SUMMARY, summary: "다시 만든 정리본" }));
    expect((await summaryOf(d.id)).markdown).toBe("내가 고친 정리본");
    expect(t.status).toBe("assigned");
  });

  // ---------- 바로 제출(AI 검토 없음) ----------

  test("바로 제출한 티켓: 검토 턴·판단·정리본·ai_note가 모두 없다", async () => {
    const d = await draft();
    await submit(d, { groupId: null, userId: w.dev.id });
    expect(await pendingJobs()).toHaveLength(0);
    expect(await turns(d.id)).toHaveLength(0);
    expect(await judgments(d.id)).toHaveLength(0);
    expect(await summaryOf(d.id)).toBeUndefined();
    expect(await events(d.id, "ai_note")).toHaveLength(0);
  });

  test("옛 silentReview 작업이 남아 있어도 핸들러는 아무것도 하지 않는다", async () => {
    const d = await draft();
    await submit(d, NO_TARGET);
    await handlers["ticket.silentReview"]!({ ticketId: d.id }, db);
    expect(await events(d.id, "ai_note")).toHaveLength(0);
    expect(await judgments(d.id)).toHaveLength(0);
    expect(await summaryOf(d.id)).toBeUndefined();
  });

  test("작업 핸들러가 등록돼 있다", () => {
    expect(handlers["ticket.summarize"]).toBeTypeOf("function");
    expect(handlers["ticket.silentReview"]).toBeTypeOf("function");
  });
});
