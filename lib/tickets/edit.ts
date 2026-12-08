import { and, eq, sql } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { ForbiddenError, getMembership } from "@/lib/access";
import { ticketEvents, tickets } from "@/lib/db/schema";
import type { Category, Urgency } from "@/lib/db/schema";
import { emitNotifications } from "@/lib/notifications/emit";
import { ConflictError, TicketNotFoundError, type Ticket } from "./service";
import { enqueueIndex } from "@/lib/search/index-ticket";
import { kickJobs } from "@/lib/jobs/queue";
import { placeByTarget } from "./state-machine";
import { targetOf, validateTarget, type Target } from "./targets";

/** 제출 뒤 아무도 맡기 전(큐 대기·배정됨)까지만 고칠 수 있다. 진행 중부터는 댓글로. */
export const EDITABLE_STATUSES = ["queued", "assigned"] as const;

export const isEditableStatus = (status: string) => (EDITABLE_STATUSES as readonly string[]).includes(status);

export class TicketEditInputError extends Error {
  constructor(message = "제목을 적어 주세요.") {
    super(message);
    this.name = "TicketEditInputError";
  }
}

export type TicketEditPatch = {
  title?: string;
  body?: string;
  category?: Category;
  /** 담당 대상. `undefined`는 그대로, `null`은 리드 큐. 작성자만 바꿀 수 있다. */
  target?: Target;
  urgency?: Urgency;
};

const sameTarget = (a: Target, b: Target) => a.groupId === b.groupId && a.userId === b.userId;

/**
 * 제출된 티켓의 내용을 고친다(트랜잭션).
 * - 누가: 작성자(제목·본문·카테고리·대상·긴급도), 리드(대상을 뺀 나머지). 상태가 큐 대기·배정됨일 때만.
 * - 바뀐 필드만 쓰고, 아무것도 안 바뀌면 아무것도 쓰지 않는다(버전·이벤트 없음).
 * - `edited_at`은 내용(제목·본문·카테고리·대상)이 바뀔 때만 갱신한다. 긴급도만 바뀌면 `urgency_changed` 이벤트만 남는다.
 * - 이벤트 `ticket_edited`의 from/to에는 바뀐 필드만 담고, 본문은 값 대신 `{ body: true }`로 표시만 한다.
 * - 대상이 바뀌면 `placeByTarget`과 같은 규칙으로 다시 놓고, 알림은 새 배치 받는 쪽에 한 번만 간다(행위자 제외).
 */
export async function editTicket(
  db: Db,
  input: { ticketId: string; actorId: string; expectedVersion: number; patch: TicketEditPatch },
): Promise<Ticket> {
  const { patch } = input;
  let indexQueued = false;
  const result = await db.transaction(async (tx) => {
    const [cur] = await tx.select().from(tickets).where(eq(tickets.id, input.ticketId));
    if (!cur) throw new TicketNotFoundError();
    const m = await getMembership(tx, cur.projectId, input.actorId);
    if (!m) throw new ForbiddenError("이 프로젝트의 멤버가 아니에요.");
    const isAuthor = cur.authorId === input.actorId;
    if (!isAuthor && m.role !== "lead") throw new ForbiddenError("요청자나 리드만 고칠 수 있어요.");
    // 리드의 대상 변경은 기존 배정·이관으로 한다. 작성자가 아닌 리드는 대상을 못 바꾼다.
    if (!isAuthor && patch.target !== undefined) throw new ForbiddenError("대상은 배정·이관으로 바꿔 주세요.");
    if (cur.version !== input.expectedVersion) throw new ConflictError("다른 사람이 먼저 바꿨어요. 새로고침해 주세요.");
    if (!isEditableStatus(cur.status)) throw new ForbiddenError("누가 맡은 뒤에는 고칠 수 없어요. 댓글로 알려 주세요.");

    const title = patch.title === undefined ? undefined : patch.title.trim();
    if (title !== undefined && title === "") throw new TicketEditInputError();

    const set: Partial<typeof tickets.$inferInsert> = {};
    const from: Record<string, unknown> = {};
    const to: Record<string, unknown> = {};
    if (title !== undefined && title !== cur.title) {
      set.title = title;
      from.title = cur.title;
      to.title = title;
    }
    if (patch.body !== undefined && patch.body !== cur.body) {
      set.body = patch.body;
      from.body = true;
      to.body = true;
    }
    if (patch.category !== undefined && patch.category !== cur.category) {
      set.category = patch.category;
      from.category = cur.category;
      to.category = patch.category;
    }
    let targetChanged = false;
    if (patch.target !== undefined && !sameTarget(patch.target, targetOf(cur))) {
      const target = await validateTarget(tx, cur.projectId, patch.target);
      Object.assign(set, placeByTarget(target));
      from.targetGroupId = cur.targetGroupId;
      from.assigneeId = cur.assigneeId;
      to.targetGroupId = target.groupId;
      to.assigneeId = target.userId;
      targetChanged = true;
    }
    const contentChanged = Object.keys(to).length > 0;
    const urgencyChanged = patch.urgency !== undefined && patch.urgency !== cur.urgency;
    if (!contentChanged && !urgencyChanged) return cur;

    const now = new Date();
    const [updated] = await tx
      .update(tickets)
      .set({
        ...set,
        ...(urgencyChanged ? { urgency: patch.urgency } : {}),
        ...(contentChanged ? { editedAt: now } : {}),
        version: sql`${tickets.version} + 1`,
        updatedAt: now,
      })
      .where(and(eq(tickets.id, cur.id), eq(tickets.version, cur.version)))
      .returning();
    if (!updated) throw new ConflictError("다른 사람이 먼저 바꿨어요. 새로고침해 주세요.");

    // 제목·본문이 바뀌면 색인을 다시 만든다(이 함수는 제출된 티켓만 고치므로 초안은 해당 없음).
    if (set.title !== undefined || set.body !== undefined) {
      await enqueueIndex(tx, cur.id);
      indexQueued = true;
    }
    if (contentChanged) {
      const [event] = await tx
        .insert(ticketEvents)
        .values({ ticketId: cur.id, actorId: input.actorId, actorKind: "user", type: "ticket_edited", from, to })
        .returning();
      // 재배치되면 새 배치 알림 하나로 갈음한다(수정 알림을 따로 보내지 않는다).
      await emitNotifications(tx, { ...event, kind: targetChanged ? "assignTarget" : undefined }, updated);
    }
    if (urgencyChanged) {
      const [event] = await tx
        .insert(ticketEvents)
        .values({
          ticketId: cur.id,
          actorId: input.actorId,
          actorKind: "user",
          type: "urgency_changed",
          from: { urgency: cur.urgency },
          to: { urgency: patch.urgency },
        })
        .returning();
      // 알림은 수정 한 번에 하나: 내용도 바뀌었으면 위의 수정 알림 하나로 갈음한다(형준 결정: 알림을 늘리지 않는다).
      if (!contentChanged) await emitNotifications(tx, event, updated);
    }
    return updated;
  });
  // 색인 작업을 넣었으면 커밋 뒤 큐를 깨운다(크론은 하루 한 번이라 기다리지 않는다).
  if (indexQueued) kickJobs();
  return result;
}
