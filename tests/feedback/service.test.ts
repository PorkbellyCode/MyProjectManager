import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "../helpers/db";
import { seedAnsweredInterview } from "../helpers/interview";
import { addMember, enableAi, makeProject, signUp } from "../helpers/world";
import { createAuth } from "@/lib/auth";
import { NO_TARGET } from "@/lib/tickets/targets";
import type { Db } from "@/lib/db";
import { aiFeedback, aiJudgments, member, ticketSummaries, tickets } from "@/lib/db/schema";
import type { runRoleAgent } from "@/lib/ai/run-agent";
import { createDraft, getActorCtx, TicketNotFoundError } from "@/lib/tickets/service";
import { submitTicket, type ReviewDeps } from "@/lib/review/pipeline";
import { summarizeTicket } from "@/lib/review/summary";
import {
  FeedbackInputError,
  NOTE_MAX,
  clearSummaryFeedback,
  getSummaryFeedback,
  setSummaryFeedback,
} from "@/lib/feedback/service";

vi.mock("next/server", () => ({ after: () => {}, connection: async () => {} }));

type Run = typeof runRoleAgent;
const SUMMARY = { summary: "요약", fields: [{ key: "steps", value: "클릭" }], fillRate: 0.5, urgencyNote: null };
const deps = (): ReviewDeps => ({
  runRoleAgent: (async () => ({ output: SUMMARY, steps: [], usage: { inputTokens: 1, outputTokens: 1 }, traceId: null })) as Run,
});

