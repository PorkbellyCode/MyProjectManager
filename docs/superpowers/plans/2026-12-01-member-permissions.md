# 역할·권한 세분화 구현 계획

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development. Steps use checkbox (`- [ ]`) syntax.

**Goal:** 역할(리드·개발자·요청자)은 그대로 두고, 리드가 멤버에게 권한 4개(에이전트 관리, 도메인 지식 편집, 멤버·그룹 관리, 티켓 분류)를 따로 켜 줄 수 있게 한다.

**Architecture:** 새 테이블 `member_permissions`와 권한 검사 함수 하나(`can`). 관리자 화면·액션의 "리드만" 검사를 권한별 검사로 바꾸고, 리드 전용(키·설정·역할·권한 부여)은 기존 리드 검사 유지. 티켓 상태 기계의 `ActorCtx`에 권한 집합을 넣어 "티켓 분류" 권한을 리드 큐 지정·안 하기로 함 종결에 반영.

**Tech Stack:** Next.js 16 App Router, Drizzle(+PGlite 테스트), Better Auth 조직 플러그인(역할은 그대로), Vitest, Playwright.

**Spec:** 프로젝트 문서 `specs/2026-12-01-roles-permissions-proposal.md`(형준 결정 완료)

## Global Constraints
- 권한 키(고정): `agents.manage`(에이전트 관리), `domain.edit`(도메인 지식 편집), `members.manage`(멤버·그룹 관리), `tickets.triage`(티켓 분류). 화면 이름은 괄호 안 그대로.
- 리드는 모든 권한이 있는 것으로 본다(`can`이 항상 true). 리드 수 제한 없음.
- **리드 전용(권한으로 못 줌)**: AI 키·GitHub 토큰, 프로젝트 설정 화면 전체(기본 제공자·강조색·공개/비공개·레포 분석 다시 실행), 역할 변경, 멤버 제외, 권한 켜고 끄기.
- 권한 부여·회수 기록을 남긴다(누가·언제·무엇). 멤버가 제외되면 그 사람의 권한 행 삭제.
- 서버가 항상 다시 확인(화면 숨김만으로 막지 않음). 비멤버는 지금처럼 404/거부.
- `git stash` 금지, Prettier 금지, Next 문서(`node_modules/next/dist/docs/`) 확인, `export const dynamic` 금지.

## Review Focus
1. 권한을 회수한 직후 그 사람의 열린 화면에서 저장 → 서버에서 거부되어야 한다(화면 숨김만으로 막지 않음).
2. 멤버·그룹 관리 권한으로 **역할 변경·멤버 제외·권한 부여**를 할 수 없어야 한다(자기 자신에게 권한 주기 포함).
3. 리드에서 개발자로 역할이 바뀐 사람은 따로 받은 권한만 남아야 한다(리드 시절 전부가 남지 않음).
4. 티켓 분류 권한자가 리드 큐 탭을 볼 수 있지만, 리드 큐 **알림**은 지금처럼 리드에게만.
5. 멤버 제외 시 권한 행이 남아 다시 초대되면 권한이 되살아나는 일이 없어야 한다.

---

### Task 1: 권한 데이터와 검사 함수

**Files:** Create `lib/permissions.ts`, `tests/permissions.test.ts`; Modify `lib/db/schema/social.ts`(또는 권한에 맞는 스키마 파일), `drizzle/0013_*.sql`, 멤버 제외 서비스(grep `removeMember`)

