import type { MemberRole } from "@/lib/auth-roles";
import type { Permission } from "@/lib/permissions";

// DB를 끌어오지 않는 순수 모듈(클라이언트 컴포넌트가 import하는 views.ts에서도 쓴다).
/**
 * 티켓 분류 권한 판정의 단일 출처: 리드이거나, 요청자가 아닌 멤버가 tickets.triage를 받은 경우.
 * (시스템·AI 행위자는 권한 집합이 비어 있어 false.)
 */
export function canTriage(a: { role: MemberRole | "system"; permissions: ReadonlySet<Permission> }): boolean {
  if (a.role === "lead") return true;
  return a.role === "developer" && a.permissions.has("tickets.triage");
}
