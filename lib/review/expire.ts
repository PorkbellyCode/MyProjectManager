import { and, eq, lt } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { tickets } from "@/lib/db/schema";
import { ConflictError, performAction } from "@/lib/tickets/service";
import { TransitionError, type ActorCtx } from "@/lib/tickets/state-machine";

/** 답변 대기로 이만큼 반응이 없으면 자동으로 끝낸다(형준 결정 2026-12-03: 3일). */
export const EXPIRE_AFTER_MS = 3 * 24 * 60 * 60 * 1000;
export const EXPIRE_REASON = "답변 대기 3일 동안 응답이 없어 자동으로 끝냈어요";

const SYSTEM: ActorCtx = { userId: null, role: "system", groupIds: [], permissions: new Set() };

/**
 * 답변 대기(awaiting_requester)에서 마지막 변경 뒤 3일이 지난 티켓을 "응답 없음"(expired)으로 끝낸다.
 * 하루 한 번 도는 cron에서 부른다. 사전 알림은 보내지 않는다. 그 사이 요청자가 움직였으면(version 충돌·상태 변경) 건너뛴다.
 * `opts.beforeEach`는 테스트에서 경합을 만들 때만 쓴다. 끝낸 개수를 돌려준다.
 */
export async function expireStaleReviews(db: Db, now: Date, opts: { beforeEach?: () => Promise<unknown> } = {}): Promise<number> {
  const stale = await db
    .select({ id: tickets.id, version: tickets.version })
    .from(tickets)
    .where(and(eq(tickets.status, "awaiting_requester"), lt(tickets.updatedAt, new Date(now.getTime() - EXPIRE_AFTER_MS))));
  let n = 0;
  for (const t of stale) {
    await opts.beforeEach?.();
    try {
      await performAction(db, { ticketId: t.id, expectedVersion: t.version, action: { type: "expire", reason: EXPIRE_REASON }, actor: SYSTEM });
      n++;
    } catch (e) {
      if (e instanceof ConflictError || e instanceof TransitionError) continue;
      throw e;
    }
  }
  return n;
}
