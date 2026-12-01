import { and, eq } from "drizzle-orm";
import { notFound } from "next/navigation";
import type { Db } from "@/lib/db";
import { memberPermissions, memberPermissionEvents } from "@/lib/db/schema";
import { ForbiddenError, getMembership, type MemberRole } from "@/lib/access";
import { ProjectRuleError } from "@/lib/projects/service";

export { PERMISSIONS, PERMISSION_LABEL, isPermission, type Permission } from "@/lib/permission-keys";
import { PERMISSIONS, isPermission, type Permission } from "@/lib/permission-keys";

/** 멤버가 따로 받은 권한. (리드의 암묵적 전권은 `can`이 처리한다.) */
export async function getPermissions(db: Db, projectId: string, userId: string): Promise<Set<Permission>> {
  const rows = await db
    .select({ permission: memberPermissions.permission })
    .from(memberPermissions)
    .where(and(eq(memberPermissions.projectId, projectId), eq(memberPermissions.userId, userId)));
  return new Set(rows.map((r) => r.permission).filter(isPermission));
}

/** 프로젝트 멤버별로 따로 받은 권한(PERMISSIONS 순서). 권한이 없는 멤버는 키가 없다. 관리자 멤버 표가 쓴다. */
export async function getProjectPermissions(db: Db, projectId: string): Promise<Record<string, Permission[]>> {
  const rows = await db
    .select({ userId: memberPermissions.userId, permission: memberPermissions.permission })
    .from(memberPermissions)
    .where(eq(memberPermissions.projectId, projectId));
  const out: Record<string, Permission[]> = {};
  for (const p of PERMISSIONS) {
    for (const r of rows) if (r.permission === p) (out[r.userId] ??= []).push(p);
  }
  return out;
}

export function can(m: { role: MemberRole; permissions: ReadonlySet<Permission> }, p: Permission): boolean {
  return m.role === "lead" || m.permissions.has(p);
}

/** 비멤버는 404, 권한이 없으면 ForbiddenError. 서버에서 매번 DB를 다시 읽는다. */
export async function requirePermission(
  db: Db,
  projectId: string,
  userId: string,
  p: Permission,
): Promise<{ role: MemberRole; permissions: Set<Permission> }> {
  const m = await getMembership(db, projectId, userId);
  if (!m) notFound();
  const permissions = await getPermissions(db, projectId, userId);
  if (!can({ role: m.role, permissions }, p)) throw new ForbiddenError();
  return { role: m.role, permissions };
}

export { canTriage } from "@/lib/triage";

export type SetPermissionInput = {
  projectId: string;
  targetUserId: string;
  permission: Permission;
  on: boolean;
  actorId: string;
};

/** 리드만 권한을 켜고 끈다. 바뀔 때만 기록 행을 남긴다. */
export async function setPermission(db: Db, input: SetPermissionInput): Promise<void> {
  if (!isPermission(input.permission)) throw new ProjectRuleError("권한을 확인해 주세요.");
  const actor = await getMembership(db, input.projectId, input.actorId);
  if (!actor) notFound();
  if (actor.role !== "lead") throw new ForbiddenError();
  const target = await getMembership(db, input.projectId, input.targetUserId);
  if (!target) throw new ProjectRuleError("이 프로젝트의 멤버가 아니에요.");
  if (target.role === "lead") throw new ProjectRuleError("리드는 이미 모든 권한이 있어요.");
  if (input.on && input.permission === "tickets.triage" && target.role === "requester") {
    throw new ProjectRuleError("요청자에게는 티켓 분류 권한을 줄 수 없어요.");
  }

  await db.transaction(async (tx) => {
    const key = and(
      eq(memberPermissions.projectId, input.projectId),
      eq(memberPermissions.userId, input.targetUserId),
      eq(memberPermissions.permission, input.permission),
    );
    let changed: boolean;
    if (input.on) {
      const inserted = await tx
        .insert(memberPermissions)
        .values({
          projectId: input.projectId,
          userId: input.targetUserId,
          permission: input.permission,
          grantedBy: input.actorId,
        })
        .onConflictDoNothing()
        .returning({ p: memberPermissions.permission });
      changed = inserted.length > 0;
    } else {
      const deleted = await tx.delete(memberPermissions).where(key).returning({ p: memberPermissions.permission });
      changed = deleted.length > 0;
    }
    if (!changed) return;
    await tx.insert(memberPermissionEvents).values({
      projectId: input.projectId,
      userId: input.targetUserId,
      permission: input.permission,
      action: input.on ? "grant" : "revoke",
      actorId: input.actorId,
    });
  });
}
