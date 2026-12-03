import { and, eq } from "drizzle-orm";
import type { Db } from "@/lib/db";
import {
  groupMembers,
  member,
  notifications,
  projects,
  ticketSubscriptions,
  type tickets,
} from "@/lib/db/schema";

type Ticket = typeof tickets.$inferSelect;

/** 알림을 만들 때 필요한 이벤트의 최소 모양(ticket_events 행의 일부). */
export type NotifiableEvent = {
  id: string;
  type: string;
  actorId: string | null;
  /** 알림 종류를 이벤트 type 대신 이 값으로 쓴다(예: 수정으로 재배치되면 배치 알림 하나만). */
  kind?: string;
};

const subscribers = async (tx: Db, ticketId: string) =>
  (await tx.select({ id: ticketSubscriptions.userId }).from(ticketSubscriptions).where(eq(ticketSubscriptions.ticketId, ticketId))).map(
    (r) => r.id,
  );

const leads = async (tx: Db, projectId: string) =>
  (
    await tx
      .select({ id: member.userId })
      .from(projects)
      .innerJoin(member, eq(member.organizationId, projects.organizationId))
      .where(and(eq(projects.id, projectId), eq(member.role, "lead")))
  ).map((r) => r.id);

const groupUsers = async (tx: Db, groupId: string) =>
  (await tx.select({ id: groupMembers.userId }).from(groupMembers).where(eq(groupMembers.groupId, groupId))).map((r) => r.id);

/** 새 배치의 받는 사람: 담당자 → 그 사람, 그룹 큐 → 그룹원 전원, 미배정 → lead 전원. */
async function placementRecipients(tx: Db, t: Ticket): Promise<string[]> {
  if (t.assigneeId) return [t.assigneeId];
  if (t.targetGroupId) return groupUsers(tx, t.targetGroupId);
  return leads(tx, t.projectId);
}

async function recipientsFor(tx: Db, event: NotifiableEvent, t: Ticket): Promise<string[]> {
  const nz = (...ids: (string | null)[]) => ids.filter((x): x is string => x !== null);
  switch (event.type) {
    case "stageReady":
    case "stageFailed":
    case "accept":
    case "claim":
    case "hold":
    case "resume":
      return [t.authorId];
    case "submit":
    case "assignTarget":
    case "transfer":
    case "ticket_edited": // 수정 후의 담당(담당자 → 그 사람, 그룹 → 그룹원, 미배정 → 리드들)
      return placementRecipients(tx, t);
    case "urgency_changed":
      // 맡은 사람이 있으면 그 사람, 아직이면 지금 배치(사람·그룹원·리드). 요청자 본인이 바꾼 경우는 행위자라 빠진다.
      return [t.authorId, ...(t.assigneeId ? [t.assigneeId] : await placementRecipients(tx, t))];
    case "resolve":
      return [t.authorId, ...(await subscribers(tx, t.id))];
    case "reopen":
      return nz(t.assigneeId);
    case "close":
      return [t.authorId, ...nz(t.assigneeId), ...(await subscribers(tx, t.id))];
    case "commented":
      return [t.authorId, ...nz(t.assigneeId), ...(await subscribers(tx, t.id))];
    case "summary_edited": // 더는 새로 만들지 않는다(과거 이벤트 호환).
      return nz(t.assigneeId);
    case "wont_do_proposed":
      return leads(tx, t.projectId);
    default:
      // created, group_deleted, requestReview, withdraw, … → 알림 없음
      return [];
  }
}

/** 검토 단계가 끝났다는 알림은 단계별 종류로 세분한다(`stageReady.<단계>`). 단계를 모르면 그대로 `stageReady`. */
const STAGE_KIND: Record<string, string> = {
  dedup: "stageReady.duplicate",
  resolve: "stageReady.resolve",
  interview: "stageReady.interview",
  recommend: "stageReady.recommend",
};

const kindFor = (event: NotifiableEvent, t: Ticket) =>
  event.kind ??
  (event.type === "stageReady" && t.reviewStage ? (STAGE_KIND[t.reviewStage] ?? event.type) : event.type);

/**
 * 이벤트에 대한 알림을 만든다. 행위자 본인은 항상 제외하고 사용자별로 한 번만 보낸다.
 * `tx`는 이벤트를 쓴 같은 트랜잭션이어야 한다. 만든 알림의 받는 사람 id들을 돌려준다.
 */
export async function emitNotifications(tx: Db, event: NotifiableEvent, ticket: Ticket): Promise<string[]> {
  return notifyUsers(tx, await recipientsFor(tx, event, ticket), event, ticket, kindFor(event, ticket));
}

/** 정해진 사람들에게 알림을 만든다. 행위자 본인은 빼고 사용자별로 한 번만. */
export async function notifyUsers(tx: Db, userIds: string[], event: NotifiableEvent, ticket: Ticket, kind: string): Promise<string[]> {
  const ids = [...new Set(userIds)].filter((id) => id !== event.actorId);
  if (ids.length === 0) return [];
  await tx.insert(notifications).values(ids.map((userId) => ({ userId, ticketId: ticket.id, eventId: event.id, kind })));
  return ids;
}