**Interfaces — Produces:**
- `PERMISSIONS = ["agents.manage","domain.edit","members.manage","tickets.triage"] as const`, `type Permission`, `PERMISSION_LABEL: Record<Permission,string>`
- 테이블 `member_permissions(project_id, user_id, permission, granted_by, granted_at)`, `UNIQUE(project_id,user_id,permission)`; 기록 테이블 `member_permission_events(id, project_id, user_id, permission, action 'grant'|'revoke', actor_id, at)`
- `getPermissions(db, projectId, userId): Promise<Set<Permission>>`
- `can(m: { role: MemberRole; permissions: Set<Permission> }, p: Permission): boolean` — 리드면 true
- `requirePermission(db, projectId, userId, p): Promise<{ role; permissions }>` — 비멤버 404, 권한 없으면 ForbiddenError
- `setPermission(db, { projectId, targetUserId, permission, on: boolean, actorId })` — **리드만**, 대상이 리드면 무의미하므로 거부("리드는 이미 모든 권한이 있어요."), 바뀔 때만 기록 행
- 멤버 제외 시 `member_permissions` 행 삭제(같은 트랜잭션)

- [ ] Step 1: 실패하는 테스트 — 리드 can 전부 true, 개발자 기본 false, grant 후 true·revoke 후 false, 비리드가 setPermission → Forbidden, 자기 자신에게 부여 시도 → Forbidden, 리드 대상 거부, 기록 행 생성, 멤버 제외 후 재초대 시 권한 없음(Review Focus 5), 역할 리드→개발자 변경 시 받은 권한만 남음(Focus 3)
- [ ] Step 2: FAIL 확인 → Step 3: 구현(`pnpm db:generate`) → Step 4: `pnpm test` PASS
- [ ] Step 5: 커밋 `feat(permissions): 멤버 권한 데이터와 검사 함수`

### Task 2: 관리자 화면·액션을 권한별로

**Files:** Modify `lib/projects/admin-page.ts`(`requireLeadPage` → `requireAdminPage(params, p: Permission | "lead")`), `app/p/[projectId]/admin/{layout,page,domain,agents,members,settings}/page.tsx`, `components/admin/admin-menu.tsx`, `components/app-shell/nav.tsx`(관리자 메뉴 노출), `app/p/[projectId]/admin/actions.ts`(`run(projectId, need, fn)`), `components/ticket/timeline.tsx`(에이전트 링크: 리드 또는 agents.manage), 상세 페이지 viewer 정보

**Interfaces — Consumes:** Task 1 `can`, `requirePermission`, `getPermissions`
- 액션별 필요 권한(고정):
  - domain.edit: 도메인 지식 저장
  - agents.manage: 에이전트 지시사항·모델 저장
  - members.manage: 초대·초대 취소, 그룹 만들기·고치기·삭제·그룹원 지정
  - lead: 역할 변경, 멤버 제외, 권한 켜고 끄기(Task 4), 프로젝트 설정 전부, AI 키, GitHub, 레포 다시 분석
- 관리자 화면 진입: 리드 또는 권한 하나 이상. 메뉴는 가진 권한 항목만(설정은 리드만). 권한 없는 페이지 직접 접근 → 404(지금 비리드와 같은 처리).
- 상단 바 "관리자" 메뉴: 리드 또는 권한 하나 이상.

- [ ] Step 1: 실패하는 테스트 — 각 액션의 허용/거부 표(권한 있는 개발자 OK, 없는 개발자 거부, 멤버·그룹 관리 권한으로 역할 변경·제외 거부: Focus 2), 권한 회수 후 같은 액션 거부(Focus 1)
- [ ] Step 2→4: FAIL → 구현 → PASS, `SKIP_ENV_VALIDATION=1 pnpm build`
- [ ] Step 5: 커밋 `feat(permissions): 관리자 화면·액션을 권한별로`

### Task 3: 티켓 분류 권한

**Files:** Modify `lib/tickets/state-machine.ts`(`ActorCtx`에 `permissions: ReadonlySet<Permission>`; 기존 호출부는 빈 집합 기본), 행위자 컨텍스트를 만드는 곳(grep `groupIds:`), `lib/tickets/service.ts`(setUrgency), `lib/tickets/views.ts`·`list.ts`(리드 큐 탭)
- `tickets.triage`가 있으면: 리드 큐 티켓 대상 지정(`assignTarget`), "안 하기로 함" 종결(`close wont_do`), 다른 사람 티켓 긴급도 변경, 리드 큐 탭 보기. 그 외(기타 종결 `other`, AI 다시 검토, 리드 큐 알림)는 리드 그대로(Focus 4).

