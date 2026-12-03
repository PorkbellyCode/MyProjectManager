# 담당 그룹 + 담당자 · 티켓 목록 재구성 구현 계획

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 티켓 대상을 "담당 그룹 + 담당자" 두 칸으로 바꾸고, 목록을 내 티켓·전체·AI 검토 세 탭과 그룹·담당자·요청자 필터로 다시 짜고, 답변 대기 3일 무응답 티켓을 자동으로 끝낸다.

**Architecture:** `Target`을 `{ groupId, userId }` 객체로 바꾸고 `tickets.target_user_id`를 없앤다(사람 = `assignee_id`). 상태 기계는 "assigned = 담당자는 있지만 아직 수락 전"으로 읽는다. 목록은 서버에서 탭·필터·배지를 SQL로 계산하고, 필터는 nuqs URL 파라미터로 둔다. 자동 종료는 하루 한 번 도는 기존 cron 라우트에서 처리한다.

**Tech Stack:** Next.js 16.4(App Router, cacheComponents), Drizzle + Postgres(Neon), Better Auth, nuqs, TanStack Table, shadcn, Vitest(PGlite), Playwright

**Spec:** `docs/superpowers/specs/2026-12-03-target-group-assignee-design.md`

## Global Constraints
- 화면 문구·주석·커밋 메시지는 한국어. prettier 쓰지 않음. `export const dynamic` 쓰지 않음.
- 목록 열: `번호 · 제목 · 요청자 · 등록일 · 카테고리 · 긴급도 · 상태 · 담당자`. 등록일 형식 `12/02 15:44`(createdAt).
- 탭: `내 티켓`(기본) · `전체` · `AI 검토`. 모든 역할 같은 세 탭.
- 배지 문구: `할 일` · `확인 필요` · `요청`. 정렬: 할 일·확인 필요 → 긴급도 → 최근 변경.
- 새 종료 상태 이름(화면): `응답 없음`. 답변 대기 **3일** 무응답이면 자동 종료, 사전 알림 없음.
- 가져가기 알림 문구: `다른 사람이 티켓을 가져갔어요`.
- 프로젝트 멤버는 남의 티켓도 모두 본다. 예외: `draft`(작성 중)는 작성자만.
- 진행중(`in_progress`·`on_hold`) 티켓은 "가져가기"로 뺏을 수 없다.
- 처리 완료 뒤 담당자는 바뀌지 않는다.

## Review Focus
1. **소속 그룹이 여러 개인 담당자 + 그룹 미선택 제출** → 그룹 빈 값으로 저장, 담당자 칸에 그룹 없이 이름만. (Task 1 `placeByTarget` 테스트)
2. **담당자와 그룹이 서로 맞지 않는 값이 서버로 옴**(조작·오래된 화면) → `InvalidTargetError`. (Task 1 `validateTarget` 테스트)
3. **이미 배정된 티켓을 같은 그룹원이 가져감** → 담당자 이관 + 진행중 + 원래 담당자에게 알림 1건, 요청자에게 기존 `claim` 알림. 진행중이면 거부. (Task 1 서비스 테스트)
4. **남의 AI 검토 티켓 상세를 열었을 때** → 읽기만 되고 인터뷰 답·철회·제출 버튼이 없다. (Task 2 상세 테스트)
5. **자동 종료 직전에 요청자가 답함**(version 경합) → 둘 중 하나만 적용, 자동 종료는 조용히 건너뜀. (Task 6 테스트)

---

## PR 묶음
- **PR A** = Task 1·3·4 (데이터 모델·상태 기계·제출/이관/상세 UI·AI 추천). `Target` 타입이 바뀌어 따로 나눌 수 없다.
- **PR B** = Task 2·5 (보이는 범위·목록 탭·필터·배지·열). 로컬의 미커밋 `feat/ticket-list-columns` 변경은 여기 흡수하고 그 브랜치는 버린다.
- **PR C** = Task 6 (응답 없음 자동 종료)
- Task 7(E2E)은 각 PR이 깨뜨린 spec을 그 PR 안에서 고친다.

---

### Task 1: 데이터 모델 · 상태 기계 · 서비스

