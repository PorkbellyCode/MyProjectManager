import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { and, eq } from "drizzle-orm";
import { createTestDb } from "../helpers/db";
import { addMember, makeProject, signUp } from "../helpers/world";
import { createAuth } from "@/lib/auth";
import type { Db } from "@/lib/db";
import { notifications } from "@/lib/db/schema";
import { ForbiddenError } from "@/lib/access";
import { setPermission, canTriage } from "@/lib/permissions";
import { changeMemberRole, ProjectRuleError } from "@/lib/projects/service";
import { memberPermissionEvents } from "@/lib/db/schema";
import { createDraft, getActorCtx, performAction, setUrgency } from "@/lib/tickets/service";
import { applyAction, availableActions, TransitionError, type ActorCtx, type TicketAction } from "@/lib/tickets/state-machine";
import { listTickets } from "@/lib/tickets/list";
import { viewsFor } from "@/lib/tickets/views";
import { requestRereview } from "@/lib/review/rereview";
import { upsertGroup, setGroupMembers } from "@/lib/groups/service";
import { NO_TARGET } from "@/lib/tickets/targets";

type U = { id: string };
let db: Db;
let close: () => Promise<void>;
let w: { project: { id: string }; lead: U; dev: U; dev2: U; req: U; g: { id: string } };

beforeAll(async () => {
  ({ db, close } = await createTestDb());
  const auth = createAuth(db);
  const lead = await signUp(auth, "lead@tri.test", "리드");
  const dev = await signUp(auth, "dev@tri.test", "분류자");
  const dev2 = await signUp(auth, "dev2@tri.test", "개발2");
  const req = await signUp(auth, "req@tri.test", "요청자");
  const { project, orgId } = await makeProject(db, auth, "tri-proj", lead.id);
  await addMember(auth, orgId, dev.id, "developer");
  await addMember(auth, orgId, dev2.id, "developer");
  await addMember(auth, orgId, req.id, "requester");
  const g = await upsertGroup(db, { projectId: project.id, name: "백엔드", scopeDescription: "API", repoTags: [] });
  await setGroupMembers(db, g.id, [dev2.id]);
  await setPermission(db, { projectId: project.id, targetUserId: dev.id, permission: "tickets.triage", on: true, actorId: lead.id });
  w = { project, lead, dev, dev2, req, g };
});
afterAll(async () => close());

const ctx = (u: U) => getActorCtx(db, w.project.id, u.id);
const act = async (t: { id: string; version: number }, action: TicketAction, u: U) =>
  performAction(db, { ticketId: t.id, expectedVersion: t.version, action, actor: await ctx(u) });
const leadQueueTicket = async () => {
  const d = await createDraft(db, { projectId: w.project.id, authorId: w.req.id, title: "분류 건", body: "", category: "defect", urgency: "normal" });
  return act(d, { type: "submit", target: NO_TARGET }, w.req);
};

describe("티켓 분류 권한(tickets.triage)", () => {
  test("getActorCtx는 권한 집합을 담는다", async () => {
    expect([...(await ctx(w.dev)).permissions!]).toEqual(["tickets.triage"]);
    expect((await ctx(w.dev2)).permissions!.size).toBe(0);
  });

  test("리드 큐 대상 지정을 할 수 있다(권한 없는 개발자는 못 한다)", async () => {
    const t = await leadQueueTicket();
    await expect(act(t, { type: "assignTarget", target: { groupId: w.g.id, userId: null } }, w.dev2)).rejects.toBeInstanceOf(TransitionError);
    const after = await act(t, { type: "assignTarget", target: { groupId: w.g.id, userId: null } }, w.dev);
    expect(after).toMatchObject({ status: "queued", targetGroupId: w.g.id });
  });

  test("'안 하기로 함' 종결은 되고 기타 종결은 거부", async () => {
    const t = await leadQueueTicket();
    await expect(act(t, { type: "close", reason: "other", note: "정리" }, w.dev)).rejects.toBeInstanceOf(TransitionError);
    await expect(act(t, { type: "close", reason: "wont_do" }, w.dev2)).rejects.toBeInstanceOf(TransitionError);
    expect(await act(t, { type: "close", reason: "wont_do" }, w.dev)).toMatchObject({ status: "closed", closeReason: "wont_do" });
  });

  test("미배정 티켓 가져가기는 개발자 누구나(분류 권한과 무관), 다시 열기는 리드만", async () => {
    const t = await leadQueueTicket();
    expect((await act(t, { type: "claim" }, w.dev2)).assigneeId).toBe(w.dev2.id);
    const actions = availableActions(
      { status: "queued", authorId: w.req.id, targetGroupId: null, assigneeId: null },
      await ctx(w.dev),
    );
    expect(actions).toContain("assignTarget");
    expect(actions).toContain("claim");
    expect(actions).not.toContain("reopenClosed");
  });

  test("다른 사람 티켓 긴급도를 바꿀 수 있다(권한 없는 개발자는 거부)", async () => {
    const t = await leadQueueTicket();
    expect((await setUrgency(db, { ticketId: t.id, to: "high", actorId: w.dev.id })).urgency).toBe("high");
    await expect(setUrgency(db, { ticketId: t.id, to: "low", actorId: w.dev2.id })).rejects.toBeInstanceOf(ForbiddenError);
  });

  test("리드 큐 탭을 본다(목록·뷰 목록), 권한 없는 개발자는 못 본다", async () => {
    const t = await leadQueueTicket();
    const mine = await listTickets(db, { projectId: w.project.id, userId: w.dev.id, view: "lead" });
    expect(mine.view).toBe("lead");
    expect(mine.views).toContain("lead");
    expect(mine.rows.map((r) => r.id)).toContain(t.id);
    const other = await listTickets(db, { projectId: w.project.id, userId: w.dev2.id, view: "lead" });
    expect(other.view).toBe("mine");
    expect(other.views).not.toContain("lead");
    expect(viewsFor("developer", new Set(["tickets.triage"]))).toContain("lead");
    expect(viewsFor("developer")).not.toContain("lead");
    expect(viewsFor("requester", new Set(["tickets.triage"]))).not.toContain("lead");
  });

  test("AI 다시 검토는 리드 그대로(분류 권한자는 남의 티켓에 거부)", async () => {
    const t = await leadQueueTicket();
    await expect(requestRereview(db, { ticketId: t.id, actorId: w.dev.id })).rejects.toBeInstanceOf(ForbiddenError);
  });

  test("리드 큐 알림 받는 사람에 분류 권한자는 없다(리드만)", async () => {
    const t = await leadQueueTicket();
    const rows = await db.select().from(notifications).where(eq(notifications.ticketId, t.id));
    const to = rows.map((n) => n.userId);
    expect(to).toContain(w.lead.id);
    expect(to).not.toContain(w.dev.id);
  });

  test("system·권한 필드 없는 행위자는 영향 없음", () => {
    const system: ActorCtx = { userId: null, role: "system", groupIds: [], permissions: new Set() };
    const t = { status: "queued" as const, authorId: "a", targetGroupId: null, assigneeId: null };
    expect(() => applyAction(t, { type: "assignTarget", target: NO_TARGET }, system)).toThrow(TransitionError);
  });
});