- [ ] Step 1: 실패하는 테스트 — 위 4개 허용, 기타 종결·다시 검토 거부, 리드 큐 알림 받는 사람에 포함 안 됨
- [ ] Step 2→4 → Step 5: 커밋 `feat(permissions): 티켓 분류 권한`

### Task 4: 멤버 관리 표 (형준 제안: 대형 프로젝트용 그리드)

**Files:** Create `components/admin/member-table.tsx`, `components/admin/group-picker.tsx`; Modify `app/p/[projectId]/admin/members/page.tsx`, 그룹 카드 컴포넌트(그룹원 체크칩 제거), `app/p/[projectId]/admin/actions.ts`(`setPermissionAction` 리드만, 멤버의 그룹 소속 바꾸기 액션 — 기존 그룹원 지정 서비스 재사용, members.manage), `e2e/admin.spec.ts` 또는 새 `e2e/permissions.spec.ts`

**화면(고정):**
- 멤버 섹션을 TanStack Table(티켓 목록과 같은 라이브러리·스타일)로: 열 = 이름 · 이메일 · 역할(리드만 드롭다운) · 그룹(칩 + [+] → 검색되는 그룹 선택 목록, members.manage) · 에이전트 관리 · 도메인 지식 · 멤버·그룹 · 티켓 분류(체크, 리드만 토글, 그 외 읽기 전용) · 제외(리드만).
- 리드 줄은 권한 4칸을 합쳐 "모든 권한".
- 표 위: 검색(이름·이메일), 역할 필터, 그룹 필터. 이름·역할 정렬. 멤버 수 표시.
- 바꾸면 바로 저장 + 짧은 확인, 실패하면 되돌리고 문구.
- 그룹 카드: 이름·담당 범위·레포 태그·"그룹원 N명"만. 체크칩 목록 제거, 대신 "그룹원 편집" → 검색되는 멤버 다중 선택 목록(개발자·리드만 후보, 지금 규칙 그대로).
- 좁은 화면: 표 가로 스크롤(이름 열 고정).

- [ ] Step 1: e2e 먼저 — 리드가 개발자에게 "도메인 지식 편집" 켬 → 개발자 로그인 시 상단 "관리자" 보이고 메뉴엔 도메인 지식만 → 저장 성공 → 리드가 끔 → 개발자 화면 저장 거부 → 설정 화면 직접 접근 404. 표에서 그룹 칩 추가 → 그룹 카드 "그룹원 N명" 증가. 검색·필터 동작.
- [ ] Step 2→4 → Step 5: 커밋 `feat(admin): 멤버 관리 표(역할·그룹·권한 한 줄에서)`

### Task 5: 왼쪽 패널 하위 메뉴 (형준 제안)

**Files:** Modify `components/admin/admin-menu.tsx`, `app/p/[projectId]/admin/members/page.tsx`
- 넓은 화면(lg+)의 왼쪽 관리자 메뉴에서 "멤버와 그룹"에 있을 때만 하위 항목 "멤버 · 초대 · 그룹"을 들여쓰기로 펼침. 누르면 해당 섹션으로 스크롤(`#members`·`#invites`·`#groups`), 스크롤 위치에 따라 현재 섹션 강조(IntersectionObserver, `aria-current="location"`).
- 화면 머리의 이동 링크 줄은 lg+에서 숨기고 좁은 화면(왼쪽 메뉴가 가로 메뉴가 되는 곳)에서만 유지.
- [ ] e2e: lg에서 하위 항목 보임·클릭 시 스크롤·강조, 다른 관리자 화면에선 하위 항목 없음. 관련 스펙 + 마지막에 **전체 E2E**(재시작 대비 묶음 실행).
- [ ] 커밋 `feat(admin): 관리자 왼쪽 메뉴에 멤버와 그룹 하위 항목`