**Files:**
- Modify: `lib/db/schema/tickets.ts`, `lib/tickets/targets.ts`, `lib/tickets/state-machine.ts`, `lib/tickets/service.ts`, `lib/tickets/edit.ts`, `lib/tickets/detail.ts`(targetOf, 담당자 판정, GroupOption), `lib/review/pipeline.ts`(submit 대상), `lib/projects/service.ts`(releaseTicketsOf), `lib/groups/service.ts`(deleteGroup), `lib/notifications/emit.ts`, `lib/notifications/labels.ts`, `lib/tickets/list.ts`(컴파일만: targetUserId 제거)
- Create: `drizzle/0014_*.sql`(drizzle-kit generate 후 데이터 이전 SQL을 앞에 손으로 추가)
- Test: `tests/tickets/state-machine.test.ts`, `tests/tickets/targets.test.ts`, `tests/tickets/service.test.ts`, 그 밖에 `targetUserId`를 쓰는 테스트·`e2e/fixtures/seed.ts`

**Interfaces:**
- Produces:
  - `type Target = { groupId: string | null; userId: string | null }` (`lib/tickets/targets.ts`). `NO_TARGET: Target = { groupId: null, userId: null }`.
  - `targetOf(t: Pick<Ticket, "targetGroupId" | "assigneeId">): Target` — `lib/tickets/targets.ts`로 옮기고 detail·edit의 중복 정의 삭제.
  - `validateTarget(db, projectId, target): Promise<Target>` — 사람: 요청자 아닌 멤버. 그룹: 이 프로젝트 그룹. 둘 다 있으면 사람이 그 그룹원이어야 함.
  - `placeByTarget(t: Target): TicketPatch` — userId 있으면 `{ status: "assigned", targetGroupId, assigneeId: userId }`, 없으면 `{ status: "queued", targetGroupId, assigneeId: null }`.
  - `GroupOption = { id; name; scope; memberIds: string[] }` (Task 3 UI가 씀).
  - `notifyUsers(tx, userIds: string[], event: NotifiableEvent, ticket: Ticket, kind: string): Promise<string[]>` (`lib/notifications/emit.ts`, 행위자 제외·중복 제거; `emitNotifications`가 내부에서 씀).
  - 알림 kind `claimed_from` → `NOTIFICATION_LABEL["claimed_from"] = "다른 사람이 티켓을 가져갔어요"`.

- [ ] **Step 1: 상태 기계 테스트를 새 규칙으로 고친다(실패 확인용)**

`tests/tickets/state-machine.test.ts`에 추가·수정(기존 `targetUserId`·`kind:` 사용은 새 모양으로):
```ts
it("담당자만 고르면 배정됨, 담당자 = 그 사람", () => {
  expect(placeByTarget({ groupId: null, userId: "u1" })).toEqual({ status: "assigned", targetGroupId: null, assigneeId: "u1" });
});
it("그룹만 고르면 큐 대기", () => {
  expect(placeByTarget({ groupId: "g1", userId: null })).toEqual({ status: "queued", targetGroupId: "g1", assigneeId: null });
});
it("배정됨 티켓: 담당자 본인 수락 → 진행중", () => { /* assigned, assigneeId=dev1, actor dev1, accept → { status: "in_progress", assigneeId: "dev1" } */ });
it("배정됨 티켓: 같은 그룹원이 가져가면 담당자 이관 + 진행중", () => { /* assigned, targetGroupId=g1, assigneeId=dev1, actor dev2(groupIds [g1]) claim → { status: "in_progress", assigneeId: "dev2" } */ });
it("배정됨 티켓: 다른 그룹 개발자는 가져갈 수 없다", () => { /* forbidden */ });
it("배정됨 티켓: 그룹 없는 배정은 리드만 가져간다", () => { /* dev forbidden, lead ok */ });
it("미배정 큐: 개발자 누구나 가져간다, 요청자는 못 한다", () => {});
it("진행중 티켓은 가져가기 불가", () => { /* in_progress claim → invalid_transition */ });
it("미배정 큐 배정(assignTarget)은 분류 권한자만", () => {});
it("reopenClosed: 이전 담당자와 그룹으로 배정됨", () => { /* closed, targetGroupId g1, assigneeId dev1 → { status: "assigned", targetGroupId: "g1", assigneeId: "dev1", ... } */ });
```

