import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { and, asc, eq } from "drizzle-orm";
import { createTestDb } from "../helpers/db";
import { addMember, enableAi, makeProject, signUp } from "../helpers/world";
import { createAuth } from "@/lib/auth";
import { ForbiddenError } from "@/lib/access";
import type { Db } from "@/lib/db";
import { notifications, ticketEvents, tickets } from "@/lib/db/schema";
import { ConflictError, createDraft, getActorCtx, performAction } from "@/lib/tickets/service";
import { editTicket, TicketEditInputError } from "@/lib/tickets/edit";
import { InvalidTargetError, NO_TARGET } from "@/lib/tickets/targets";
import { setGroupMembers, upsertGroup } from "@/lib/groups/service";
import type { Target } from "@/lib/tickets/targets";

// 수정 뒤 kickJobs()가 부르는 after()는 요청 범위 밖에서 던지므로 no-op으로 바꾼다.
vi.mock("next/server", () => ({ after: () => {}, connection: async () => {} }));

async function buildWorld(db: Db) {
  const auth = createAuth(db);
  const lead = await signUp(auth, "lead@example.com", "리드");
  const lead2 = await signUp(auth, "lead2@example.com", "리드2");
  const dev1 = await signUp(auth, "dev1@example.com", "개발1");
  const dev2 = await signUp(auth, "dev2@example.com", "개발2");
  const dev3 = await signUp(auth, "dev3@example.com", "개발3");
  const req = await signUp(auth, "req@example.com", "요청자");
  const req2 = await signUp(auth, "req2@example.com", "요청자2");
  const outsider = await signUp(auth, "out@example.com", "외부인");
  const { project, orgId } = await makeProject(db, auth, "edit-proj", lead.id, { isDemo: true });
  await enableAi(db, project.id, lead.id);
  await addMember(auth, orgId, lead2.id, "lead");
  for (const u of [dev1, dev2, dev3]) await addMember(auth, orgId, u.id, "developer");
  await addMember(auth, orgId, req.id, "requester");
  await addMember(auth, orgId, req2.id, "requester");
  const g1 = await upsertGroup(db, { projectId: project.id, name: "백엔드", scopeDescription: "API", repoTags: [] });
  const g2 = await upsertGroup(db, { projectId: project.id, name: "프론트", scopeDescription: "UI", repoTags: [] });
  await setGroupMembers(db, g1.id, [dev1.id, dev2.id]);
  await setGroupMembers(db, g2.id, [dev3.id]);
  return { project, lead, lead2, dev1, dev2, dev3, req, req2, outsider, g1, g2 };
}

