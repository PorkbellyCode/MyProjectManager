import { and, eq } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { groupMembers, groups } from "@/lib/db/schema";
import { getMembership } from "@/lib/access";

/** 담당 대상: 담당 그룹과 담당자(둘 다 선택). 둘 다 비면 미배정(리드·분류 권한자가 배정). */
export type Target = { groupId: string | null; userId: string | null };

export const NO_TARGET: Target = { groupId: null, userId: null };

/** 티켓 행 → 대상. */
export const targetOf = (t: { targetGroupId: string | null; assigneeId: string | null }): Target => ({
  groupId: t.targetGroupId,
  userId: t.assigneeId,
});

export class InvalidTargetError extends Error {
  constructor(message = "대상이 이 프로젝트에 없어요") {
    super(message);
    this.name = "InvalidTargetError";
  }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * 대상이 이 프로젝트의 것인지 확인한다.
 * - 담당자: 프로젝트 멤버여야 하고 요청자 역할이면 안 된다.
 * - 담당 그룹: 이 프로젝트의 그룹이어야 한다.
 * - 둘 다 있으면 담당자가 그 그룹원이어야 한다(화면이 그룹원만 보여 준다).
 */
export async function validateTarget(db: Db, projectId: string, target: Target): Promise<Target> {
  if (target.userId) {
    const m = await getMembership(db, projectId, target.userId);
    if (!m || m.role === "requester") throw new InvalidTargetError();
  }
  if (target.groupId) {
    if (!UUID_RE.test(target.groupId)) throw new InvalidTargetError();
    const [g] = await db
      .select({ id: groups.id })
      .from(groups)
      .where(and(eq(groups.id, target.groupId), eq(groups.projectId, projectId)))
      .limit(1);
    if (!g) throw new InvalidTargetError();
    if (target.userId) {
      const [gm] = await db
        .select({ id: groupMembers.userId })
        .from(groupMembers)
        .where(and(eq(groupMembers.groupId, target.groupId), eq(groupMembers.userId, target.userId)))
        .limit(1);
      if (!gm) throw new InvalidTargetError("담당자가 고른 그룹에 없어요");
    }
  }
  return { groupId: target.groupId ?? null, userId: target.userId ?? null };
}

/**
 * 제출 전에 저장해 둔 대상이 그사이 어긋났으면(담당자가 그 그룹에서 빠짐) 그룹만 비우고 담당자는 둔다.
 * 요청자가 고칠 방법이 없는 "그대로 제출" 경로가 막히지 않게 하려는 것. 다른 검증은 validateTarget이 그대로 한다.
 */
export async function reconcileTarget(db: Db, target: Target): Promise<Target> {
  if (!target.groupId || !target.userId || !UUID_RE.test(target.groupId)) return target;
  const [gm] = await db
    .select({ id: groupMembers.userId })
    .from(groupMembers)
    .where(and(eq(groupMembers.groupId, target.groupId), eq(groupMembers.userId, target.userId)))
    .limit(1);
  return gm ? target : { groupId: null, userId: target.userId };
}