describe("분류 권한 정리(fix round 1)", () => {
  const set = (userId: string, on: boolean) =>
    setPermission(db, { projectId: w.project.id, targetUserId: userId, permission: "tickets.triage", on, actorId: w.lead.id });

  test("요청자에게 tickets.triage 부여는 거부, 회수는 된다", async () => {
    await expect(set(w.req.id, true)).rejects.toBeInstanceOf(ProjectRuleError);
    await expect(set(w.req.id, false)).resolves.toBeUndefined();
  });

  test("요청자로 강등하면 분류 권한 행이 지워지고 revoke 기록이 남는다(다른 권한은 유지)", async () => {
    const auth = createAuth(db);
    const u = await signUp(auth, "demote@tri.test", "강등");
    const { orgId } = await makeProject(db, auth, "tri-demote", u.id);
    void orgId;
    // 같은 프로젝트(w.project)의 멤버로 추가
    const [{ organizationId }] = await db.execute<{ organizationId: string }>(
      (await import("drizzle-orm")).sql`select organization_id as "organizationId" from projects where id = ${w.project.id}`,
    ).then((r) => (r as { rows: { organizationId: string }[] }).rows);
    await addMember(auth, organizationId, u.id, "developer");
    await set(u.id, true);
    await setPermission(db, { projectId: w.project.id, targetUserId: u.id, permission: "domain.edit", on: true, actorId: w.lead.id });
    await changeMemberRole(db, { projectId: w.project.id, userId: u.id, role: "requester" });
    const perms = (await ctx(u)).permissions;
    expect(perms.has("tickets.triage")).toBe(false);
    expect(perms.has("domain.edit")).toBe(true);
    const ev = await db
      .select()
      .from(memberPermissionEvents)
      .where(and(eq(memberPermissionEvents.userId, u.id), eq(memberPermissionEvents.permission, "tickets.triage")));
    expect(ev.map((e) => e.action).sort()).toEqual(["grant", "revoke"]);
  });

  test("권한 회수 직후 setUrgency·assignTarget은 거부된다", async () => {
    const auth = createAuth(db);
    const u = await signUp(auth, "revoke@tri.test", "회수");
    const [{ organizationId }] = await db.execute<{ organizationId: string }>(
      (await import("drizzle-orm")).sql`select organization_id as "organizationId" from projects where id = ${w.project.id}`,
    ).then((r) => (r as { rows: { organizationId: string }[] }).rows);
    await addMember(auth, organizationId, u.id, "developer");
    await set(u.id, true);
    const t = await leadQueueTicket();
    const staleActor = await ctx(u);
    expect((await setUrgency(db, { ticketId: t.id, to: "high", actorId: u.id })).urgency).toBe("high");
    await set(u.id, false);
    await expect(setUrgency(db, { ticketId: t.id, to: "low", actorId: u.id })).rejects.toBeInstanceOf(ForbiddenError);
    const fresh = await leadQueueTicket();
    await expect(act(fresh, { type: "assignTarget", target: NO_TARGET }, u)).rejects.toBeInstanceOf(TransitionError);
    expect(staleActor.permissions.has("tickets.triage")).toBe(true); // 이전에 만든 문맥이 아니라 새로 읽은 값이 기준
  });

  test("리드 큐가 아닌 티켓도 안 하기로 함 종결이 된다", async () => {
    const d = await createDraft(db, { projectId: w.project.id, authorId: w.req.id, title: "그룹 건", body: "", category: "defect", urgency: "normal" });
    const t = await act(d, { type: "submit", target: { groupId: w.g.id, userId: null } }, w.req);
    expect(await act(t, { type: "close", reason: "wont_do" }, w.dev)).toMatchObject({ status: "closed", closeReason: "wont_do" });
  });

  test("canTriage 헬퍼: 리드, 권한 가진 비요청자만", () => {
    const has = new Set(["tickets.triage" as const]);
    expect(canTriage({ role: "lead", permissions: new Set() })).toBe(true);
    expect(canTriage({ role: "developer", permissions: has })).toBe(true);
    expect(canTriage({ role: "developer", permissions: new Set() })).toBe(false);
    expect(canTriage({ role: "requester", permissions: has })).toBe(false);
    expect(canTriage({ role: "system", permissions: has })).toBe(false);
  });
});
