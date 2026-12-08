# 티켓 목록 열 정렬·너비 조절 · 담당자 미배정 필터 구현 계획

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 담당자 필터에 "미배정"(담당자 없음, 그룹 큐 포함)을 넣고, 담당 칸 표시를 맞추고, 번호·등록일을 가운데 정렬하고, 열 너비를 끌어서 바꾸고 저장한다.

**Architecture:** 서버 `listTickets`가 `assignee === "none"`을 `assignee_id is null`로 거른다. 열 너비는 TanStack Table의 sizing·resizing 기능을 쓰고, 상태는 localStorage를 감싼 작은 외부 저장소(`useSyncExternalStore`)가 가진다. 저장값 해석·보정은 순수 함수로 분리해 Vitest로 검증한다.

**Tech Stack:** Next.js 16.4, React 19.3, TanStack Table 9.3, nuqs, Tailwind 4, Vitest(PGlite)

**Spec:** `docs/superpowers/specs/2026-12-08-ticket-list-columns-design.md`

## Global Constraints
- 화면 문구·주석·커밋 메시지는 한국어. prettier 쓰지 않음. `export const dynamic` 쓰지 않음.
- 담당자 필터 특수 값 `none`. 항목 문구 `미배정`, 설명 `담당자가 없는 티켓, 그룹 큐 포함`. 요청자 필터에는 없다.
- 그룹 필터 `미배정`(그룹·담당자 모두 없음)의 동작·문구는 바꾸지 않는다.
- 기본 폭(px): number 72 · author 100 · created 120 · category 96 · urgency 96 · status 120 · assignee 150. 제목은 조절 없음, 최소 200.
- 저장 키 `mpm:ticket-columns:v1`, 모든 프로젝트 공통. 초기화 버튼 문구 `열 너비 초기화`.
- md 미만 카드 화면은 바꾸지 않는다.

## Review Focus
1. **localStorage 값이 깨졌거나 예전 형식** → 무시하고 기본 폭. (Task 3 `parseColumnWidths` 테스트)
2. **저장된 폭이 최소보다 작거나 최대(480)보다 큼, 모르는 열 id** → 범위로 보정, 모르는 키는 버림. (Task 3 테스트)
3. **localStorage 접근이 예외를 던짐**(사파리 사생활 보호 등) → 화면은 기본 폭으로 계속 동작. (Task 3: 읽기·쓰기 try/catch, 코드 리뷰로 확인)
4. **담당자 미배정 + 그룹 미배정을 같이 검** → 리드 큐 티켓만. (Task 1 테스트)
5. **담당자 미배정 + 내 그룹** → 내 그룹 큐에 있고 사람이 없는 티켓만. (Task 1 테스트)

---

### Task 1: 서버 — 담당자 미배정 필터

**Files:**
- Modify: `lib/tickets/views.ts`(상수), `lib/tickets/list.ts`(`ListInput.assignee` 주석, `filters`)
- Test: `tests/tickets/list.test.ts`

**Interfaces:**
- Produces: `export const ASSIGNEE_NONE = "none"` (`lib/tickets/views.ts`). `ListInput.assignee`: 사람 id 또는 `ASSIGNEE_NONE`.

- [x] **Step 1: 실패하는 테스트** — `필터: 담당자 없음(none)은 그룹 큐에 있는 티켓까지 담당자가 없는 티켓 모두`
  - `{ assignee: "none" }`(리드, all) → `["미배정", "백엔드 큐", "프론트 큐"]`
  - `{ assignee: "none", group: ["mine"] }`(fe) → `["프론트 큐"]`
  - `{ assignee: "none", group: ["none"] }`(리드) → `["미배정"]`
- [x] **Step 2:** `pnpm vitest run tests/tickets/list.test.ts` → 새 테스트 FAIL 확인
- [ ] **Step 3: 구현** — `assignee === ASSIGNEE_NONE ? isNull(tickets.assigneeId) : assignee ? eq(...) : undefined`
- [ ] **Step 4:** 같은 명령 → 15개 모두 PASS
- [ ] **Step 5: 커밋** `feat(tickets): 담당자 필터에 미배정(담당자 없음)`

### Task 2: 화면 — 담당자 필터 항목과 담당 칸

**Files:**
- Modify: `components/ticket/list-filters.tsx`(`PersonFilter`에 `noneOption?: boolean`), `components/ticket/ticket-table.tsx`(담당자 필터에 `noneOption`, `AssigneeText`, 모바일 요약 줄)

**Interfaces:** Consumes Task 1 `ASSIGNEE_NONE`.