describe("editTicket (PGlite)", () => {
  let db: Db;
  let close: () => Promise<void>;
  let w: Awaited<ReturnType<typeof buildWorld>>;

  beforeAll(async () => {
    ({ db, close } = await createTestDb());
    w = await buildWorld(db);
  });
  afterAll(async () => close());

  /** 요청자가 쓴 티켓을 target으로 제출한 상태. */
  async function submitted(target: Target = NO_TARGET, extra: { authorId?: string; body?: string } = {}) {
    const authorId = extra.authorId ?? w.req.id;
    const d = await createDraft(db, {
      projectId: w.project.id,
      authorId,
      title: "로그인이 안 돼요",
      body: extra.body ?? "재현: 버튼을 눌러요",
      category: "defect",
      urgency: "normal",
    });
    const t = await performAction(db, {
      ticketId: d.id,
      expectedVersion: d.version,
      action: { type: "submit", target },
      actor: await getActorCtx(db, w.project.id, authorId),
    });
    await db.delete(notifications).where(eq(notifications.ticketId, t.id)); // 제출 알림은 이 시험의 관심사가 아니다
    return t;
  }
  const get = async (id: string) => (await db.select().from(tickets).where(eq(tickets.id, id)))[0];
  const evs = (id: string, type: string) =>
    db.select().from(ticketEvents).where(and(eq(ticketEvents.ticketId, id), eq(ticketEvents.type, type))).orderBy(asc(ticketEvents.createdAt));
  const notes = (id: string) => db.select().from(notifications).where(eq(notifications.ticketId, id));

  test("작성자: queued 티켓의 제목·본문·카테고리를 고친다 — edited_at, 버전, 이벤트(본문은 표시만)", async () => {
    const t = await submitted();
    expect(t.editedAt).toBeNull();
    const u = await editTicket(db, {
      ticketId: t.id,
      actorId: w.req.id,
      expectedVersion: t.version,
      patch: { title: "  로그인이 자꾸 안 돼요  ", body: "아주 긴 본문 내용 ".repeat(50), category: "improvement" },
    });
    expect(u.title).toBe("로그인이 자꾸 안 돼요");
    expect(u.category).toBe("improvement");
    expect(u.status).toBe("queued");
    expect(u.version).toBe(t.version + 1);
    expect(u.editedAt).toBeInstanceOf(Date);
    const [ev] = await evs(t.id, "ticket_edited");
    expect(ev.actorId).toBe(w.req.id);
    expect(ev.from).toEqual({ title: "로그인이 안 돼요", category: "defect", body: true });
    expect(ev.to).toEqual({ title: "로그인이 자꾸 안 돼요", category: "improvement", body: true });
    expect(JSON.stringify(ev)).not.toContain("아주 긴 본문");
    expect(JSON.stringify(ev)).not.toContain("재현: 버튼을 눌러요");
  });

  test("작성자: assigned(사람 대상) 티켓도 고칠 수 있다", async () => {
    const t = await submitted({ groupId: null, userId: w.dev1.id });
    expect(t.status).toBe("assigned");
    const u = await editTicket(db, { ticketId: t.id, actorId: w.req.id, expectedVersion: t.version, patch: { title: "바꾼 제목" } });
    expect(u.title).toBe("바꾼 제목");
    expect(u.status).toBe("assigned");
    expect(u.assigneeId).toBe(w.dev1.id);
  });

  test("진행 중부터는 거부(작성자·리드 모두)", async () => {
    const t = await submitted({ groupId: w.g1.id, userId: null });
    const claimed = await performAction(db, {
      ticketId: t.id,
      expectedVersion: t.version,
      action: { type: "claim" },
      actor: await getActorCtx(db, w.project.id, w.dev1.id),
    });
    expect(claimed.status).toBe("in_progress");
    for (const actorId of [w.req.id, w.lead.id]) {
      await expect(editTicket(db, { ticketId: t.id, actorId, expectedVersion: claimed.version, patch: { title: "안 돼요" } })).rejects.toBeInstanceOf(
        ForbiddenError,
      );
    }
    expect((await get(t.id)).title).toBe("로그인이 안 돼요");
  });

  test("다른 요청자·개발자·외부인은 거부", async () => {
    const t = await submitted();
    for (const actorId of [w.req2.id, w.dev1.id, w.outsider.id]) {
      await expect(editTicket(db, { ticketId: t.id, actorId, expectedVersion: t.version, patch: { title: "남의 글" } })).rejects.toBeInstanceOf(ForbiddenError);
    }
  });

  test("없는 티켓·제출 전(draft) 티켓은 수정 대상이 아니다", async () => {
    await expect(
      editTicket(db, { ticketId: "00000000-0000-4000-8000-000000000000", actorId: w.req.id, expectedVersion: 0, patch: { title: "x" } }),
    ).rejects.toThrow("티켓을 찾을 수 없어요.");
    const d = await createDraft(db, { projectId: w.project.id, authorId: w.req.id, title: "초안", body: "", category: "defect", urgency: "low" });
    await expect(editTicket(db, { ticketId: d.id, actorId: w.req.id, expectedVersion: d.version, patch: { title: "x" } })).rejects.toBeInstanceOf(ForbiddenError);
  });

  test("리드: 카테고리·제목·본문을 고칠 수 있다(대상은 제외)", async () => {
    const t = await submitted();
    const u = await editTicket(db, { ticketId: t.id, actorId: w.lead.id, expectedVersion: t.version, patch: { category: "feature", title: "분류 정리" } });
    expect(u.category).toBe("feature");
    expect(u.editedAt).toBeInstanceOf(Date);
    const [ev] = await evs(t.id, "ticket_edited");
    expect(ev.actorId).toBe(w.lead.id);
    await expect(
      editTicket(db, { ticketId: t.id, actorId: w.lead.id, expectedVersion: u.version, patch: { target: { groupId: w.g1.id, userId: null } } }),
    ).rejects.toBeInstanceOf(ForbiddenError);
    expect((await get(t.id)).targetGroupId).toBeNull();
  });

  test("버전이 다르면 충돌(ConflictError, 안내 문구)", async () => {
    const t = await submitted();
    await editTicket(db, { ticketId: t.id, actorId: w.req.id, expectedVersion: t.version, patch: { title: "첫 수정" } });
    const err = await editTicket(db, { ticketId: t.id, actorId: w.lead.id, expectedVersion: t.version, patch: { title: "늦은 수정" } }).catch((e) => e);
    expect(err).toBeInstanceOf(ConflictError);
    expect(err.message).toBe("다른 사람이 먼저 바꿨어요. 새로고침해 주세요.");
    expect((await get(t.id)).title).toBe("첫 수정");
  });

  test("아무것도 안 바뀌면 아무것도 쓰지 않는다(버전·edited_at·이벤트·알림)", async () => {
    const t = await submitted({ groupId: null, userId: w.dev1.id });
    const before = (await notes(t.id)).length;
    const u = await editTicket(db, {
      ticketId: t.id,
      actorId: w.req.id,
      expectedVersion: t.version,
      patch: { title: t.title, body: t.body, category: t.category, urgency: t.urgency, target: { groupId: null, userId: w.dev1.id } },
    });
    expect(u.version).toBe(t.version);
    expect(u.editedAt).toBeNull();
    expect(await evs(t.id, "ticket_edited")).toHaveLength(0);
    expect(await evs(t.id, "urgency_changed")).toHaveLength(0);
    expect((await notes(t.id)).length).toBe(before);
    const empty = await editTicket(db, { ticketId: t.id, actorId: w.req.id, expectedVersion: t.version, patch: {} });
    expect(empty.version).toBe(t.version);
  });

  test("긴급도만 바꾸면 urgency_changed만 남고 edited_at은 그대로", async () => {
    const t = await submitted();
    const u = await editTicket(db, { ticketId: t.id, actorId: w.req.id, expectedVersion: t.version, patch: { urgency: "urgent" } });
    expect(u.urgency).toBe("urgent");
    expect(u.version).toBe(t.version + 1);
    expect(u.editedAt).toBeNull();
    expect(await evs(t.id, "ticket_edited")).toHaveLength(0);
    const [ev] = await evs(t.id, "urgency_changed");
    expect(ev.from).toEqual({ urgency: "normal" });
    expect(ev.to).toEqual({ urgency: "urgent" });
    // 긴급도 변경도 알린다(형준 결정): 리드 큐 티켓이라 리드들에게 하나씩.
    const ns = await notes(t.id);
    expect(ns.map((n) => n.userId).sort()).toEqual([w.lead.id, w.lead2.id].sort());
    expect(ns.every((n) => n.kind === "urgency_changed")).toBe(true);
  });

  test("내용과 긴급도를 같이 바꾸면 이벤트 둘, 버전은 한 번만 오른다", async () => {
    const t = await submitted();
    const u = await editTicket(db, { ticketId: t.id, actorId: w.req.id, expectedVersion: t.version, patch: { title: "같이", urgency: "high" } });
    expect(u.version).toBe(t.version + 1);
    expect(u.editedAt).toBeInstanceOf(Date);
    expect(await evs(t.id, "ticket_edited")).toHaveLength(1);
    expect(await evs(t.id, "urgency_changed")).toHaveLength(1);
    // 알림은 수정 한 번에 받는 사람마다 하나(수정 알림)만.
    const ns = await notes(t.id);
    expect(ns.map((n) => n.userId).sort()).toEqual([w.lead.id, w.lead2.id].sort());
    expect(ns.every((n) => n.kind === "ticket_edited")).toBe(true);
  });

  test("대상 변경: 리드 큐 → 그룹은 queued 재배치, 그룹원에게 알림 한 번(행위자 제외)", async () => {
    const t = await submitted(NO_TARGET);
    const u = await editTicket(db, { ticketId: t.id, actorId: w.req.id, expectedVersion: t.version, patch: { target: { groupId: w.g2.id, userId: null } } });
    expect(u).toMatchObject({ status: "queued", targetGroupId: w.g2.id, assigneeId: null });
    expect(u.editedAt).toBeInstanceOf(Date);
    const [ev] = await evs(t.id, "ticket_edited");
    expect(ev.from).toEqual({ targetGroupId: null, assigneeId: null });
    expect(ev.to).toEqual({ targetGroupId: w.g2.id, assigneeId: null });
    const ns = await notes(t.id);
    expect(ns.map((n) => n.userId)).toEqual([w.dev3.id]);
    expect(ns[0].kind).toBe("assignTarget");
  });

  test("대상 변경: 그룹 → 사람은 assigned, 그 사람에게만 알림 / 사람 → 리드 큐는 리드들에게", async () => {
    const t = await submitted({ groupId: w.g1.id, userId: null });
    const a = await editTicket(db, { ticketId: t.id, actorId: w.req.id, expectedVersion: t.version, patch: { target: { groupId: null, userId: w.dev2.id } } });
    expect(a).toMatchObject({ status: "assigned", targetGroupId: null, assigneeId: w.dev2.id });
    expect((await notes(t.id)).map((n) => n.userId)).toEqual([w.dev2.id]);
    const b = await editTicket(db, { ticketId: t.id, actorId: w.req.id, expectedVersion: a.version, patch: { target: NO_TARGET } });
    expect(b).toMatchObject({ status: "queued", assigneeId: null, targetGroupId: null });
    const ids = (await notes(t.id)).map((n) => n.userId).sort();
    expect(ids).toEqual([w.dev2.id, w.lead.id, w.lead2.id].sort());
  });

  test("대상이 프로젝트에 없으면 거부", async () => {
    const t = await submitted();
    await expect(
      editTicket(db, { ticketId: t.id, actorId: w.req.id, expectedVersion: t.version, patch: { target: { groupId: null, userId: w.req2.id } } }),
    ).rejects.toBeInstanceOf(InvalidTargetError);
  });

  test("알림 받는 사람: 사람 대상이면 그 사람, 그룹이면 그룹원, 리드 큐면 리드들(행위자 제외)", async () => {
    const person = await submitted({ groupId: null, userId: w.dev1.id });
    await editTicket(db, { ticketId: person.id, actorId: w.req.id, expectedVersion: person.version, patch: { body: "본문을 고쳤어요" } });
    expect((await notes(person.id)).map((n) => [n.userId, n.kind])).toEqual([[w.dev1.id, "ticket_edited"]]);

    const group = await submitted({ groupId: w.g1.id, userId: null });
    await editTicket(db, { ticketId: group.id, actorId: w.req.id, expectedVersion: group.version, patch: { title: "그룹 건 수정" } });
    expect((await notes(group.id)).map((n) => n.userId).sort()).toEqual([w.dev1.id, w.dev2.id].sort());

    const queue = await submitted(NO_TARGET);
    await editTicket(db, { ticketId: queue.id, actorId: w.req.id, expectedVersion: queue.version, patch: { title: "리드 큐 건 수정" } });
    expect((await notes(queue.id)).map((n) => n.userId).sort()).toEqual([w.lead.id, w.lead2.id].sort());

    // 리드가 직접 고치면 본인은 빠진다
    const q2 = await submitted(NO_TARGET);
    await editTicket(db, { ticketId: q2.id, actorId: w.lead.id, expectedVersion: q2.version, patch: { category: "inquiry" } });
    expect((await notes(q2.id)).map((n) => n.userId)).toEqual([w.lead2.id]);
  });

  test("제목이 비면 거부(TicketEditInputError)", async () => {
    const t = await submitted();
    await expect(editTicket(db, { ticketId: t.id, actorId: w.req.id, expectedVersion: t.version, patch: { title: "   " } })).rejects.toBeInstanceOf(
      TicketEditInputError,
    );
  });
});