- [ ] **Step 2: `pnpm vitest run tests/tickets/state-machine.test.ts` → 실패 확인**

- [ ] **Step 3: 상태 기계 구현**
  - `TicketShape`·`TicketPatch`에서 `targetUserId` 제거.
  - `isAssignee = staff && userId === t.assigneeId`. `isTargetPerson` 삭제(accept는 `isAssignee` + status assigned).
  - `isUnassignedQueue = status queued && targetGroupId null && assigneeId null` (옛 isLeadQueue).
  - `claim` 규칙 3개: ① queued+그룹 → 그룹원·리드, ② 미배정 queued → staff 누구나, ③ assigned → (그룹 있으면 그룹원, 없으면 아무도) 또는 리드, 단 본인(현 담당자)은 제외(본인은 accept). 모두 `{ status: "in_progress", assigneeId: a.userId }`.
  - `assignTarget`: 미배정 queued, canTriage.
  - `transfer`: from assigned·queued·in_progress, who = 리드 ∨ 담당자 ∨ (queued && 그룹원). apply = `placeByTarget(x.target)`.
  - `reopenClosed`: `placeByTarget({ groupId: t.targetGroupId, userId: prev(t) })` + 종결 칸 비움.

- [ ] **Step 4: 상태 기계 테스트 통과 확인**

- [ ] **Step 5: 스키마·마이그레이션**
  - `tickets.ts`에서 `targetUserId` 삭제 → `pnpm drizzle-kit generate` → 생성된 `0014_*.sql` 맨 앞에 데이터 이전 추가:
```sql
UPDATE tickets t SET assignee_id = t.target_user_id
  WHERE t.target_user_id IS NOT NULL AND t.assignee_id IS NULL;--> statement-breakpoint
UPDATE tickets t SET target_group_id = (
    SELECT gm.group_id FROM group_members gm JOIN groups g ON g.id = gm.group_id
    WHERE gm.user_id = t.assignee_id AND g.project_id = t.project_id)
  WHERE t.target_group_id IS NULL AND t.assignee_id IS NOT NULL
    AND (SELECT count(*) FROM group_members gm JOIN groups g ON g.id = gm.group_id
         WHERE gm.user_id = t.assignee_id AND g.project_id = t.project_id) = 1;--> statement-breakpoint
```
  (테이블·열 이름은 `lib/db/schema`에서 확인해 맞춘다.)
  - 테스트: `tests/db/` 또는 `tests/tickets/migration-0014.test.ts`에서 PGlite에 0013까지 적용 → 옛 행 3종(사람만·사람+그룹1개 소속·사람+그룹2개 소속) 넣고 0014 적용 → assignee·group 기대값 확인. 헬퍼가 마이그레이션 단계 적용을 지원하지 않으면 SQL 두 문장만 직접 실행해 확인한다.

- [ ] **Step 6: 서비스·주변 코드 새 Target으로**
  - `targets.ts`: 새 `Target`·`NO_TARGET`·`targetOf`·`validateTarget`.
  - `service.ts`: `targetColumns` → `{ targetGroupId, assigneeId }`(createDraft는 상태 draft라 assigneeId에 요청자가 고른 사람 저장). `performAction`에서 claim이고 `cur.assigneeId && cur.assigneeId !== actor.userId`면 `notifyUsers(tx, [cur.assigneeId], event, updated, "claimed_from")`. `proposeWontDo`의 담당자 판정은 `assigneeId`만.
  - `emit.ts`: `placementRecipients` = assigneeId → [그 사람], 그룹 → 그룹원, 둘 다 없음 → 리드. `commented`·`summary_edited`는 `assigneeId`.
  - `edit.ts`·`detail.ts`·`pipeline.ts`(submit 대상 = `targetOf(cur)`, 추천 건너뛰기 조건 = `targetGroupId || assigneeId`)·`projects/service.ts`(releaseTicketsOf: assigneeId만 기준, 이벤트 from/to에서 targetUserId 제거)·`groups/service.ts`(deleteGroup: set에서 targetUserId 제거).
  - `detail.ts` `listTargetOptions`의 `groups`에 `memberIds` 채우기(group_members 한 번 조회).
  - 이벤트 to/from: 대상 바뀜은 `{ targetGroupId, assigneeId }`로 기록.
  - 서비스 테스트(`tests/tickets/service.test.ts`) 추가: Review Focus 3 — 배정됨 티켓을 같은 그룹원이 가져가면 원래 담당자에게 `claimed_from` 1건, 요청자에게 `claim` 1건; 진행중이면 `TransitionError`.
  - targets 테스트 추가: Review Focus 2 — 그룹원이 아닌 사람 + 그룹 → `InvalidTargetError`; 사람만·그룹만·둘 다 비움 통과.

