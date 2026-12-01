import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "../helpers/db";
import { addMember, makeProject, signUp } from "../helpers/world";
import { createAuth } from "@/lib/auth";
import type { Db } from "@/lib/db";
import { notifications } from "@/lib/db/schema";
import { ForbiddenError } from "@/lib/access";
import { setPermission } from "@/lib/permissions";
import { createDraft, getActorCtx, performAction, setUrgency } from "@/lib/tickets/service";
import { applyAction, availableActions, TransitionError, type ActorCtx, type TicketAction } from "@/lib/tickets/state-machine";
import { listTickets } from "@/lib/tickets/list";
import { viewsFor } from "@/lib/tickets/views";
import { requestRereview } from "@/lib/review/rereview";
import { upsertGroup, setGroupMembers } from "@/lib/groups/service";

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
  return act(d, { type: "submit", target: null }, w.req);
};

describe("티켓 분류 권한(tickets.triage)", () => {
  test("getActorCtx는 권한 집합을 담는다", async () => {
    expect([...(await ctx(w.dev)).permissions!]).toEqual(["tickets.triage"]);
    expect((await ctx(w.dev2)).permissions!.size).toBe(0);
  });

  test("리드 큐 대상 지정을 할 수 있다(권한 없는 개발자는 못 한다)", async () => {
    const t = await leadQueueTicket();
    await expect(act(t, { type: "assignTarget", target: { kind: "group", groupId: w.g.id } }, w.dev2)).rejects.toBeInstanceOf(TransitionError);
    const after = await act(t, { type: "assignTarget", target: { kind: "group", groupId: w.g.id } }, w.dev);
    expect(after).toMatchObject({ status: "queued", targetGroupId: w.g.id });
  });

  test("'안 하기로 함' 종결은 되고 기타 종결은 거부", async () => {
    const t = await leadQueueTicket();
    await expect(act(t, { type: "close", reason: "other", note: "정리" }, w.dev)).rejects.toBeInstanceOf(TransitionError);
    await expect(act(t, { type: "close", reason: "wont_do" }, w.dev2)).rejects.toBeInstanceOf(TransitionError);
    expect(await act(t, { type: "close", reason: "wont_do" }, w.dev)).toMatchObject({ status: "closed", closeReason: "wont_do" });
  });

  test("가져가기(claim)·다시 열기는 리드 그대로", async () => {
    const t = await leadQueueTicket();
    await expect(act(t, { type: "claim" }, w.dev)).rejects.toBeInstanceOf(TransitionError);
    const actions = availableActions(
      { status: "queued", authorId: w.req.id, targetUserId: null, targetGroupId: null, assigneeId: null },
      await ctx(w.dev),
    );
    expect(actions).toContain("assignTarget");
    expect(actions).not.toContain("claim");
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
    const system: ActorCtx = { userId: null, role: "system", groupIds: [] };
    const t = { status: "queued" as const, authorId: "a", targetUserId: null, targetGroupId: null, assigneeId: null };
    expect(() => applyAction(t, { type: "assignTarget", target: null }, system)).toThrow(TransitionError);
  });
});
