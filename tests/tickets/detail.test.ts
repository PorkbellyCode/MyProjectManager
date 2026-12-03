import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";

vi.mock("next/server", () => ({ after: () => {}, connection: async () => {} }));

import { createTestDb } from "../helpers/db";
import { seedAnsweredInterview } from "../helpers/interview";
import { addMember, enableAi, makeProject, signUp } from "../helpers/world";
import { createAuth } from "@/lib/auth";
import type { Db } from "@/lib/db";
import { groups, ticketEvents, ticketReviewTurns, ticketSummaries, tickets } from "@/lib/db/schema";
import { eq } from "drizzle-orm";
import { getNewTicketContext, getTicketDetail, listTargetOptions } from "@/lib/tickets/detail";
import { ensureDefaultProfiles } from "@/lib/agents/profiles";
import { createDraft, getActorCtx, performAction } from "@/lib/tickets/service";
import { NO_TARGET } from "@/lib/tickets/targets";

describe("상세 읽기 모델(접근·회수·대상 목록)", () => {
  let db: Db;
  let close: () => Promise<void>;
  let w: Awaited<ReturnType<typeof world>>;

  async function world(db: Db) {
    const auth = createAuth(db);
    const lead = await signUp(auth, "lead@d.com", "리드");
    const dev = await signUp(auth, "dev@d.com", "개발");
    const req = await signUp(auth, "req@d.com", "요청");
    const outsider = await signUp(auth, "out@d.com", "외부");
    const { project, orgId } = await makeProject(db, auth, "detail-proj", lead.id, { isDemo: true });
    await enableAi(db, project.id, lead.id);
    const other = await makeProject(db, auth, "detail-other", outsider.id);
    await addMember(auth, orgId, dev.id, "developer");
    await addMember(auth, orgId, req.id, "requester");
    await db.insert(groups).values([{ projectId: project.id, name: "프론트" }, { projectId: project.id, name: "백엔드" }]);
    const t = await createDraft(db, { projectId: project.id, authorId: req.id, title: "제목", body: "본문", category: "defect", urgency: "normal" });
    return { lead, dev, req, outsider, project, other: other.project, t };
  }

  beforeAll(async () => {
    ({ db, close } = await createTestDb());
    w = await world(db);
  });
  afterAll(async () => close());

  test("비멤버·다른 프로젝트 경로·잘못된 id는 null(404)", async () => {
    expect(await getTicketDetail(db, { projectId: w.project.id, ticketId: w.t.id, userId: w.outsider.id })).toBeNull();
    expect(await getTicketDetail(db, { projectId: w.other.id, ticketId: w.t.id, userId: w.outsider.id })).toBeNull();
    expect(await getTicketDetail(db, { projectId: w.project.id, ticketId: "not-a-uuid", userId: w.req.id })).toBeNull();
    expect(await getNewTicketContext(db, w.project.id, w.outsider.id)).toBeNull();
  });

  test("키 없이 만든 초안도 키를 등록하면 상세의 project.aiAvailable이 켜진다(티켓에 저장된 값은 그대로)", async () => {
    const auth = createAuth(db);
    const lead = await signUp(auth, "late-lead@d.com", "늦은리드");
    const { project } = await makeProject(db, auth, "late-key", lead.id, { defaultProvider: "anthropic" });
    await ensureDefaultProfiles(db, project.id, lead.id);
    const draft = await createDraft(db, { projectId: project.id, authorId: lead.id, title: "t", body: "b", category: "defect", urgency: "normal" });
    const before = await getTicketDetail(db, { projectId: project.id, ticketId: draft.id, userId: lead.id });
    expect(before?.project.aiAvailable).toBe(false);
    await enableAi(db, project.id, lead.id);
    const after = await getTicketDetail(db, { projectId: project.id, ticketId: draft.id, userId: lead.id });
    expect(after?.project.aiAvailable).toBe(true);
    expect(after?.ticket.aiAvailable).toBe(false);
  });

  test("대상 목록은 요청자를 빼고, 그룹은 이름순", async () => {
    const o = await listTargetOptions(db, w.project.id);
    expect(o.people.map((p) => p.name).sort()).toEqual(["개발", "리드"]);
    expect(o.groups.map((g) => g.name)).toEqual(["백엔드", "프론트"]);
    const ctx = await getNewTicketContext(db, w.project.id, w.req.id);
    expect(ctx?.project.aiAvailable).toBe(true);
  });

  test("요청자는 제출 뒤에 회수할 수 있고, 제출 전과 다른 사람은 못 한다", async () => {
    const draft = await getTicketDetail(db, { projectId: w.project.id, ticketId: w.t.id, userId: w.req.id });
    expect(draft?.viewer.isAuthor).toBe(true);
    expect(draft?.canWithdraw).toBe(false);
    expect(draft?.summaryPending).toBe(false);
    await performAction(db, { ticketId: w.t.id, expectedVersion: w.t.version, action: { type: "submit", target: NO_TARGET }, actor: await getActorCtx(db, w.project.id, w.req.id) });
    const mine = await getTicketDetail(db, { projectId: w.project.id, ticketId: w.t.id, userId: w.req.id });
    expect(mine?.ticket.status).toBe("queued");
    expect(mine?.canWithdraw).toBe(true);
    // 인터뷰 없이 바로 제출: AI 검토 결과를 기다리지도, 다시 검토를 요청하지도 못한다
    expect([mine?.hasInterview, mine?.summary, mine?.summaryPending, mine?.canRereview]).toEqual([false, null, false, false]);
    const theirs = await getTicketDetail(db, { projectId: w.project.id, ticketId: w.t.id, userId: w.dev.id });
    expect(theirs?.canWithdraw).toBe(false);
    expect(theirs?.timeline.length).toBeGreaterThan(0);
  });

  test("수정·다시 검토 권한: 작성자는 전부, 리드는 대상 제외 수정, 개발자는 없음, 맡은 뒤엔 수정 불가", async () => {
    const actor = (id: string) => getActorCtx(db, w.project.id, id);
    const d = await createDraft(db, { projectId: w.project.id, authorId: w.req.id, title: "수정 권한", body: "", category: "defect", urgency: "normal" });
    const q = await performAction(db, { ticketId: d.id, expectedVersion: d.version, action: { type: "submit", target: NO_TARGET }, actor: await actor(w.req.id) });
    const view = (userId: string) => getTicketDetail(db, { projectId: w.project.id, ticketId: d.id, userId });
    expect((await view(w.req.id))?.canRereview).toBe(false); // 인터뷰 없이 제출
    await seedAnsweredInterview(db, d.id);
    const mine = await view(w.req.id);
    expect(mine?.hasInterview).toBe(true);
    expect([mine?.canEdit, mine?.canRereview, mine?.ticket.editedAt, mine?.rereviewPending]).toEqual(["author", true, null, false]);
    expect(mine?.summarizerReady).toBe(true);
    const lead = await view(w.lead.id);
    expect([lead?.canEdit, lead?.canRereview]).toEqual(["lead", true]);
    const dev = await view(w.dev.id);
    expect([dev?.canEdit, dev?.canRereview]).toEqual([null, false]);
    await performAction(db, { ticketId: d.id, expectedVersion: q.version, action: { type: "claim" }, actor: await actor(w.lead.id) });
    const after = await view(w.req.id);
    expect([after?.canEdit, after?.canRereview]).toEqual([null, true]); // 진행 중: 수정은 불가, 다시 검토는 가능
  });

  test("인터뷰 답변이 있으면 정리본을 기다리고, 예전 original_only 정리본은 숨긴다", async () => {
    const actor = await getActorCtx(db, w.project.id, w.req.id);
    const d = await createDraft(db, { projectId: w.project.id, authorId: w.req.id, title: "옛 요약", body: "", category: "defect", urgency: "normal" });
    await performAction(db, { ticketId: d.id, expectedVersion: d.version, action: { type: "submit", target: NO_TARGET }, actor });
    await db.insert(ticketSummaries).values({ ticketId: d.id, markdown: "> 인터뷰 없이 제출됨\n\n옛 정리본", data: {}, generatedFrom: "original_only" });
    const legacy = await getTicketDetail(db, { projectId: w.project.id, ticketId: d.id, userId: w.req.id });
    expect([legacy?.hasInterview, legacy?.summary, legacy?.summaryPending, legacy?.canRereview]).toEqual([false, null, false, false]);

    const d2 = await createDraft(db, { projectId: w.project.id, authorId: w.req.id, title: "인터뷰함", body: "", category: "defect", urgency: "normal" });
    await performAction(db, { ticketId: d2.id, expectedVersion: d2.version, action: { type: "submit", target: NO_TARGET }, actor });
    await seedAnsweredInterview(db, d2.id);
    const withIv = await getTicketDetail(db, { projectId: w.project.id, ticketId: d2.id, userId: w.req.id });
    expect([withIv?.hasInterview, withIv?.summary, withIv?.summaryPending, withIv?.canRereview]).toEqual([true, null, true, true]);
  });

  test("처리 패널: 개발자는 '안 하기로 함' 대신 제안, lead는 직접. 중복 후보·AI 추천을 미리 채운다", async () => {
    const actor = (id: string) => getActorCtx(db, w.project.id, id);
    const [g] = await db.select().from(groups).limit(1);
    const origin = await createDraft(db, { projectId: w.project.id, authorId: w.req.id, title: "원본", body: "", category: "defect", urgency: "normal" });
    await performAction(db, { ticketId: origin.id, expectedVersion: origin.version, action: { type: "submit", target: NO_TARGET }, actor: await actor(w.req.id) });
    const d = await createDraft(db, { projectId: w.project.id, authorId: w.req.id, title: "같은 증상", body: "", category: "defect", urgency: "normal" });
    const q = await performAction(db, { ticketId: d.id, expectedVersion: d.version, action: { type: "submit", target: NO_TARGET }, actor: await actor(w.req.id) });
    await db.insert(ticketEvents).values([
      { ticketId: d.id, actorKind: "ai", type: "ai_note", to: { note: "duplicate_candidates", candidates: [{ ticketId: origin.id, number: origin.number, title: "원본", reason: "같아요" }] } },
      { ticketId: d.id, actorKind: "ai", type: "ai_note", to: { note: "target_recommendation", target: { groupId: g.id, userId: null }, reason: "범위" } },
    ]);
    const asLead = await getTicketDetail(db, { projectId: w.project.id, ticketId: d.id, userId: w.lead.id });
    expect(asLead?.actions).toEqual(expect.arrayContaining(["claim", "assignTarget", "transfer", "close"]));
    expect(asLead?.closeReasons).toEqual(expect.arrayContaining(["wont_do", "duplicate", "other"]));
    expect(asLead?.canProposeWontDo).toBe(false);
    expect(asLead?.canSetUrgency).toBe(true);
    expect(asLead?.duplicateCandidate).toMatchObject({ id: origin.id, number: origin.number });
    expect(asLead?.aiRecommendation).toMatchObject({ target: { groupId: g.id, userId: null }, reason: "범위" });

    await performAction(db, { ticketId: d.id, expectedVersion: q.version, action: { type: "assignTarget", target: { groupId: null, userId: w.dev.id } }, actor: await actor(w.lead.id) });
    const asDev = await getTicketDetail(db, { projectId: w.project.id, ticketId: d.id, userId: w.dev.id });
    expect(asDev?.actions).toContain("accept");
    expect(asDev?.closeReasons).not.toContain("wont_do");
    expect(asDev?.closeReasons).toContain("duplicate");
    expect(asDev?.canProposeWontDo).toBe(true);
    expect(asDev?.canSetUrgency).toBe(false);
  });

  test("작성 중(draft)은 작성자만 본다. lead·다른 멤버에게는 404", async () => {
    const draft = await createDraft(db, { projectId: w.project.id, authorId: w.req.id, title: "남의 초안", body: "", category: "defect", urgency: "normal" });
    expect(await getTicketDetail(db, { projectId: w.project.id, ticketId: draft.id, userId: w.lead.id })).toBeNull();
    expect(await getTicketDetail(db, { projectId: w.project.id, ticketId: draft.id, userId: w.dev.id })).toBeNull();
    expect(await getTicketDetail(db, { projectId: w.project.id, ticketId: draft.id, userId: w.req.id })).not.toBeNull();
  });

  test("AI 검토 중·AI로 해결된 남의 티켓은 읽기만 된다(동작·응답할 턴 없음)", async () => {
    const withdrawn = await createDraft(db, { projectId: w.project.id, authorId: w.req.id, title: "철회된 건", body: "", category: "defect", urgency: "normal" });
    await db.update(tickets).set({ status: "withdrawn_ai_resolved", withdrawKind: "joined_duplicate" }).where(eq(tickets.id, withdrawn.id));
    const waiting = await createDraft(db, { projectId: w.project.id, authorId: w.req.id, title: "답변 대기 건", body: "", category: "defect", urgency: "normal" });
    await db.update(tickets).set({ status: "awaiting_requester", reviewStage: "interview" }).where(eq(tickets.id, waiting.id));
    await db.insert(ticketReviewTurns).values({ ticketId: waiting.id, stage: "interview", kind: "questions", round: 1, payload: { round: 1, questions: [] } });
    for (const t of [withdrawn, waiting]) {
      const d = await getTicketDetail(db, { projectId: w.project.id, ticketId: t.id, userId: w.dev.id });
      expect(d).not.toBeNull();
      expect(d!.actions).toEqual([]);
      expect(d!.openTurn).toBeNull();
      const asLead = await getTicketDetail(db, { projectId: w.project.id, ticketId: t.id, userId: w.lead.id });
      expect(asLead!.canSetUrgency).toBe(false);
    }
    const mine = await getTicketDetail(db, { projectId: w.project.id, ticketId: waiting.id, userId: w.req.id });
    expect(mine!.openTurn).not.toBeNull();
  });
});