- [ ] **Step 7: 검증** — `pnpm tsc --noEmit` 는 UI(Task 3)가 남아 실패해도 됨. `pnpm vitest run tests/tickets tests/review tests/notifications tests/projects tests/groups` 통과.

- [ ] **Step 8: 커밋** `feat(tickets): 대상을 담당 그룹 + 담당자로 합침, 배정된 티켓 가져가기와 알림`

---

### Task 3: 제출·이관·상세 UI (담당 그룹 / 담당자 드롭다운)

**Files:**
- Create: `components/ticket/assignee-picker.tsx`
- Delete: `components/ticket/target-picker.tsx`(쓰는 곳 모두 교체 후)
- Modify: `components/ticket/ticket-form.tsx`, `components/review/ready-card.tsx`, `components/ticket/transfer-dialog.tsx`, `components/ticket/actions-panel.tsx`, `lib/tickets/target-label.ts`, `app/p/[projectId]/tickets/[ticketId]/page.tsx`, `app/p/[projectId]/tickets/actions.ts`·`schemas.ts`(zod 대상 스키마), `components/ticket/timeline.tsx`
- Test: `tests/tickets/assignee-picker.test.ts`(순수 함수만)

**Interfaces:**
- Consumes: Task 1 `Target`, `TargetOptions`(groups에 memberIds)
- Produces:
  - `AssigneePicker({ value: Target, onChange, options: TargetOptions, recommended?, disabled?, invalid? })`
  - 순수 함수(같은 파일 아래 또는 `lib/tickets/target-label.ts`): `groupsOfUser(options, userId): GroupOption[]`, `peopleInGroup(options, groupId | null): PersonOption[]`, `pickUser(options, current: Target, userId: string | null): Target`, `pickGroup(options, current: Target, groupId: string | null): Target`
  - `describeTarget(t: Target, options): { group: string | null; person: string | null }`

- [ ] **Step 1: 순수 함수 테스트**
```ts
it("소속 그룹 1개인 사람을 고르면 그룹 자동 선택", () => expect(pickUser(opts, NO_TARGET, "solo")).toEqual({ groupId: "g1", userId: "solo" }));
it("소속 그룹 여러 개면 그룹 빈 값", () => expect(pickUser(opts, NO_TARGET, "multi")).toEqual({ groupId: null, userId: "multi" }));
it("그룹 없는 사람(리드)이면 그룹 빈 값", () => expect(pickUser(opts, NO_TARGET, "lead")).toEqual({ groupId: null, userId: "lead" }));
it("이미 고른 그룹 안의 사람이면 그룹 유지", () => expect(pickUser(opts, { groupId: "g2", userId: null }, "multi")).toEqual({ groupId: "g2", userId: "multi" }));
it("그룹을 고르면 그 그룹원이 아닌 담당자는 비운다", () => expect(pickGroup(opts, { groupId: null, userId: "solo" }, "g2")).toEqual({ groupId: "g2", userId: null }));
it("그룹을 지우면 담당자는 유지", () => expect(pickGroup(opts, { groupId: "g1", userId: "solo" }, null)).toEqual({ groupId: null, userId: "solo" }));
it("peopleInGroup(null)은 전체, 그룹이면 그룹원만", () => {});
```
(스펙: 담당자가 여러 그룹이면 "그 그룹들 안에서만 고를 수 있다" → 그룹 드롭다운 목록을 `groupsOfUser`로 좁힌다.)

