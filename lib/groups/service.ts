import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { getMembership } from "@/lib/access";
import { groupMembers, groups, ticketEvents, tickets } from "@/lib/db/schema";
import { InvalidTargetError } from "@/lib/tickets/targets";

export type Group = typeof groups.$inferSelect;

/** 이름(프로젝트 안에서 유일)으로 만들거나 갱신한다. */
export async function upsertGroup(
  db: Db,
  input: { projectId: string; name: string; scopeDescription: string; repoTags: string[] },
): Promise<Group> {
  const [g] = await db
    .insert(groups)
    .values(input)
    .onConflictDoUpdate({
      target: [groups.projectId, groups.name],
      set: { scopeDescription: input.scopeDescription, repoTags: input.repoTags },
    })
    .returning();
  return g;
}

/** 그룹원 전체를 교체한다. 이 프로젝트의 lead/developer만 넣을 수 있고 요청자·비멤버는 거부한다. */
export async function setGroupMembers(db: Db, groupId: string, userIds: string[]): Promise<void> {
  const [g] = await db.select().from(groups).where(eq(groups.id, groupId));
  if (!g) throw new InvalidTargetError("그룹을 찾을 수 없어요");
  const unique = [...new Set(userIds)];
  for (const userId of unique) {
    const m = await getMembership(db, g.projectId, userId);
    if (!m || m.role === "requester") throw new InvalidTargetError();
  }
  await db.transaction(async (tx) => {
    await tx.delete(groupMembers).where(eq(groupMembers.groupId, groupId));
    if (unique.length) await tx.insert(groupMembers).values(unique.map((userId) => ({ groupId, userId })));
  });
}

/**
 * 멤버 한 명을 그룹에 넣거나 뺀다(다른 그룹원은 건드리지 않는다). 넣을 때의 규칙은 setGroupMembers와 같다:
 * 이 그룹 프로젝트의 lead/developer만, 요청자·비멤버는 거부. 이미 그 상태면 아무것도 하지 않는다.
 */
export async function setGroupMembership(db: Db, groupId: string, userId: string, on: boolean): Promise<void> {
  const [g] = await db.select().from(groups).where(eq(groups.id, groupId));
  if (!g) throw new InvalidTargetError("그룹을 찾을 수 없어요");
  if (!on) {
    await db.delete(groupMembers).where(and(eq(groupMembers.groupId, groupId), eq(groupMembers.userId, userId)));
    return;
  }
  const m = await getMembership(db, g.projectId, userId);
  if (!m || m.role === "requester") throw new InvalidTargetError();
  await db.insert(groupMembers).values({ groupId, userId }).onConflictDoNothing();
}

/**
 * 그룹을 지운다. 이 그룹 큐에서 기다리는(queued) 티켓은 리드 큐로 옮기고 `group_deleted` 이벤트를 남긴다.
 * 이미 담당자가 있는 티켓은 그대로 두고(FK가 대상 칸만 비운다), 알림은 보내지 않는다.
 */
export async function deleteGroup(db: Db, groupId: string, actorId?: string): Promise<void> {
  await db.transaction(async (tx) => {
    const [g] = await tx.select().from(groups).where(eq(groups.id, groupId));
    if (!g) return;
    const waiting = await tx
      .select({ id: tickets.id })
      .from(tickets)
      .where(and(eq(tickets.targetGroupId, groupId), eq(tickets.status, "queued"), isNull(tickets.assigneeId)));
    const ids = waiting.map((t) => t.id);
    if (ids.length) {
      await tx
        .update(tickets)
        .set({ targetGroupId: null, targetUserId: null, version: sql`${tickets.version} + 1`, updatedAt: new Date() })
        .where(inArray(tickets.id, ids));
      await tx.insert(ticketEvents).values(
        ids.map((ticketId) => ({
          ticketId,
          actorId: actorId ?? null,
          actorKind: actorId ? ("user" as const) : ("system" as const),
          type: "group_deleted",
          from: { targetGroupId: groupId },
          to: { targetGroupId: null },
          reason: `그룹 "${g.name}"이(가) 삭제되어 리드 큐로 옮겼어요.`,
        })),
      );
    }
    await tx.delete(groups).where(eq(groups.id, groupId));
  });
}

/** 이름·담당 범위·레포 태그를 고친다(이 프로젝트의 그룹만). 같은 이름이 이미 있으면 거부한다. */
export async function updateGroup(
  db: Db,
  input: { projectId: string; groupId: string; name: string; scopeDescription: string; repoTags: string[] },
): Promise<Group> {
  const [dup] = await db
    .select({ id: groups.id })
    .from(groups)
    .where(and(eq(groups.projectId, input.projectId), eq(groups.name, input.name)));
  if (dup && dup.id !== input.groupId) throw new InvalidTargetError("같은 이름의 그룹이 이미 있어요");
  const [row] = await db
    .update(groups)
    .set({ name: input.name, scopeDescription: input.scopeDescription, repoTags: input.repoTags })
    .where(and(eq(groups.id, input.groupId), eq(groups.projectId, input.projectId)))
    .returning();
  if (!row) throw new InvalidTargetError("그룹을 찾을 수 없어요");
  return row;
}
