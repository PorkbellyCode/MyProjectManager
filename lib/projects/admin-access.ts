import { notFound } from "next/navigation";
import type { Db } from "@/lib/db";
import { ForbiddenError, getMembership, type MemberRole } from "@/lib/access";
import { can, getPermissions, type Permission } from "@/lib/permissions";

/** 필요한 것: 권한 하나, 또는 리드 전용. */
export type AdminNeed = Permission | "lead";

/** 관리자 서버 액션별 필요 권한(고정). 리드 전용은 권한으로 줄 수 없다. */
export const ADMIN_ACTION_NEED = {
  upsertDomainDoc: "domain.edit",
  deleteDomainDoc: "domain.edit",
  saveAgentProfile: "agents.manage",
  inviteMember: "members.manage",
  cancelInvitation: "members.manage",
  createGroup: "members.manage",
  updateGroup: "members.manage",
  deleteGroup: "members.manage",
  setGroupMembers: "members.manage",
  setGroupMembership: "members.manage",
  changeMemberRole: "lead",
  setPermission: "lead",
  removeMember: "lead",
  setDefaultProvider: "lead",
  setAccentDefault: "lead",
  setRepoAccess: "lead",
  saveAiKey: "lead",
  deleteAiKey: "lead",
  reanalyzeRepo: "lead",
  updateOverviewTags: "lead",
} as const satisfies Record<string, AdminNeed>;

export const ADMIN_SECTIONS_ORDER = ["domain", "agents", "members", "settings"] as const;
export type AdminSectionKey = (typeof ADMIN_SECTIONS_ORDER)[number];

/** 섹션별 필요 권한. 설정은 리드만. */
export const ADMIN_SECTION_NEED: Record<AdminSectionKey, AdminNeed> = {
  domain: "domain.edit",
  agents: "agents.manage",
  members: "members.manage",
  settings: "lead",
};

export function satisfies(m: { role: MemberRole; permissions: ReadonlySet<Permission> }, need: AdminNeed): boolean {
  return need === "lead" ? m.role === "lead" : can(m, need);
}

/** 서버가 매번 DB를 다시 읽어 확인한다. 비멤버는 404, 부족하면 ForbiddenError. */
export async function requireAdminAccess(
  db: Db,
  projectId: string,
  userId: string,
  need: AdminNeed,
): Promise<{ role: MemberRole; permissions: Set<Permission> }> {
  const m = await getMembership(db, projectId, userId);
  if (!m) notFound();
  const permissions = await getPermissions(db, projectId, userId);
  if (!satisfies({ role: m.role, permissions }, need)) throw new ForbiddenError();
  return { role: m.role, permissions };
}

/** 멤버·그룹 관리 권한으로 리드를 초대하면 권한을 넘겨주는 셈이라, 리드 역할 초대는 리드만 할 수 있다. */
export function assertCanInviteRole(actorRole: MemberRole, invitedRole: MemberRole): void {
  if (invitedRole === "lead" && actorRole !== "lead") throw new ForbiddenError("리드 초대는 리드만 할 수 있어요.");
}

export type AdminAccess = {
  role: MemberRole;
  isLead: boolean;
  permissions: Set<Permission>;
  /** 들어갈 수 있는 섹션(메뉴 순서). 비어 있으면 관리자 화면에 갈 곳이 없다. */
  sections: AdminSectionKey[];
};

/** 비멤버면 null. */
export async function getAdminAccess(db: Db, projectId: string, userId: string): Promise<AdminAccess | null> {
  const m = await getMembership(db, projectId, userId);
  if (!m) return null;
  const permissions = await getPermissions(db, projectId, userId);
  const sections = ADMIN_SECTIONS_ORDER.filter((s) => satisfies({ role: m.role, permissions }, ADMIN_SECTION_NEED[s]));
  return { role: m.role, isLead: m.role === "lead", permissions, sections };
}