- [ ] **Step 2: 실패 확인 → 구현 → 통과 확인**

- [ ] **Step 3: `AssigneePicker` 컴포넌트** — 라벨 "담당 그룹"·"담당자" 두 드롭다운(기존 `Command` 검색 팝오버 재사용). 담당자를 고른 상태면 그룹 목록은 `groupsOfUser`, 그룹을 고른 상태면 담당자 목록은 `peopleInGroup`. 추천이 있으면 해당 항목에 AI 아이콘 + 아래 이유 한 줄(기존 target-picker 표시 방식 유지).

- [ ] **Step 4: 쓰는 곳 교체** — 제출 폼, 제출 준비 카드, 이관·배정 다이얼로그, 서버 액션 zod 스키마(`{ groupId: uuid|null, userId: string|null }`). 상세 오른쪽 패널은 "담당 그룹"·"담당자" 두 줄. 활동 이력은 새 형식(`targetGroupId`/`assigneeId`)과 옛 형식(`targetUserId`) 둘 다 읽는다.

- [ ] **Step 5: 검증** — `pnpm tsc --noEmit`, `pnpm lint`, `pnpm vitest run tests/tickets`. 브라우저: 제출 폼에서 4가지 고르기 순서(사람→그룹, 그룹→사람, 여러 그룹 사람, 리드) 직접 확인.

- [ ] **Step 6: 커밋** `feat(ticket): 담당 그룹·담당자 드롭다운으로 대상 고르기`

---

### Task 4: AI 담당 추천 출력 바꾸기

**Files:**
- Modify: `lib/agents/recommend.ts`, `lib/agents/defaults.ts`(추천 지시사항 문구가 있으면), `components/ticket/actions-panel.tsx`(추천 표시)
- Test: `tests/review/*recommend*` 또는 `tests/agents/recommend.test.ts`(새로)

**Interfaces:**
- `RecommendResult` zod: `{ groupId: string | null, userId: string | null, reason: string, evidence }`
- `Recommendation = { target: Target; reason; evidence }`, `NO_RECOMMENDATION.target = NO_TARGET`
- 저장된 옛 `ready` 턴(`target: {kind,...} | null`)은 읽을 때 `legacyTarget()`로 변환(`lib/agents/recommend.ts`에 export).

- [ ] **Step 1: 테스트** — `normalizeRecommendation`: ① 그룹만 → 그대로 ② 그룹 + 그룹원 아닌 사람 → 추천 없음 ③ 둘 다 null → 추천 없음 ④ reason 공백 → 추천 없음. `legacyTarget({kind:"user",userId:"u"})` → `{groupId:null,userId:"u"}`, `null` → `NO_TARGET`.
- [ ] **Step 2: 실패 → 구현 → 통과.** 시스템 프롬프트: "기본은 그룹만 추천, 범위가 분명할 때만 사람까지(그 사람이 그 그룹원이어야 함)".
- [ ] **Step 3: 커밋** `feat(agents): 담당 추천을 그룹과 사람 두 칸으로`

---

### Task 2: 보이는 범위 · 목록 쿼리(탭·필터·배지)

**Files:**
- Modify: `lib/tickets/visibility.ts`, `lib/tickets/views.ts`, `lib/tickets/list.ts`, `lib/tickets/detail.ts`(남의 AI 티켓 읽기 전용)
- Test: `tests/tickets/list.test.ts`, `tests/tickets/detail.test.ts`

