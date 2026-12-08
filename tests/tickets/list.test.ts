import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createTestDb } from "../helpers/db";
import { ensureDefaultProfiles } from "@/lib/agents/profiles";
import { addMember, makeProject, signUp } from "../helpers/world";
import { createAuth } from "@/lib/auth";
import { NO_TARGET } from "@/lib/tickets/targets";
import { ForbiddenError } from "@/lib/access";
import type { Db } from "@/lib/db";
import { notifications, tickets } from "@/lib/db/schema";
import type { Urgency } from "@/lib/db/schema/tickets";
import { setGroupMembers, upsertGroup } from "@/lib/groups/service";
import { listTickets, searchTickets } from "@/lib/tickets/list";
import { createDraft, getActorCtx, performAction } from "@/lib/tickets/service";
import type { Target, TicketAction } from "@/lib/tickets/state-machine";
import { listNotifications, markNotificationsRead, countUnread } from "@/lib/notifications/queries";
import { eq } from "drizzle-orm";

type U = { id: string };

describe("ticket list views (PGlite)", () => {
  let db: Db;
  let close: () => Promise<void>;
  let w: Awaited<ReturnType<typeof world>>;

  async function world(db: Db) {
    const auth = createAuth(db);
    const lead = await signUp(auth, "lead@list.test", "리드");
    const fe = await signUp(auth, "fe@list.test", "프론트");
    const be = await signUp(auth, "be@list.test", "백엔드개발");
    const req = await signUp(auth, "req@list.test", "요청자");
    const req2 = await signUp(auth, "req2@list.test", "요청자2");
    const outsider = await signUp(auth, "out@list.test", "외부인");
    const { project, orgId } = await makeProject(db, auth, "list-proj", lead.id);
    await ensureDefaultProfiles(db, project.id, lead.id);
    await makeProject(db, auth, "list-other", outsider.id);
    await addMember(auth, orgId, fe.id, "developer");
    await addMember(auth, orgId, be.id, "developer");
    await addMember(auth, orgId, req.id, "requester");
    await addMember(auth, orgId, req2.id, "requester");
    const gFe = await upsertGroup(db, { projectId: project.id, name: "프론트", scopeDescription: "UI", repoTags: [] });
    const gBe = await upsertGroup(db, { projectId: project.id, name: "백엔드", scopeDescription: "API", repoTags: [] });
    await setGroupMembers(db, gFe.id, [fe.id]);
    await setGroupMembers(db, gBe.id, [be.id]);
    return { project, lead, fe, be, req, req2, outsider, gFe, gBe };
  }

  const ctx = (u: U) => getActorCtx(db, w.project.id, u.id);
  const act = async (t: { id: string; version: number }, action: TicketAction, u: U) =>
    performAction(db, { ticketId: t.id, expectedVersion: t.version, action, actor: await ctx(u) });
  const draft = (author: U, title: string, urgency: Urgency = "normal") =>
    createDraft(db, { projectId: w.project.id, authorId: author.id, title, body: "", category: "defect", urgency });
  const submitted = async (author: U, title: string, target: Target, urgency: Urgency = "normal") => act(await draft(author, title, urgency), { type: "submit", target }, author);
  const titles = async (u: U, view: Parameters<typeof listTickets>[1]["view"], extra: Partial<Parameters<typeof listTickets>[1]> = {}) =>
    (await listTickets(db, { projectId: w.project.id, userId: u.id, view, ...extra })).rows.map((r) => r.title).sort();

  let t: Record<string, { id: string; version: number; number: number }>;

  beforeAll(async () => {
    ({ db, close } = await createTestDb());
    w = await world(db);
    t = {};
    t.feQueue = await submitted(w.req, "프론트 큐", { groupId: w.gFe.id, userId: null }, "high");
    t.beQueue = await submitted(w.req, "백엔드 큐", { groupId: w.gBe.id, userId: null }, "urgent");
    t.leadQueue = await submitted(w.req, "미배정", NO_TARGET, "low");
    t.feAssigned = await submitted(w.req2, "프론트에게 배정", { groupId: null, userId: w.fe.id });
    const claimed = await submitted(w.req, "프론트가 진행", { groupId: w.gFe.id, userId: null });
    t.feWorking = await act(claimed, { type: "claim" }, w.fe);
    const done = await act(await act(await submitted(w.req, "확인 대기 건", { groupId: w.gFe.id, userId: null }), { type: "claim" }, w.fe), { type: "resolve" }, w.fe);
    t.resolved = done;
    const closedBase = await act(await submitted(w.req2, "끝난 건", { groupId: w.gFe.id, userId: null }), { type: "claim" }, w.fe);
    t.closed = await act(closedBase, { type: "close", reason: "wont_do" }, w.lead);
    t.reqDraft = await draft(w.req, "요청자 초안");
    // 제출되지 않은 채 AI로 해결된 티켓과 검토 중인 티켓(req2). AI 검토 탭에서 모두에게 보인다.
    const wd = await draft(w.req2, "철회된 초안 건");
    await db.update(tickets).set({ status: "withdrawn_ai_resolved", withdrawKind: "already_resolved" }).where(eq(tickets.id, wd.id));
    const rv = await draft(w.req2, "검토 중인 초안 건");
    await db.update(tickets).set({ status: "ai_reviewing" }).where(eq(tickets.id, rv.id));
    t.req2Draft = await draft(w.req2, "다른 사람 초안");
  });
  afterAll(async () => close());

  const list = (u: U, extra: Partial<Parameters<typeof listTickets>[1]> = {}) => listTickets(db, { projectId: w.project.id, userId: u.id, ...extra });
  const badges = async (u: U) => Object.fromEntries((await list(u, { view: "mine" })).rows.map((r) => [r.title, r.badge]));

  test("탭은 역할과 상관없이 내 티켓·전체·AI 검토, 기본은 내 티켓", async () => {
    for (const u of [w.lead, w.fe, w.req]) {
      const r = await list(u);
      expect(r.views).toEqual(["mine", "all", "ai"]);
      expect(r.view).toBe("mine");
    }
  });

  test("내 티켓(개발자): 나에게 배정된 티켓, 할 일 배지, 끝난 건은 상태 필터가 있을 때만", async () => {
    expect(await badges(w.fe)).toEqual({ "프론트가 진행": "todo", "프론트에게 배정": "todo", "확인 대기 건": null });
    expect(await titles(w.fe, "mine", { status: ["closed"] })).toEqual(["끝난 건"]);
    expect(await titles(w.be, "mine")).toEqual([]);
  });

  test("내 티켓(요청자): 내가 보낸 제출된 요청, 처리 완료는 확인 필요 배지로 맨 위", async () => {
    const r = await list(w.req, { view: "mine" });
    expect(r.rows[0]).toMatchObject({ title: "확인 대기 건", badge: "confirm" });
    expect(Object.fromEntries(r.rows.map((x) => [x.title, x.badge]))).toEqual({
      "확인 대기 건": "confirm",
      "프론트 큐": "request",
      "백엔드 큐": "request",
      "미배정": "request",
      "프론트가 진행": "request",
    });
  });

  test("내 티켓: 내가 담당이면서 요청자면 할 일", async () => {
    const own = await submitted(w.fe, "내가 낸 내 일", { groupId: null, userId: w.fe.id });
    expect((await badges(w.fe))["내가 낸 내 일"]).toBe("todo");
    await db.delete(tickets).where(eq(tickets.id, own.id));
  });

  test("전체: 제출된 모든 티켓(종결 포함), 누구나 같은 목록", async () => {
    for (const u of [w.lead, w.fe, w.req]) {
      expect(await titles(u, "all")).toEqual(["끝난 건", "미배정", "백엔드 큐", "프론트 큐", "프론트가 진행", "프론트에게 배정", "확인 대기 건"].sort());
    }
  });

  test("AI 검토: 남의 것도 보이지만 작성 중(draft)은 작성자에게만 보인다", async () => {
    for (const u of [w.lead, w.fe]) expect(await titles(u, "ai")).toEqual(["검토 중인 초안 건", "철회된 초안 건"].sort());
    expect(await titles(w.req, "ai")).toEqual(["검토 중인 초안 건", "요청자 초안", "철회된 초안 건"].sort());
    expect(await titles(w.req2, "ai")).toEqual(["검토 중인 초안 건", "다른 사람 초안", "철회된 초안 건"].sort());
    const counts = (await list(w.fe)).counts;
    expect(counts).toMatchObject({ all: 7, ai: 2 });
  });

  test("필터: 그룹(내 그룹·미배정·특정 그룹), 담당자, 요청자", async () => {
    expect(await titles(w.fe, "all", { group: ["mine"] })).toEqual(["끝난 건", "프론트 큐", "프론트가 진행", "확인 대기 건"].sort());
    expect(await titles(w.lead, "all", { group: ["mine"] })).toEqual([]);
    expect(await titles(w.fe, "all", { group: ["none"] })).toEqual(["미배정"]);
    expect(await titles(w.fe, "all", { group: [w.gBe.id] })).toEqual(["백엔드 큐"]);
    expect(await titles(w.fe, "all", { group: [w.gBe.id, "none"] })).toEqual(["미배정", "백엔드 큐"].sort());
    expect(await titles(w.lead, "all", { assignee: w.fe.id })).toEqual(["끝난 건", "프론트가 진행", "프론트에게 배정", "확인 대기 건"].sort());
    expect(await titles(w.lead, "all", { requester: w.req2.id })).toEqual(["끝난 건", "프론트에게 배정"].sort());
    expect(await titles(w.lead, "all", { group: ["not-a-uuid"] })).toEqual([]);
  });

  test("필터: 담당자 없음(none)은 그룹 큐에 있는 티켓까지 담당자가 없는 티켓 모두", async () => {
    expect(await titles(w.lead, "all", { assignee: "none" })).toEqual(["미배정", "백엔드 큐", "프론트 큐"].sort());
    // 그룹과 같이 걸면 "그 그룹인데 아직 아무도 안 맡은 티켓"
    expect(await titles(w.fe, "all", { assignee: "none", group: ["mine"] })).toEqual(["프론트 큐"]);
    // 그룹 필터의 미배정(그룹도 담당자도 없음)은 그대로
    expect(await titles(w.lead, "all", { assignee: "none", group: ["none"] })).toEqual(["미배정"]);
  });

  test("행: 요청자 이름, 등록일, 담당자와 담당 그룹 이름", async () => {
    const rows = (await list(w.lead, { view: "all" })).rows;
    const byTitle = Object.fromEntries(rows.map((r) => [r.title, r]));
    expect(byTitle["프론트가 진행"]).toMatchObject({ authorName: "요청자", assigneeName: "프론트", groupName: "프론트" });
    expect(byTitle["미배정"]).toMatchObject({ assigneeName: null, groupName: null });
    expect(byTitle["프론트 큐"].createdAt).toBeInstanceOf(Date);
  });

  test("긴급도·상태 필터, 긴급도 높은 순 정렬", async () => {
    expect(await titles(w.lead, "all", { urgency: ["urgent", "high"] })).toEqual(["백엔드 큐", "프론트 큐"].sort());
    expect(await titles(w.lead, "all", { status: ["queued"], urgency: ["low"] })).toEqual(["미배정"]);
    const r = await list(w.lead, { view: "all" });
    expect(r.rows[0].title).toBe("백엔드 큐");
    expect(r.rows.at(-1)?.urgency).toBe("low");
    expect(r.total).toBe(7);
  });

  test("탭 개수는 필터를 걸어도 뷰 전체 개수 그대로다(total만 필터 결과)", async () => {
    const f = await list(w.lead, { view: "all", urgency: ["low"], status: ["queued"] });
    expect(f.total).toBe(1);
    expect(f.counts).toMatchObject({ all: 7, ai: 2 });
    const none = await list(w.lead, { view: "all", status: ["on_hold"] });
    expect(none.total).toBe(0);
    expect(none.counts.all).toBe(7);
  });

  test("멤버가 아니면 ForbiddenError(잘못된 id 포함)", async () => {
    await expect(listTickets(db, { projectId: w.project.id, userId: w.outsider.id })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(listTickets(db, { projectId: "nope", userId: w.lead.id })).rejects.toBeInstanceOf(ForbiddenError);
  });

  test("목록에 함께 오는 고르기 목록: 그룹과 사람(요청자 포함)", async () => {
    const d = (await list(w.lead)).directory;
    expect(d.groups.map((g) => g.name).sort()).toEqual(["백엔드", "프론트"]);
    expect(d.people.map((p) => p.name)).toContain("요청자2");
  });

  test("검색: #번호, 제목 부분 일치, 다른 사람의 초안은 안 보임, 비멤버 거부", async () => {
    const byNum = await searchTickets(db, { projectId: w.project.id, userId: w.fe.id, query: `#${t.feQueue.number}` });
    expect(byNum.map((h) => h.title)).toEqual(["프론트 큐"]);
    expect((await searchTickets(db, { projectId: w.project.id, userId: w.fe.id, query: "큐" })).map((h) => h.title).sort()).toEqual(["백엔드 큐", "프론트 큐"].sort());
    // 남의 작성 중(draft)은 안 보이고, AI 검토 중·AI로 해결된 남의 티켓은 보인다.
    expect((await searchTickets(db, { projectId: w.project.id, userId: w.fe.id, query: "초안" })).map((h) => h.title).sort()).toEqual(["검토 중인 초안 건", "철회된 초안 건"].sort());
    // 본인 초안은 보이고 제목 일치라 맨 위. 형태소 갈래가 "초안"으로 다른(보이는) 티켓도 아래에 붙일 수 있다(하이브리드 검색).
    const mine = (await searchTickets(db, { projectId: w.project.id, userId: w.req.id, query: "요청자 초안" })).map((h) => h.title);
    expect(mine[0]).toBe("요청자 초안");
    expect(mine).not.toContain("다른 사람 초안");
    expect(await searchTickets(db, { projectId: w.project.id, userId: w.fe.id, query: "100%_" })).toEqual([]);
    await expect(searchTickets(db, { projectId: w.project.id, userId: w.outsider.id, query: "큐" })).rejects.toBeInstanceOf(ForbiddenError);
  });

  test("알림: 내 것만 최근순으로, 읽음 처리는 내 알림만 바꾼다", async () => {
    const feList = await listNotifications(db, w.fe.id);
    expect(feList.length).toBeGreaterThan(0);
    expect(feList.every((n) => n.ticket.projectId === w.project.id)).toBe(true);
    const sorted = [...feList].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    expect(feList.map((n) => n.id)).toEqual(sorted.map((n) => n.id));

    const [beFirst] = await db.select().from(notifications).where(eq(notifications.userId, w.be.id));
    // 다른 사람의 알림 id를 넣어도 바뀌지 않는다.
    expect(await markNotificationsRead(db, w.fe.id, [beFirst.id])).toBe(0);
    expect(await countUnread(db, w.be.id)).toBeGreaterThan(0);
    const before = await countUnread(db, w.fe.id);
    expect(await markNotificationsRead(db, w.fe.id, [feList[0].id])).toBe(1);
    expect(await countUnread(db, w.fe.id)).toBe(before - 1);
    await markNotificationsRead(db, w.fe.id);
    expect(await countUnread(db, w.fe.id)).toBe(0);
    expect(await markNotificationsRead(db, w.fe.id, [])).toBe(0);
  });
});