describe("AI 검토 결과 평가 (PGlite)", () => {
  let db: Db;
  let close: () => Promise<void>;
  let w: Awaited<ReturnType<typeof world>>;

  async function world(db: Db) {
    const auth = createAuth(db);
    const lead = await signUp(auth, "lead@f.com", "리드");
    const dev = await signUp(auth, "dev@f.com", "개발");
    const req = await signUp(auth, "req@f.com", "요청자");
    const req2 = await signUp(auth, "req2@f.com", "요청자2");
    const out = await signUp(auth, "out@f.com", "외부인");
    const gone = await signUp(auth, "gone@f.com", "탈퇴");
    const { project, orgId } = await makeProject(db, auth, "fb-proj", lead.id, { isDemo: true });
    await makeProject(db, auth, "fb-other", out.id);
    await enableAi(db, project.id, lead.id);
    await addMember(auth, orgId, dev.id, "developer");
    await addMember(auth, orgId, req.id, "requester");
    await addMember(auth, orgId, req2.id, "requester");
    await addMember(auth, orgId, gone.id, "requester");
    return { auth, lead, dev, req, req2, out, gone, project, orgId };
  }

  const draft = () =>
    createDraft(db, { projectId: w.project.id, authorId: w.req.id, title: "t", body: "b", category: "defect", urgency: "normal" });
  async function submitted(withSummary = true) {
    const d = await draft();
    await submitTicket(db, {
      ticketId: d.id,
      expectedVersion: d.version,
      actor: await getActorCtx(db, w.project.id, w.req.id),
      target: NO_TARGET,
    });
    if (withSummary) {
      await seedAnsweredInterview(db, d.id);
      await summarizeTicket(db, d.id, deps());
    }
    return d.id;
  }
  const latestJudgment = async (ticketId: string) =>
    (await db.select().from(aiJudgments).where(eq(aiJudgments.ticketId, ticketId))).filter((j) => j.role === "summarizer" && j.status === "ok").at(-1)!;

  beforeAll(async () => {
    ({ db, close } = await createTestDb());
    w = await world(db);
  });
  afterAll(async () => close());

  test("요약이 없는 티켓은 judgmentId null, 평가는 거부", async () => {
    const id = await submitted(false);
    expect(await getSummaryFeedback(db, id, w.dev.id)).toEqual({ judgmentId: null, up: 0, down: 0, mine: null });
    await expect(setSummaryFeedback(db, { ticketId: id, userId: w.dev.id, rating: "up" })).rejects.toBeInstanceOf(FeedbackInputError);
  });

  test("판단 기록 없는 옛 요약과 사람이 고친 요약은 평가 불가", async () => {
    const id = await submitted(false);
    await db.insert(ticketSummaries).values({ ticketId: id, markdown: "m", data: {}, generatedFrom: "original_only" });
    expect((await getSummaryFeedback(db, id, w.dev.id)).judgmentId).toBeNull();

    const id2 = await submitted(true);
    expect((await getSummaryFeedback(db, id2, w.dev.id)).judgmentId).not.toBeNull();
    await db.update(ticketSummaries).set({ editedBy: w.req.id, editedAt: new Date() }).where(eq(ticketSummaries.ticketId, id2));
    expect((await getSummaryFeedback(db, id2, w.dev.id)).judgmentId).toBeNull();
    await expect(setSummaryFeedback(db, { ticketId: id2, userId: w.dev.id, rating: "up" })).rejects.toBeInstanceOf(FeedbackInputError);
  });

  test("👍: 저장, 개수, 내 평가 / 같은 판단·같은 사용자는 바꾸기(upsert)", async () => {
    const id = await submitted();
    const j = await latestJudgment(id);
    await setSummaryFeedback(db, { ticketId: id, userId: w.dev.id, rating: "up" });
    expect(await getSummaryFeedback(db, id, w.dev.id)).toEqual({
      judgmentId: j.id,
      up: 1,
      down: 0,
      mine: { rating: "up", reason: null, note: null },
    });
    await setSummaryFeedback(db, { ticketId: id, userId: w.req.id, rating: "down", reason: "wrong", note: "  틀렸어요  " });
    const mine = await getSummaryFeedback(db, id, w.req.id);
    expect(mine).toMatchObject({ up: 1, down: 1, mine: { rating: "down", reason: "wrong", note: "틀렸어요" } });
    // 바꾸기: dev 👍 -> 👎, 행은 1개 유지
    await setSummaryFeedback(db, { ticketId: id, userId: w.dev.id, rating: "down" });
    expect(await getSummaryFeedback(db, id, w.dev.id)).toMatchObject({ up: 0, down: 2, mine: { rating: "down", reason: null, note: null } });
    expect(await db.select().from(aiFeedback).where(eq(aiFeedback.ticketId, id))).toHaveLength(2);
    // 다른 사용자가 보면 내 평가는 null
    expect((await getSummaryFeedback(db, id, w.lead.id)).mine).toBeNull();
  });

  test("👍이면 이유·메모를 비운다(👎였던 평가를 👍으로 바꿔도)", async () => {
    const id = await submitted();
    await setSummaryFeedback(db, { ticketId: id, userId: w.dev.id, rating: "down", reason: "missing", note: "x" });
    await setSummaryFeedback(db, { ticketId: id, userId: w.dev.id, rating: "up", reason: "wrong", note: "남으면 안 됨" });
    expect((await getSummaryFeedback(db, id, w.dev.id)).mine).toEqual({ rating: "up", reason: null, note: null });
  });

  test("메모: 빈 문자열은 null, 200자까지 허용, 201자는 거부", async () => {
    const id = await submitted();
    await setSummaryFeedback(db, { ticketId: id, userId: w.dev.id, rating: "down", note: "   " });
    expect((await getSummaryFeedback(db, id, w.dev.id)).mine?.note).toBeNull();
    await setSummaryFeedback(db, { ticketId: id, userId: w.dev.id, rating: "down", note: "가".repeat(NOTE_MAX) });
    expect((await getSummaryFeedback(db, id, w.dev.id)).mine?.note).toHaveLength(NOTE_MAX);
    await expect(setSummaryFeedback(db, { ticketId: id, userId: w.dev.id, rating: "down", note: "가".repeat(NOTE_MAX + 1) })).rejects.toBeInstanceOf(
      FeedbackInputError,
    );
    // 거부되면 기존 평가는 그대로
    expect((await getSummaryFeedback(db, id, w.dev.id)).mine?.note).toHaveLength(NOTE_MAX);
  });

  test("취소: 내 평가만 지우고 다른 사람 것은 남는다. 없어도 에러 없음", async () => {
    const id = await submitted();
    await setSummaryFeedback(db, { ticketId: id, userId: w.dev.id, rating: "up" });
    await setSummaryFeedback(db, { ticketId: id, userId: w.req.id, rating: "up" });
    await clearSummaryFeedback(db, { ticketId: id, userId: w.dev.id });
    await clearSummaryFeedback(db, { ticketId: id, userId: w.dev.id });
    expect(await getSummaryFeedback(db, id, w.dev.id)).toMatchObject({ up: 1, down: 0, mine: null });
  });

  test("요약을 다시 만들면 새 판단에 붙는다(평가는 0부터, 이전 평가는 보관)", async () => {
    const id = await submitted();
    const first = await latestJudgment(id);
    await setSummaryFeedback(db, { ticketId: id, userId: w.dev.id, rating: "up" });
    await summarizeTicket(db, id, deps());
    const second = await latestJudgment(id);
    expect(second.id).not.toBe(first.id);
    expect(await getSummaryFeedback(db, id, w.dev.id)).toEqual({ judgmentId: second.id, up: 0, down: 0, mine: null });
    await setSummaryFeedback(db, { ticketId: id, userId: w.dev.id, rating: "down" });
    const rows = await db.select().from(aiFeedback).where(eq(aiFeedback.ticketId, id));
    expect(rows.map((r) => r.judgmentId).sort()).toEqual([first.id, second.id].sort());
  });

  test("프로젝트 밖 사용자와 탈퇴한 멤버는 거부(없는 티켓과 같은 에러), 읽기도 거부", async () => {
    const id = await submitted();
    await expect(setSummaryFeedback(db, { ticketId: id, userId: w.out.id, rating: "up" })).rejects.toBeInstanceOf(TicketNotFoundError);
    await expect(clearSummaryFeedback(db, { ticketId: id, userId: w.out.id })).rejects.toBeInstanceOf(TicketNotFoundError);
    await expect(getSummaryFeedback(db, id, w.out.id)).rejects.toBeInstanceOf(TicketNotFoundError);
    await setSummaryFeedback(db, { ticketId: id, userId: w.gone.id, rating: "up" });
    await db.delete(member).where(eq(member.userId, w.gone.id));
    await expect(setSummaryFeedback(db, { ticketId: id, userId: w.gone.id, rating: "down" })).rejects.toBeInstanceOf(TicketNotFoundError);
    expect(await db.select().from(aiFeedback).where(eq(aiFeedback.userId, w.out.id))).toHaveLength(0);
  });

  test("제출 전 티켓은 작성자 외 거부(요약이 없어도 404와 같은 에러), 없는 티켓도 거부", async () => {
    const d = await draft();
    await expect(setSummaryFeedback(db, { ticketId: d.id, userId: w.dev.id, rating: "up" })).rejects.toBeInstanceOf(TicketNotFoundError);
    await expect(getSummaryFeedback(db, d.id, w.lead.id)).rejects.toBeInstanceOf(TicketNotFoundError);
    // 작성자는 볼 수 있지만 요약이 없으니 평가 불가
    expect(await getSummaryFeedback(db, d.id, w.req.id)).toEqual({ judgmentId: null, up: 0, down: 0, mine: null });
    // 제출 전인데 (이상 상태로) 요약·판단이 있어도 작성자 외에는 거부
    await db.update(tickets).set({ status: "draft" }).where(eq(tickets.id, d.id));
    await expect(setSummaryFeedback(db, { ticketId: "00000000-0000-0000-0000-000000000000", userId: w.dev.id, rating: "up" })).rejects.toBeInstanceOf(
      TicketNotFoundError,
    );
  });

  test("잘못된 rating·reason은 거부", async () => {
    const id = await submitted();
    await expect(setSummaryFeedback(db, { ticketId: id, userId: w.dev.id, rating: "meh" as never })).rejects.toBeInstanceOf(FeedbackInputError);
    await expect(setSummaryFeedback(db, { ticketId: id, userId: w.dev.id, rating: "down", reason: "bad" as never })).rejects.toBeInstanceOf(FeedbackInputError);
  });
});