**Interfaces:**
- `visibleTo(userId)` = `status <> 'draft' OR author = me`. `canSeeTicket` 같은 규칙. `submittedOnly()`는 그대로(중복 원본·전체 탭·중복 검색이 씀).
- `VIEWS = ["mine", "all", "ai"] as const`, 라벨 `내 티켓`·`전체`·`AI 검토`, `viewsFor()`는 역할 무관 세 개, `defaultView() = "mine"`.
- `AI_STATUSES = ["ai_reviewing", "awaiting_requester", "withdrawn_ai_resolved", "expired"]` (Task 6 전까지 `expired` 없이 3개, Task 6에서 추가)
- `listParsers` 추가: `group: parseAsArrayOf(parseAsString)`(값: 그룹 uuid | `"mine"` | `"none"`), `assignee: parseAsString`, `requester: parseAsString`. 상태 칩 목록은 `statusOptions(view)` — ai 탭은 AI_STATUSES, 그 밖은 기존 FILTER_STATUSES.
- `TicketRow`: `{ id, number, title, category, urgency, status, authorName, createdAt, updatedAt, assigneeName: string|null, groupName: string|null, badge: "todo"|"confirm"|"request"|null }`
- `TicketList`: `{ role, view, views, counts, rows, total, directory: { groups: GroupOption[]; people: PersonOption[] } }` (people은 요청자 포함, 요청자 필터용)
- `ListInput`에 `group?: string[]; assignee?: string | null; requester?: string | null`

- [ ] **Step 1: 테스트(list.test.ts)** — 시드: 리드 L, 개발자 D1(g1), D2(g2), 요청자 R.
  - 내 티켓(D1): 담당자 D1인 assigned·in_progress·on_hold → badge `todo`; D1이 보낸 resolved → `confirm`; D1이 보낸 queued → `request`; 담당자·작성자 둘 다 D1이면 `todo`. closed는 상태 필터 없을 때 빠짐. 순서: todo/confirm 먼저.
  - 전체: 제출된 모든 티켓(closed 포함), AI 상태는 없음.
  - AI 검토(R가 아닌 D1이 봐도): R의 ai_reviewing·awaiting_requester·withdrawn_ai_resolved 보임, R의 draft는 안 보임.
  - 필터: `group:["mine"]`(D1 → g1), `group:["none"]`(그룹·담당자 모두 없음), `group:[g2]`, `assignee`, `requester`가 각각 좁힌다.
  - 요청자 R도 세 탭이고 남의 티켓이 전체에 보인다.
- [ ] **Step 2: 실패 확인 → 구현.**
  - badge SQL: `case when assignee_id = me and status in ('assigned','in_progress','on_hold') then 'todo' when author_id = me and status = 'resolved' then 'confirm' when author_id = me then 'request' end`. 정렬 1순위 `case badge when 'todo' then 0 when 'confirm' then 0 else 1 end`.
  - mine: `(assignee_id = me OR author_id = me) AND submittedOnly()` + 상태 필터 없으면 closed 제외.
  - 개수는 필터 무관 탭별 전체 개수(기존 규칙).
- [ ] **Step 3: 상세 테스트** — Review Focus 4: D1이 R의 awaiting_requester 티켓 상세를 열면 404가 아니고, `availableActions`가 비어 있고, 열린 인터뷰 턴이 응답용으로 내려오지 않는다(`detail`이 작성자에게만 openTurn을 주도록).
- [ ] **Step 4: 통과 확인 → 커밋** `feat(tickets): 목록을 내 티켓·전체·AI 검토 탭과 그룹·담당자·요청자 필터로`

---

### Task 5: 목록 화면

**Files:**
- Modify: `components/ticket/ticket-table.tsx`, `app/p/[projectId]/tickets/page.tsx`, 목록 필터 바 컴포넌트(지금 칩을 그리는 곳; `grep -rn listParsers components app`로 찾기)
- Create: `components/ticket/list-filters.tsx`(그룹 다중 선택·담당자·요청자 드롭다운)

**Interfaces:** Consumes Task 2 `TicketList`·`listParsers`·`statusOptions`.

- [ ] **Step 1: 열** — `번호 · 제목 · 요청자 · 등록일 · 카테고리 · 긴급도 · 상태 · 담당자`. 담당자 칸: 사람 있으면 이름 + 흐린 글씨 그룹, 없으면 흐린 글씨 그룹 이름 또는 "미배정". 내 티켓 탭은 제목 앞에 배지(`할 일`·`확인 필요`·`요청`). AI 비고·담당 대상 열 없음.
- [ ] **Step 2: 필터** — 긴급도·상태 칩 유지(상태 칩은 `statusOptions(view)`). 그룹: 다중 선택 팝오버, 맨 위 "내 그룹"(그룹 없는 사람에겐 숨김), 그룹들, "미배정". 담당자·요청자: 검색 드롭다운(단일 선택, 지우기 가능). 모두 nuqs URL.
- [ ] **Step 3: 검증** — `pnpm tsc --noEmit`, `pnpm lint`, `pnpm build`. 브라우저(로컬, 측정 먼저): 세 탭 개수, 배지 정렬, 필터 조합, 1280px 폭에서 열이 잘리지 않는지.
- [ ] **Step 4: 커밋** `feat(ticket): 목록 열·배지·필터 화면`

