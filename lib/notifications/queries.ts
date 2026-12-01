import { and, count, desc, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { member, notifications, projects, ticketEvents, tickets, user } from "@/lib/db/schema";

/** 지금도 그 프로젝트의 멤버인 경우만. 프로젝트에서 제외되면 그 프로젝트의 알림은 보이지도 세지도 않는다. */
const stillMember = (userId: string) =>
  and(eq(member.organizationId, projects.organizationId), eq(member.userId, userId));

/** 읽지 않은 알림 수. 상단 바 배지가 30초마다 가져간다. */
export async function countUnread(db: Db, userId: string): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(notifications)
    .innerJoin(tickets, eq(tickets.id, notifications.ticketId))
    .innerJoin(projects, eq(projects.id, tickets.projectId))
    .innerJoin(member, stillMember(userId))
    .where(and(eq(notifications.userId, userId), isNull(notifications.readAt)));
  return row?.n ?? 0;
}

export type NotificationView = {
  id: string;
  kind: string;
  createdAt: Date;
  readAt: Date | null;
  reason: string | null;
  actorName: string | null;
  ticket: { id: string; number: number; title: string; projectId: string; projectName: string };
};

export const NOTIFICATION_LIMIT = 50;

/** 내 알림 최근 50건(새것부터). 다른 사람의 알림은 볼 수 없고(userId로 거름), 지금 멤버가 아닌 프로젝트의 알림도 뺀다. */
export async function listNotifications(db: Db, userId: string, limit = NOTIFICATION_LIMIT): Promise<NotificationView[]> {
  const rows = await db
    .select({
      id: notifications.id,
      kind: notifications.kind,
      createdAt: notifications.createdAt,
      readAt: notifications.readAt,
      reason: ticketEvents.reason,
      actorName: user.name,
      ticketId: tickets.id,
      number: tickets.number,
      title: tickets.title,
      projectId: projects.id,
      projectName: projects.name,
    })
    .from(notifications)
    .innerJoin(tickets, eq(tickets.id, notifications.ticketId))
    .innerJoin(projects, eq(projects.id, tickets.projectId))
    .innerJoin(member, stillMember(userId))
    .innerJoin(ticketEvents, eq(ticketEvents.id, notifications.eventId))
    .leftJoin(user, eq(user.id, ticketEvents.actorId))
    .where(eq(notifications.userId, userId))
    .orderBy(desc(notifications.createdAt))
    .limit(limit);
  return rows.map((r) => ({
    id: r.id,
    kind: r.kind,
    createdAt: r.createdAt,
    readAt: r.readAt,
    reason: r.reason,
    actorName: r.actorName,
    ticket: { id: r.ticketId, number: r.number, title: r.title, projectId: r.projectId, projectName: r.projectName },
  }));
}

/** 내 알림을 읽음으로 표시한다. ids가 없으면 전부. 다른 사람의 알림 id는 무시된다. 바뀐 개수를 돌려준다. */
export async function markNotificationsRead(db: Db, userId: string, ids?: readonly string[]): Promise<number> {
  if (ids && ids.length === 0) return 0;
  const rows = await db
    .update(notifications)
    .set({ readAt: new Date() })
    .where(and(eq(notifications.userId, userId), isNull(notifications.readAt), ids ? inArray(notifications.id, [...ids]) : undefined))
    .returning({ id: notifications.id });
  return rows.length;
}

/**
 * 내 알림을 지운다(되돌릴 수 없음). ids를 주면 그 알림들, `readOnly`면 읽은 알림 전부.
 * 다른 사람의 알림 id는 무시된다(userId로 한정). 지운 개수를 돌려준다.
 */
export async function deleteNotifications(db: Db, userId: string, opts: { ids?: readonly string[]; readOnly?: boolean }): Promise<number> {
  if (opts.ids && opts.ids.length === 0) return 0;
  if (!opts.ids && !opts.readOnly) return 0; // 실수로 전부 지우지 않도록 범위를 꼭 받는다
  const rows = await db
    .delete(notifications)
    .where(
      and(
        eq(notifications.userId, userId),
        opts.ids ? inArray(notifications.id, [...opts.ids]) : undefined,
        opts.readOnly ? isNotNull(notifications.readAt) : undefined,
      ),
    )
    .returning({ id: notifications.id });
  return rows.length;
}
