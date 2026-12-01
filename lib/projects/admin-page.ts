import { forbidden, notFound, redirect } from "next/navigation";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { isUuid } from "@/lib/tickets/detail";
import type { Permission } from "@/lib/permissions";
import { getAdminAccess, satisfies, type AdminAccess } from "@/lib/projects/admin-access";

/**
 * 관리자 섹션 화면의 공통 입구. 비로그인은 /login, 비멤버는 404, 필요한 권한(또는 리드)이 없으면 403("권한이 없어요").
 * need가 "any"면 들어갈 수 있는 섹션이 하나라도 있으면 통과한다(관리자 첫 화면용).
 * 섹션마다 따로 부른다(레이아웃만 믿지 않는다: 레이아웃은 형제 화면으로 옮겨 갈 때 다시 돌지 않는다).
 */
export async function requireAdminPage(
  params: Promise<{ projectId: string }>,
  need: Permission | "lead" | "any",
): Promise<{ projectId: string; userId: string; access: AdminAccess }> {
  const { projectId } = await params;
  const user = await getSessionUser();
  if (!user) redirect("/login");
  const access = isUuid(projectId) ? await getAdminAccess(db, projectId, user.id) : null;
  if (!access) notFound();
  const ok = need === "any" ? access.sections.length > 0 : satisfies(access, need);
  if (!ok) forbidden();
  return { projectId, userId: user.id, access };
}