---

### Task 6: 답변 대기 3일 → 응답 없음 자동 종료

**Files:**
- Modify: `lib/db/schema/tickets.ts`(TicketStatus에 `"expired"`), `lib/tickets/state-machine.ts`(`{ type: "expire" }`), `lib/tickets/visibility.ts`(NOT_SUBMITTED에 추가), `lib/tickets/views.ts`(AI_STATUSES), `lib/tickets/labels.ts`(`expired: "응답 없음"`, 점 색 `#A8A29E`), `app/api/cron/jobs/route.ts`, 활동 이력 문구(`components/ticket/timeline.tsx`)
- Create: `lib/review/expire.ts`
- Test: `tests/review/expire.test.ts`, `tests/tickets/state-machine.test.ts`

**Interfaces:**
- `EXPIRE_AFTER_MS = 3 * 24 * 60 * 60 * 1000`
- `expireStaleReviews(db: Db, now: Date): Promise<number>` — `status = 'awaiting_requester' AND updated_at < now - 3일`인 티켓마다 `performAction(expire, SYSTEM)`(reason `"답변 대기 3일 동안 응답이 없어 자동으로 끝냈어요"`). `ConflictError`·`TransitionError`는 건너뛰고 센 수만 돌려준다.
- 상태 기계: `expire` from `["awaiting_requester"]`, who = system, apply `{ status: "expired" }`. 알림 없음(emit default).

- [ ] **Step 1: 테스트** — ① 3일 넘은 awaiting_requester → expired, 이벤트 1개(type expire, reason 위 문구), 알림 0 ② 2일 23시간 → 그대로 ③ ai_reviewing·draft는 대상 아님 ④ Review Focus 5: 대상 목록을 읽은 뒤 요청자가 먼저 continueReview(version 증가)하면 그 티켓은 건너뛰고 예외 없음 ⑤ 상태 기계: 사람 행위자가 expire → forbidden.
- [ ] **Step 2: 실패 → 구현 → 통과.** cron 라우트: `runPending` 전에 `expireStaleReviews(db, new Date())`, 응답에 `expired` 개수 포함. 상태 칩·라벨·AI 검토 탭에 `expired` 반영.
- [ ] **Step 3: 검증** — `pnpm tsc --noEmit`, `pnpm lint`, `pnpm vitest run tests/review tests/tickets`.
- [ ] **Step 4: 커밋** `feat(review): 답변 대기 3일 무응답이면 응답 없음으로 자동 종료`

---

### Task 7: E2E

각 PR 안에서 처리한다.
- PR A: `e2e/fixtures/seed.ts`(targetUserId → assigneeId/targetGroupId), `e2e/developer.spec.ts`·`requester.spec.ts`·`permissions.spec.ts`·`demo-flow.spec.ts`에서 대상 고르기 단계를 두 드롭다운으로. 새 시나리오 1개: 배정된 티켓을 같은 그룹원이 가져가면 원래 담당자 알림에 "다른 사람이 티켓을 가져갔어요".
- PR B: 탭 이름·기본 탭이 바뀐 spec 수정(내 그룹 큐·리드 큐·확인 대기·내 요청 → 필터·배지). 새 시나리오 1개: 요청자가 내 티켓에서 `확인 필요` 배지를 보고 확인.
- PR C: E2E 추가 없음(단위 테스트로 충분).
- 실행 전 `pg_isready -h /tmp -p 54329`, `pkill -f next-server`. 서버 로직·여러 화면이 바뀌므로 PR A·B는 전체 E2E 1회.
