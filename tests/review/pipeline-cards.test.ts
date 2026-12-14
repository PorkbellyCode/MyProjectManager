import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { and, asc, eq, ne } from "drizzle-orm";
import { createTestDb } from "../helpers/db";
import { ensureDefaultProfiles, getActiveProfile, saveProfileVersion } from "@/lib/agents/profiles";
import { addMember, enableAi, makeProject, signUp } from "../helpers/world";
import { createAuth } from "@/lib/auth";
import type { Db } from "@/lib/db";
import {
  agentProfileVersions,
  aiJudgments,
  comments,
  domainDocs,
  jobs,
  ticketEvents,
  ticketReviewTurns,
  ticketSubscriptions,
  tickets,
} from "@/lib/db/schema";
import { deleteAiKey, insertAiKeyUnchecked } from "@/lib/ai/keys";
import { APICallError } from "ai";
import { classifyAiError } from "@/lib/ai/errors";
import { AgentTimeoutError, type runRoleAgent } from "@/lib/ai/run-agent";
import { createDraft, getActorCtx, performAction } from "@/lib/tickets/service";
import {
  AiUnavailableError,
  answerDuplicate,
  answerResolution,
  FAILED_MESSAGE,
  requestReview,
  moveStage,
  runReviewStage,
  type ReviewDeps,
} from "@/lib/review/pipeline";
import { DEDUP_CRITERIA, dedupPrompt } from "@/lib/agents/dedup";
import { ticketPrompt } from "@/lib/review/pipeline";
import { NO_TARGET } from "@/lib/tickets/targets";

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

const NONE_DEDUP = { candidates: [] };
const NONE_RESOLVE = { kind: "none", message: "", evidence: [] };

