/** 권한 키와 라벨. DB를 읽지 않아 클라이언트 컴포넌트도 가져다 쓸 수 있다(검사 함수는 lib/permissions). */

export const PERMISSIONS = ["agents.manage", "domain.edit", "members.manage", "tickets.triage"] as const;
export type Permission = (typeof PERMISSIONS)[number];

export const PERMISSION_LABEL: Record<Permission, string> = {
  "agents.manage": "에이전트 관리",
  "domain.edit": "도메인 지식 편집",
  "members.manage": "멤버·그룹 관리",
  "tickets.triage": "티켓 분류",
};

export function isPermission(v: string): v is Permission {
  return (PERMISSIONS as readonly string[]).includes(v);
}