- [ ] **Step 1: `PersonFilter`** — `noneOption`이면 사람 목록 위 별도 `CommandGroup`에 `미배정`(설명 위 문구) 항목. `CommandItem`에 `forceMount`를 줘 검색어와 무관하게 보이게 하고, 다시 고르면 풀린다. 트리거 이름: `value === ASSIGNEE_NONE`이면 `미배정`. 검색 결과가 없을 때 `CommandEmpty`는 그대로.
- [ ] **Step 2: 담당 칸** — 사람 없고 그룹 있으면 흐린 `미배정` + 둘째 줄 `○○ 그룹`. 둘 다 없으면 지금처럼 `미배정` 한 줄. 모바일 요약: 그룹만 있으면 `○○ 그룹 · 미배정`.
- [ ] **Step 3: 검증** — `pnpm typecheck`, `pnpm lint` 통과. e2e `developer.spec.ts:229`의 `row.getByText("미배정")`이 여전히 맞는지 읽어서 확인(리드 큐 티켓이라 한 줄 그대로).
- [ ] **Step 4: 커밋** `feat(tickets): 담당자 필터 미배정 항목, 그룹 큐 티켓 담당 칸 표시`

### Task 3: 열 정렬과 너비 조절

**Files:**
- Create: `lib/tickets/column-widths.ts`
- Test: `tests/tickets/column-widths.test.ts`
- Modify: `components/ticket/ticket-table.tsx`

**Interfaces:**
- Produces (`lib/tickets/column-widths.ts`, DOM 직접 참조 없음 — `localStorage`는 함수 안에서 `typeof window` 확인 후):
  - `export const RESIZABLE_COLUMNS: Record<string, { size: number; min: number }>` — number `{72,56}`, author `{100,72}`, created `{120,112}`, category `{96,72}`, urgency `{96,88}`, status `{120,96}`, assignee `{150,96}`
  - `export const MAX_COLUMN_WIDTH = 480`, `export const TITLE_MIN_WIDTH = 200`
  - `export function parseColumnWidths(raw: string | null): Record<string, number>`
  - `export const columnWidthsStore: { subscribe(cb: () => void): () => void; get(): Record<string, number>; getServer(): Record<string, number>; set(next: Record<string, number>): void; reset(): void }` — `get`은 같은 원문이면 같은 객체(캐시), `set`은 보정 후 저장·알림.

- [ ] **Step 1: 실패하는 테스트** `tests/tickets/column-widths.test.ts`
  - `parseColumnWidths(null)` → `{}`; `"not json"` → `{}`; `"[1,2]"` → `{}`
  - `'{"author":40,"status":999,"created":130,"title":500,"x":100,"urgency":"wide"}'` → `{ author: 72, status: 480, created: 130 }`
- [ ] **Step 2:** `pnpm vitest run tests/tickets/column-widths.test.ts` → FAIL(모듈 없음)
- [ ] **Step 3: 구현** `column-widths.ts`(숫자가 아니거나 모르는 키는 버림, `[min, MAX]`로 반올림 보정). 저장소 읽기·쓰기는 try/catch.
- [ ] **Step 4:** 같은 명령 → PASS
- [ ] **Step 5: 표에 연결** (`ticket-table.tsx`)
  - `tableFeatures({ columnSizingFeature, columnResizingFeature })`; 열 정의에 `size`·`minSize`·`maxSize`, 제목은 `enableResizing: false`.
  - `useSyncExternalStore(columnWidthsStore.subscribe, get, getServer)`를 `state.columnSizing`으로, `onColumnSizingChange`는 `functionalUpdate`로 계산해 `columnWidthsStore.set`. `columnResizeMode: "onChange"`.
  - `COL_CLASS`의 고정 `w-[..]`는 지우고, 머리글에 `style={{ "--col-w": `${size}px` }}` + `md:w-(--col-w)`(제목 제외). 표: `md:table-fixed`, 최소 폭 = 조절 열 폭 합 + `TITLE_MIN_WIDTH`(md 이상만).
  - 번호·등록일: 머리글과 셀 `md:text-center`.
  - 손잡이: 조절 가능한 머리글 오른쪽에 `role="separator"`, `aria-orientation="vertical"`, `aria-label="{열 이름} 열 너비"`, `aria-valuenow/min/max`, `tabIndex={0}`. 마우스·터치는 `header.getResizeHandler()`, 더블클릭은 `column.resetSize()`, 좌우 화살표 ±16. 평소엔 보이지 않고 hover·focus·끄는 중에 선 표시.
  - 저장값이 있을 때만 정렬 안내 줄 옆에 `열 너비 초기화` 버튼 → `columnWidthsStore.reset()`.
- [ ] **Step 6: 검증** — `pnpm typecheck`, `pnpm lint`, `pnpm test`(전체), `pnpm build:check`.
- [ ] **Step 7: 커밋** `feat(tickets): 목록 번호·등록일 가운데 정렬, 열 너비 끌어서 조절·저장`

### Task 4: 마무리
- [ ] 브랜치 푸시, PR 생성(본문: 바뀐 것, 확인 방법, 브라우저 확인은 형준이 운영/프리뷰에서).