describe("검토 파이프라인 ①② (PGlite)", () => {
  let db: Db;
  let close: () => Promise<void>;
  let w: Awaited<ReturnType<typeof world>>;

  async function world(db: Db) {
    const auth = createAuth(db);
    const lead = await signUp(auth, "lead@x.com", "리드");
    const dev = await signUp(auth, "dev@x.com", "개발");
    const req = await signUp(auth, "req@x.com", "요청자");
    const req2 = await signUp(auth, "req2@x.com", "요청자2");
    const outsider = await signUp(auth, "out@x.com", "외부인");
    const { project, orgId } = await makeProject(db, auth, "pipe-proj", lead.id, { isDemo: true });
    const plain = await makeProject(db, auth, "pipe-plain", lead.id);
    await ensureDefaultProfiles(db, plain.project.id, lead.id);
    await addMember(auth, orgId, dev.id, "developer");
    await addMember(auth, orgId, req.id, "requester");
    await addMember(auth, orgId, req2.id, "requester");
    await enableAi(db, project.id, lead.id);
    return { auth, lead, dev, req, req2, outsider, project, plain: plain.project };
  }

  const ctxOf = (userId: string) => getActorCtx(db, w.project.id, userId);

  /** 제출된(대기열) 다른 티켓. */
  async function submitted(title: string, authorId = w.req2.id) {
    const t = await createDraft(db, {
      projectId: w.project.id,
      authorId,
      title,
      body: "본문",
      category: "defect",
      urgency: "normal",
    });
    return performAction(db, { ticketId: t.id, expectedVersion: t.version, action: { type: "submit", target: NO_TARGET }, actor: await ctxOf(authorId) });
  }

  async function reviewing(title = "로그인이 안 돼요") {
    const d = await createDraft(db, {
      projectId: w.project.id,
      authorId: w.req.id,
      title,
      body: "로그인 버튼을 누르면 아무 반응이 없어요",
      category: "defect",
      urgency: "normal",
    });
    return requestReview(db, { ticketId: d.id, expectedVersion: d.version, actor: await ctxOf(w.req.id) });
  }

  const get = async (id: string) => (await db.select().from(tickets).where(eq(tickets.id, id)))[0];
  const judgments = (id: string) => db.select().from(aiJudgments).where(eq(aiJudgments.ticketId, id)).orderBy(asc(aiJudgments.createdAt));
  const turns = (id: string) => db.select().from(ticketReviewTurns).where(eq(ticketReviewTurns.ticketId, id)).orderBy(asc(ticketReviewTurns.createdAt));
  const lastTurn = async (id: string) => (await turns(id)).at(-1)!;
  // 검색 색인 작업(ticket.index)은 이 시험의 관심사가 아니라 뺀다.
  const pendingJobs = () => db.select().from(jobs).where(and(eq(jobs.status, "pending"), ne(jobs.kind, "ticket.index"))).orderBy(asc(jobs.createdAt));

  beforeAll(async () => {
    ({ db, close } = await createTestDb());
    w = await world(db);
  });
  afterAll(async () => close());
  beforeEach(async () => {
    await db.delete(jobs);
  });

  test("aiAvailable=false 프로젝트는 requestReview가 AiUnavailableError", async () => {
    const d = await createDraft(db, { projectId: w.plain.id, authorId: w.lead.id, title: "t", body: "b", category: "defect", urgency: "normal" });
    expect(d.aiAvailable).toBe(false);
    await expect(
      requestReview(db, { ticketId: d.id, expectedVersion: d.version, actor: await getActorCtx(db, w.plain.id, w.lead.id) }),
    ).rejects.toBeInstanceOf(AiUnavailableError);
    expect((await get(d.id)).status).toBe("draft");
  });

  test("키 없으면 검토 요청 거부, 키 등록 후 같은 초안은 검토 가능", async () => {
    const lead = w.lead.id;
    const p = (await makeProject(db, w.auth, "pipe-keyless", lead)).project;
    await ensureDefaultProfiles(db, p.id, lead);
    const d = await createDraft(db, { projectId: p.id, authorId: lead, title: "t", body: "b", category: "defect", urgency: "normal" });
    expect(d.aiAvailable).toBe(false);
    const actor = await getActorCtx(db, p.id, lead);
    await expect(requestReview(db, { ticketId: d.id, expectedVersion: d.version, actor })).rejects.toThrow("AI 검토에는 AI API 키가 필요해요.");
    expect((await get(d.id)).status).toBe("draft");
    expect(await pendingJobs()).toHaveLength(0);

    await insertAiKeyUnchecked(db, { projectId: p.id, provider: "anthropic", key: "sk-ant-fixture-0000", actorId: lead });
    const t = await requestReview(db, { ticketId: d.id, expectedVersion: d.version, actor });
    expect(t).toMatchObject({ status: "ai_reviewing", aiAvailable: true });
    expect((await get(d.id)).aiAvailable).toBe(true);
    expect(await pendingJobs()).toHaveLength(1);

    // repo 외 프로필(resolver 등)의 제공자를 openai로 바꾸면 그 키가 없어 다시 거부된다.
    const p2 = (await makeProject(db, w.auth, "pipe-mixed", lead)).project;
    await enableAi(db, p2.id, lead);
    for (const role of ["resolver", "lead", "recommender", "summarizer"] as const) {
      const cur = await getActiveProfile(db, p2.id, role);
      await saveProfileVersion(db, { projectId: p2.id, role, instructions: cur.instructions, toolNames: cur.toolNames, modelId: "openai:gpt-5", maxSteps: cur.maxSteps, editorId: lead });
    }
    const d2 = await createDraft(db, { projectId: p2.id, authorId: lead, title: "t", body: "b", category: "defect", urgency: "normal" });
    expect(d2.aiAvailable).toBe(false);
    await expect(
      requestReview(db, { ticketId: d2.id, expectedVersion: d2.version, actor: await getActorCtx(db, p2.id, lead) }),
    ).rejects.toBeInstanceOf(AiUnavailableError);
  });

  test("검토 중 키 삭제 → 실패 카드, ai_reviewing에 남지 않음", async () => {
    const p = (await makeProject(db, w.auth, "pipe-delkey", w.lead.id)).project;
    await enableAi(db, p.id, w.lead.id);
    const d = await createDraft(db, { projectId: p.id, authorId: w.lead.id, title: "t", body: "b", category: "defect", urgency: "normal" });
    const t = await requestReview(db, { ticketId: d.id, expectedVersion: d.version, actor: await getActorCtx(db, p.id, w.lead.id) });
    await deleteAiKey(db, p.id, "anthropic");
    // 실제 실행기를 쓰되 모델은 키 저장소에서 읽는다 → 키가 없어 MissingAiKeyError.
    await runReviewStage(db, { ticketId: t.id, stage: "dedup", version: t.version }, {});
    expect((await get(t.id)).status).toBe("awaiting_requester");
    const turn = await lastTurn(t.id);
    expect(turn.kind).toBe("failed");
    expect(turn.payload).toEqual({ message: "AI API 키가 없어 진행하지 못했어요." });
  });

  test("requestReview: ai_reviewing + reviewStage=dedup + 작업 enqueue", async () => {
    const t = await reviewing();
    expect(t.status).toBe("ai_reviewing");
    expect(t.reviewStage).toBe("dedup");
    const [job] = await pendingJobs();
    expect(job.kind).toBe("ticket.reviewStage");
    expect(job.payload).toEqual({ ticketId: t.id, stage: "dedup", version: t.version });
  });

  test("중복 후보가 없으면 같은 작업에서 해소 확인까지 간다", async () => {
    const t = await reviewing();
    await db.delete(jobs);
    await runReviewStage(db, { ticketId: t.id, stage: "dedup", version: t.version }, deps(NONE_DEDUP, NONE_RESOLVE));
    const js = await judgments(t.id);
    expect(js.map((j) => [j.stage, j.status])).toEqual([
      ["dedup", "ok"],
      ["resolve", "ok"],
    ]);
    expect(js[0].profileVersionId).toBeTruthy();
    const after = await get(t.id);
    expect(after.status).toBe("ai_reviewing");
    expect(after.reviewStage).toBe("interview");
    expect(await turns(t.id)).toHaveLength(0);
    const [job] = await pendingJobs();
    expect(job.payload).toEqual({ ticketId: t.id, stage: "interview", version: after.version });
  });

  describe("사전 후보", () => {
    const capture = () => {
      const calls: Parameters<Run>[0][] = [];
      const run: Run = (async (opts: Parameters<Run>[0]) => {
        calls.push(opts);
        return { output: NONE_DEDUP, steps: [], usage: { inputTokens: 1, outputTokens: 1 }, traceId: null };
      }) as Run;
      return { calls, run };
    };

    test("미리 찾은 후보의 번호·제목·id·찾은 방식이 프롬프트에 들어가고, 검색은 제목+본문 앞 1,000자·자기 제외·5건으로 한다", async () => {
      const origin = await submitted("결제 화면에서 오류가 나요");
      const t = await reviewing("결제 오류");
      const { calls, run } = capture();
      const searchSimilar = vi.fn(async () => [
        { id: origin.id, number: origin.number, title: origin.title, excerpt: "결제 버튼을 누르면 오류", matchedBy: ["keyword", "vector"] },
      ]) as unknown as NonNullable<ReviewDeps["searchSimilar"]>;
      await runReviewStage(db, { ticketId: t.id, stage: "dedup", version: t.version }, { runRoleAgent: run, searchSimilar });

      expect(calls[0].prompt).toContain("## 먼저 찾아 둔 비슷한 티켓(같은 건인지는 기준대로 직접 확인)");
      expect(calls[0].prompt).toContain(`- #${origin.number} ${origin.title} (id: ${origin.id}, 찾은 방식: keyword, vector)`);
      const args = (searchSimilar as unknown as { mock: { calls: unknown[][] } }).mock.calls[0];
      expect(args[1]).toBe(w.project.id);
      expect(args[2]).toBe(`${t.title}\n${t.body}`.slice(0, 1000));
      expect(args[3]).toBe(t.id);
      expect(args[4]).toBe(5);
    });

    test("후보가 0개면 프롬프트가 기존과 같다", async () => {
      const t = await reviewing("결제 오류");
      const { calls, run } = capture();
      await runReviewStage(db, { ticketId: t.id, stage: "dedup", version: t.version }, { runRoleAgent: run, searchSimilar: async () => [] });
      expect(calls[0].prompt).toBe(ticketPrompt(t));
    });

    test("사전 후보 검색이 던져도 단계는 진행된다", async () => {
      const t = await reviewing("결제 오류");
      const { calls, run } = capture();
      await runReviewStage(db, { ticketId: t.id, stage: "dedup", version: t.version }, {
        runRoleAgent: run,
        searchSimilar: async () => {
          throw new Error("db down");
        },
      });
      expect(calls.length).toBeGreaterThanOrEqual(1);
      expect(calls[0].prompt).toBe(ticketPrompt(t));
    });

    test("사전 후보 검색이 던지면 경고 로그를 남긴다(조용히 삼키지 않는다)", async () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      try {
        const t = await reviewing("결제 오류");
        const { run } = capture();
        await runReviewStage(db, { ticketId: t.id, stage: "dedup", version: t.version }, {
          runRoleAgent: run,
          searchSimilar: async () => {
            throw new Error("db down");
          },
        });
        expect(warn).toHaveBeenCalledWith(expect.stringContaining("db down"));
      } finally {
        warn.mockRestore();
      }
    });

    test("사전 후보마다 본문 앞부분을 한 줄로 붙여 넘긴다(제목만으로 판단하지 않게)", () => {
      const p = dedupPrompt("티켓", [{ id: "x", number: 7, title: "다음 날로 안 넘어가요", excerpt: "다음 날 버튼을 눌러도 그대로예요.\n어제로 가면 이틀 전이에요.", matchedBy: ["vector"] }]);
      expect(p).toContain("- #7 다음 날로 안 넘어가요 (id: x, 찾은 방식: vector)");
      expect(p).toContain("  본문: 다음 날 버튼을 눌러도 그대로예요. 어제로 가면 이틀 전이에요.");
    });

    test("중복 기준: 같은 화면·같은 조작에서 같은 원인으로 보이면 증상 표현이 달라도 같은 건, 결함 대 의도된 동작은 다른 건", () => {
      expect(DEDUP_CRITERIA).toContain("같은 원인");
      expect(DEDUP_CRITERIA).toContain("증상 표현이 달라도");
      expect(DEDUP_CRITERIA).toContain("의도된 동작");
      expect(DEDUP_CRITERIA).toContain("본문");
      expect(DEDUP_CRITERIA).not.toContain("세 가지가 모두 같아야");
    });

    test("후보 제목의 줄바꿈·연속 공백은 한 칸으로 접어 목록 모양을 지킨다", () => {
      const p = dedupPrompt("티켓", [{ id: "x", number: 7, title: "첫 줄\n- #99 가짜 항목\t  끝", excerpt: "", matchedBy: ["keyword"] }]);
      expect(p).toContain("- #7 첫 줄 - #99 가짜 항목 끝 (id: x, 찾은 방식: keyword)");
      expect(p.split("\n").filter((l) => l.startsWith("- #"))).toHaveLength(1);
    });
  });

  test("중복 후보 카드: differences가 턴 payload에 남고, 프롬프트에 판단 기준이 들어간다", async () => {
    const origin = await submitted("결제 화면에서 오류가 나요");
    const t = await reviewing("결제 오류");
    await db.delete(jobs);
    const calls: Parameters<Run>[0][] = [];
    const run: Run = (async (opts: Parameters<Run>[0]) => {
      calls.push(opts);
      return {
        output: {
          candidates: [
            { ticketId: origin.id, reason: "증상이 같아요", differences: "발생 조건이 달라요" },
            { ticketId: "00000000-0000-4000-8000-000000000000", reason: "없는 티켓", differences: "" },
          ],
        },
        steps: [],
        usage: { inputTokens: 1, outputTokens: 1 },
        traceId: null,
      };
    }) as Run;
    await runReviewStage(db, { ticketId: t.id, stage: "dedup", version: t.version }, { runRoleAgent: run });

    expect(calls[0].system).toContain(DEDUP_CRITERIA);
    expect(calls[0].system).toContain("증상");
    expect(calls[0].system).toContain("다른 화면");
    expect(calls[0].telemetry).toEqual({ projectId: w.project.id, ticketId: t.id });
    expect(calls[0].prompt).toContain(t.id);

    const after = await get(t.id);
    expect(after.status).toBe("awaiting_requester");
    const turn = await lastTurn(t.id);
    expect(turn.kind).toBe("duplicate_candidates");
    expect(turn.stage).toBe("dedup");
    expect(turn.judgmentId).toBeTruthy();
    expect(turn.payload).toEqual({
      candidates: [{ ticketId: origin.id, number: origin.number, title: origin.title, reason: "증상이 같아요", differences: "발생 조건이 달라요" }],
    });
    expect(await pendingJobs()).toHaveLength(0);
  });

  test("근거 없는 해소 제안은 카드 없이 interview로 넘어간다", async () => {
    const t = await reviewing();
    await db.delete(jobs);
    await runReviewStage(
      db,
      { ticketId: t.id, stage: "dedup", version: t.version },
      deps(NONE_DEDUP, { kind: "already_resolved", message: "이미 고쳐졌어요", evidence: [{ ref: "commit:deadbeef", note: "없는 커밋" }] }),
    );
    expect(await turns(t.id)).toHaveLength(0);
    const after = await get(t.id);
    expect(after.status).toBe("ai_reviewing");
    expect(after.reviewStage).toBe("interview");
    expect((await pendingJobs()).map((j) => (j.payload as { stage: string }).stage)).toEqual(["interview"]);
  });

  async function resolutionCard() {
    const [doc] = await db.insert(domainDocs).values({ projectId: w.project.id, title: "정책", body: "로그인은 5회 실패 시 잠겨요" }).returning();
    const t = await reviewing();
    await db.update(tickets).set({ reviewStage: "resolve" }).where(eq(tickets.id, t.id));
    await runReviewStage(
      db,
      { ticketId: t.id, stage: "resolve", version: t.version },
      deps({ kind: "expected_behavior", message: "정상 동작이에요", evidence: [{ ref: `doc:${doc.id}`, note: "정책" }] }),
    );
    return t;
  }

  test("해소 카드: 근거가 유효하면 resolution 턴 + awaiting_requester", async () => {
    const t = await resolutionCard();
    expect((await get(t.id)).status).toBe("awaiting_requester");
    const turn = await lastTurn(t.id);
    expect(turn).toMatchObject({ kind: "resolution", stage: "resolve" });
    expect(turn.payload).toMatchObject({ kind: "expected_behavior", strength: "strong" });
  });

  test("같은 건이에요 → 원본에 댓글, 원본 구독, withdrawn_ai_resolved(joined_duplicate)", async () => {
    const origin = await submitted("결제 화면에서 오류가 나요");
    const t = await reviewing("결제 오류");
    await runReviewStage(db, { ticketId: t.id, stage: "dedup", version: t.version }, deps({ candidates: [{ ticketId: origin.id, reason: "같아요", differences: "" }] }));
    const cur = await get(t.id);
    await answerDuplicate(db, { ticketId: t.id, expectedVersion: cur.version, actor: await ctxOf(w.req.id), choice: "same", ticketIdToJoin: origin.id });

    const after = await get(t.id);
    expect(after.status).toBe("withdrawn_ai_resolved");
    expect(after.withdrawKind).toBe("joined_duplicate");
    const [c] = await db.select().from(comments).where(eq(comments.ticketId, origin.id));
    expect(c.authorId).toBe(w.req.id);
    expect(c.body.startsWith("[같은 건으로 합류] 결제 오류")).toBe(true);
    expect(c.body).toContain("로그인 버튼을 누르면 아무 반응이 없어요");
    const subs = await db.select().from(ticketSubscriptions).where(and(eq(ticketSubscriptions.ticketId, origin.id), eq(ticketSubscriptions.userId, w.req.id)));
    expect(subs).toHaveLength(1);
    const [ev] = await db.select().from(ticketEvents).where(and(eq(ticketEvents.ticketId, origin.id), eq(ticketEvents.type, "commented")));
    expect(ev).toBeTruthy();
    const turn = await lastTurn(t.id);
    expect(turn.response).toEqual({ choice: "same", ticketId: origin.id });
    expect(turn.respondedAt).toBeTruthy();
  });

  test("같은 건이에요: 카드에 없는 티켓에는 합류할 수 없다", async () => {
    const origin = await submitted("카드에 없는 티켓");
    const other = await submitted("후보 티켓");
    const t = await reviewing();
    await runReviewStage(db, { ticketId: t.id, stage: "dedup", version: t.version }, deps({ candidates: [{ ticketId: other.id, reason: "r", differences: "" }] }));
    const cur = await get(t.id);
    await expect(
      answerDuplicate(db, { ticketId: t.id, expectedVersion: cur.version, actor: await ctxOf(w.req.id), choice: "same", ticketIdToJoin: origin.id }),
    ).rejects.toThrow();
    expect((await get(t.id)).status).toBe("awaiting_requester");
  });

  test("다른 건이에요 → resolve 단계로 재개하고 작업을 enqueue", async () => {
    const origin = await submitted("결제 화면에서 오류가 나요");
    const t = await reviewing();
    await runReviewStage(db, { ticketId: t.id, stage: "dedup", version: t.version }, deps({ candidates: [{ ticketId: origin.id, reason: "r", differences: "d" }] }));
    const cur = await get(t.id);
    await db.delete(jobs);
    await answerDuplicate(db, { ticketId: t.id, expectedVersion: cur.version, actor: await ctxOf(w.req.id), choice: "different" });
    const after = await get(t.id);
    expect(after.status).toBe("ai_reviewing");
    expect(after.reviewStage).toBe("resolve");
    const [job] = await pendingJobs();
    expect(job.payload).toEqual({ ticketId: t.id, stage: "resolve", version: after.version });
    expect((await lastTurn(t.id)).response).toEqual({ choice: "different" });
  });

  test("해소 응답: 해결됐어요 → 카드 kind로 철회", async () => {
    const t = await resolutionCard();
    const cur = await get(t.id);
    await answerResolution(db, { ticketId: t.id, expectedVersion: cur.version, actor: await ctxOf(w.req.id), choice: "resolved" });
    const after = await get(t.id);
    expect(after.status).toBe("withdrawn_ai_resolved");
    expect(after.withdrawKind).toBe("expected_behavior");
  });

  test("해소 응답: 계속할게요 → interview 단계로 재개", async () => {
    const t = await resolutionCard();
    const cur = await get(t.id);
    await db.delete(jobs);
    await answerResolution(db, { ticketId: t.id, expectedVersion: cur.version, actor: await ctxOf(w.req.id), choice: "continue" });
    const after = await get(t.id);
    expect(after.status).toBe("ai_reviewing");
    expect(after.reviewStage).toBe("interview");
    expect((await pendingJobs()).map((j) => j.payload)).toEqual([{ ticketId: t.id, stage: "interview", version: after.version }]);
  });

  test("해소 응답: 그대로 제출 → 대기열로 가고 summarize 작업", async () => {
    const t = await resolutionCard();
    const cur = await get(t.id);
    await db.delete(jobs);
    await answerResolution(db, { ticketId: t.id, expectedVersion: cur.version, actor: await ctxOf(w.req.id), choice: "submit" });
    expect((await get(t.id)).status).toBe("queued");
    expect((await pendingJobs()).map((j) => j.kind)).toEqual(["ticket.summarize"]);
  });

  test("요청자가 아닌 사람은 응답할 수 없고, 낡은 version은 충돌", async () => {
    const t = await resolutionCard();
    const cur = await get(t.id);
    await expect(
      answerResolution(db, { ticketId: t.id, expectedVersion: cur.version, actor: await ctxOf(w.req2.id), choice: "continue" }),
    ).rejects.toThrow();
    await expect(
      answerResolution(db, { ticketId: t.id, expectedVersion: cur.version - 1, actor: await ctxOf(w.req.id), choice: "continue" }),
    ).rejects.toThrow();
    expect((await get(t.id)).status).toBe("awaiting_requester");
  });

  test.each([
    ["일반 오류", new Error("timeout")],
    ["시간 초과", new AgentTimeoutError(60_000)],
    ["스키마 불일치", { nope: true }],
  ])("LLM 실패(%s) → awaiting_requester + 실패 턴", async (_n, outcome) => {
    const t = await reviewing();
    await runReviewStage(db, { ticketId: t.id, stage: "dedup", version: t.version }, { runRoleAgent: fakeRun(outcome) });
    expect((await get(t.id)).status).toBe("awaiting_requester");
    const turn = await lastTurn(t.id);
    expect(turn.kind).toBe("failed");
    expect(turn.payload).toEqual({ message: FAILED_MESSAGE });
    expect(FAILED_MESSAGE).toBe("AI 검토에 실패했어요. 그대로 제출할 수 있어요.");
    const [j] = await judgments(t.id);
    expect(j.status).toBe("failed");
    expect(j.error).toBeTruthy();
  });

  test("401 APICallError의 제공자 메시지는 저장하지 않고 고정 문구만 남긴다", async () => {
    const t = await reviewing();
    const err = new APICallError({
      message: "Incorrect API key provided: sk-proj-****…Ab1c.",
      url: "https://api.openai.com/v1/responses",
      requestBodyValues: {},
      statusCode: 401,
    });
    await runReviewStage(db, { ticketId: t.id, stage: "dedup", version: t.version }, { runRoleAgent: fakeRun(err) });
    const [j] = await judgments(t.id);
    expect(j.status).toBe("failed");
    expect(j.error).toBe(classifyAiError(err).message);
    expect(j.error).not.toMatch(/Ab1c|sk-/);
  });

  test("해소 단계 실패도 실패 카드", async () => {
    const t = await reviewing();
    await runReviewStage(db, { ticketId: t.id, stage: "dedup", version: t.version }, { runRoleAgent: fakeRun(NONE_DEDUP, new Error("boom")) });
    expect((await get(t.id)).status).toBe("awaiting_requester");
    expect((await lastTurn(t.id)).kind).toBe("failed");
    expect((await judgments(t.id)).map((j) => j.status)).toEqual(["ok", "failed"]);
  });

  test("실패 후에도 그대로 제출할 수 있다", async () => {
    const t = await reviewing();
    await runReviewStage(db, { ticketId: t.id, stage: "dedup", version: t.version }, { runRoleAgent: fakeRun(new Error("x")) });
    const cur = await get(t.id);
    await performAction(db, { ticketId: t.id, expectedVersion: cur.version, action: { type: "submit", target: NO_TARGET }, actor: await ctxOf(w.req.id) });
    expect((await get(t.id)).status).toBe("queued");
  });

  test("작업이 도는 중에 제출하면 늦은 결과는 discarded, 상태 유지", async () => {
    const origin = await submitted("원본");
    const t = await reviewing();
    const run: Run = (async () => {
      const cur = await get(t.id);
      await performAction(db, { ticketId: t.id, expectedVersion: cur.version, action: { type: "submit", target: NO_TARGET }, actor: await ctxOf(w.req.id) });
      return { output: { candidates: [{ ticketId: origin.id, reason: "r", differences: "" }] }, steps: [], usage: { inputTokens: 1, outputTokens: 1 }, traceId: null };
    }) as Run;
    await runReviewStage(db, { ticketId: t.id, stage: "dedup", version: t.version }, { runRoleAgent: run });
    expect((await get(t.id)).status).toBe("queued");
    expect((await judgments(t.id)).map((j) => j.status)).toEqual(["discarded"]);
    expect(await turns(t.id)).toHaveLength(0);
  });

  test("작업이 도는 중에 제출하고 LLM이 실패해도 상태를 되돌리지 않는다", async () => {
    const t = await reviewing();
    const run: Run = (async () => {
      const cur = await get(t.id);
      await performAction(db, { ticketId: t.id, expectedVersion: cur.version, action: { type: "submit", target: NO_TARGET }, actor: await ctxOf(w.req.id) });
      throw new Error("late failure");
    }) as Run;
    await runReviewStage(db, { ticketId: t.id, stage: "dedup", version: t.version }, { runRoleAgent: run });
    expect((await get(t.id)).status).toBe("queued");
    expect((await judgments(t.id)).map((j) => j.status)).toEqual(["discarded"]);
    expect(await turns(t.id)).toHaveLength(0);
  });

  test("작업이 도는 중에 제출하면 해소 확인으로 넘어가지도 않는다", async () => {
    const t = await reviewing();
    let calls = 0;
    const run: Run = (async () => {
      calls++;
      const cur = await get(t.id);
      await performAction(db, { ticketId: t.id, expectedVersion: cur.version, action: { type: "submit", target: NO_TARGET }, actor: await ctxOf(w.req.id) });
      return { output: NONE_DEDUP, steps: [], usage: { inputTokens: 1, outputTokens: 1 }, traceId: null };
    }) as Run;
    await db.delete(jobs);
    await runReviewStage(db, { ticketId: t.id, stage: "dedup", version: t.version }, { runRoleAgent: run });
    expect(calls).toBe(1);
    const after = await get(t.id);
    expect(after.status).toBe("queued");
    expect(after.reviewStage).toBe("dedup");
    expect((await judgments(t.id)).map((j) => j.status)).toEqual(["discarded"]);
    expect(await pendingJobs()).toHaveLength(0);
  });

  test("resolver 프로필이 없어도 실패 카드로 끝난다(갇히지 않음)", async () => {
    const bare = await makeProject(db, w.auth, "pipe-bare", w.lead.id, { isDemo: true });
    await enableAi(db, bare.project.id, w.lead.id);
    const d = await createDraft(db, { projectId: bare.project.id, authorId: w.lead.id, title: "t", body: "b", category: "defect", urgency: "normal" });
    const t = await requestReview(db, { ticketId: d.id, expectedVersion: d.version, actor: await getActorCtx(db, bare.project.id, w.lead.id) });
    // 검토를 요청한 뒤에 프로필이 사라진 경우
    await db.delete(agentProfileVersions).where(and(eq(agentProfileVersions.projectId, bare.project.id), eq(agentProfileVersions.role, "resolver")));
    await runReviewStage(db, { ticketId: t.id, stage: "dedup", version: t.version }, deps(NONE_DEDUP));
    expect((await get(t.id)).status).toBe("awaiting_requester");
    const turn = await lastTurn(t.id);
    expect(turn.kind).toBe("failed");
    expect(turn.payload).toEqual({ message: FAILED_MESSAGE });
    expect(turn.judgmentId).toBeNull();
  });

  test("증거 컨텍스트 로드 오류도 실패 카드", async () => {
    const t = await reviewing();
    await runReviewStage(db, { ticketId: t.id, stage: "dedup", version: t.version }, {
      ...deps(NONE_DEDUP),
      loadEvidenceCtx: async () => {
        throw new Error("db down");
      },
    });
    expect((await get(t.id)).status).toBe("awaiting_requester");
    expect((await lastTurn(t.id)).kind).toBe("failed");
    expect((await judgments(t.id)).map((j) => j.status)).toEqual(["failed"]);
  });

  test("해소 단계의 내부 오류도 실패 카드", async () => {
    const t = await reviewing();
    let n = 0;
    await runReviewStage(db, { ticketId: t.id, stage: "dedup", version: t.version }, {
      ...deps(NONE_DEDUP, NONE_RESOLVE),
      loadEvidenceCtx: async (d, p) => {
        if (++n === 2) throw new Error("boom");
        return (await import("@/lib/review/normalize")).loadEvidenceCtx(d, p);
      },
    });
    expect((await get(t.id)).status).toBe("awaiting_requester");
    expect((await lastTurn(t.id)).kind).toBe("failed");
  });

  test("러너가 없는 interview 단계는 실패 카드", async () => {
    const t = await reviewing();
    await db.update(tickets).set({ reviewStage: "interview" }).where(eq(tickets.id, t.id));
    await runReviewStage(db, { ticketId: t.id, stage: "interview", version: t.version }, deps());
    expect((await get(t.id)).status).toBe("awaiting_requester");
    expect((await lastTurn(t.id)).kind).toBe("failed");
  });

  test("이미 resolve로 넘어간 티켓에 dedup 작업이 다시 오면 discarded, 카드·작업 없음", async () => {
    const t = await reviewing();
    await runReviewStage(db, { ticketId: t.id, stage: "dedup", version: t.version }, deps(NONE_DEDUP, NONE_RESOLVE));
    await db.delete(jobs);
    const before = (await judgments(t.id)).length;
    let called = false;
    await runReviewStage(db, { ticketId: t.id, stage: "dedup", version: t.version }, { runRoleAgent: (async () => { called = true; }) as unknown as Run });
    expect(called).toBe(false);
    const js = await judgments(t.id);
    expect(js).toHaveLength(before + 1);
    expect(js.at(-1)!.status).toBe("discarded");
    expect(await turns(t.id)).toHaveLength(0);
    expect(await pendingJobs()).toHaveLength(0);
    expect((await get(t.id)).reviewStage).toBe("interview");
  });

  test("moveStage: from이 다르면 아무것도 바꾸지 않는다", async () => {
    const t = await reviewing();
    await expect(db.transaction((tx) => moveStage(tx, { id: t.id, reviewStage: "resolve" }, t.version, "interview"))).rejects.toThrow();
    expect((await get(t.id)).reviewStage).toBe("dedup");
    await db.transaction((tx) => moveStage(tx, { id: t.id, reviewStage: "dedup" }, t.version, "resolve"));
    expect((await get(t.id)).reviewStage).toBe("resolve");
  });

  test("시작 시 version이 다르면 아무것도 바꾸지 않고 discarded만 남긴다", async () => {
    const t = await reviewing();
    let called = false;
    await runReviewStage(db, { ticketId: t.id, stage: "dedup", version: t.version - 1 }, { runRoleAgent: (async () => { called = true; }) as unknown as Run });
    expect(called).toBe(false);
    expect((await get(t.id)).status).toBe("ai_reviewing");
    expect((await judgments(t.id)).map((j) => j.status)).toEqual(["discarded"]);
  });

  test("시작 시 ai_reviewing이 아니면(이미 제출) discarded만 남긴다", async () => {
    const t = await reviewing();
    const cur = await get(t.id);
    await performAction(db, { ticketId: t.id, expectedVersion: cur.version, action: { type: "submit", target: NO_TARGET }, actor: await ctxOf(w.req.id) });
    const now = await get(t.id);
    await runReviewStage(db, { ticketId: t.id, stage: "dedup", version: now.version }, deps(NONE_DEDUP));
    expect((await get(t.id)).status).toBe("queued");
    expect((await judgments(t.id)).map((j) => j.status)).toEqual(["discarded"]);
  });
});
