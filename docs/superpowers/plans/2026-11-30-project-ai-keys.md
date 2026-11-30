# 프로젝트별 AI 키 구현 계획

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** AI 키를 서버 env에서 없애고, 리드가 프로젝트 설정에서 제공자별 키를 암호화 등록하며, 키가 없으면 AI 동작을 실행 전에 막고 안내한다. 같은 화면의 자동완성 결함, 공개/비공개 레포 스위치, 레포 분석 실패 문구도 함께 고친다.

**Architecture:** 새 테이블 `project_ai_keys`(AES-256-GCM + AAD로 행에 묶인 암호문)와 서버 전용 모듈 `lib/ai/keys.ts`. `getModel`은 프로젝트 키로 호출마다 제공자 SDK를 만든다. `getAiReadiness`가 작업별(티켓 검토/레포 분석) 필요한 제공자 키가 있는지 판단해 화면·서버 액션을 모두 막는다.

**Tech Stack:** Next.js 16 App Router(cacheComponents), Drizzle + Neon, Vercel AI SDK v7, Vitest(PGlite), Playwright, Tailwind v4 + shadcn.

**Spec:** `docs/superpowers/specs/2026-11-30-project-ai-keys-design.md`

## Global Constraints
- 평문 키는 DB·로그·Langfuse·에러 문자열·클라이언트로 가는 값 어디에도 남지 않는다. 클라이언트에는 `{ provider, last4, verifiedAt }`만.
- 복호화는 `lib/ai/keys.ts`(`import "server-only"`)에서만. AI 키 AAD = `ai-key:<projectId>:<provider>`.
- 키 관리 액션은 리드만(`requireLead`). 검증 실패한 키는 저장하지 않는다.
- 제공자: `"anthropic" | "openai" | "google"` (기존 `AiProvider` 타입 재사용).
- `lib/env.ts`에서 `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GOOGLE_GENERATIVE_AI_API_KEY` 제거. `MPM_FAKE_AI=1`은 유지.
- 브라우저 `alert()`/`confirm()` 금지. 안내는 앱 안 요소로.
- 비밀 입력 칸: `type="password" autoComplete="new-password" data-1p-ignore data-lpignore="true"`, 저장 후 비움.
- 문구(고정): 레포 안내 "레포 분석에는 AI API 키가 필요해요." / 리드 링크 "프로젝트 설정에서 키 등록하기" / 비리드 "프로젝트 리드에게 요청해 주세요." / 티켓 안내 "AI 검토에는 AI API 키가 필요해요." / 키 없음 실패 "AI API 키가 없어 진행하지 못했어요." / 검증 거절 "키가 올바르지 않거나 권한이 없어요." / 검증 불가 "지금은 확인할 수 없어요. 잠시 뒤 다시 시도해 주세요."
- `git stash` 금지. 매 작업 끝에 `pnpm test` 관련 파일 + `SKIP_ENV_VALIDATION=1 pnpm build` 통과.
- 화면 작업은 배포 후 크롬으로 직접 눌러 확인해야 완료(Task 6).

## Review Focus
1. **키 저장 직후 다른 프로젝트에서 같은 제공자 호출** → 반드시 자기 프로젝트 키만 쓴다(전역 캐시 금지). Task 2에 두 프로젝트 테스트.
2. **실행 도중 키 삭제**(작업 큐에 이미 들어간 검토/분석) → 티켓이 ai_reviewing에 갇히지 않고 실패 카드/실패 스냅샷 + "AI API 키가 없어…" 문구. Task 3 테스트.
3. **앞뒤 공백·줄바꿈이 섞인 키 붙여넣기** → trim 후 검증·저장, last4는 trim된 값 기준. Task 1 테스트.
4. **제공자 에러 메시지에 키 조각 포함** → 저장된 에러·반환 문구에 `sk-`/`sk-ant-`/`AIza` 패턴이 남지 않음. Task 1(마스킹) + Task 3 테스트.
5. **에이전트 모델을 키 없는 제공자로 바꾼 뒤 티켓 작성** → 화면이 AI 불가로 보이고 검토 요청은 서버에서 거부. Task 3 테스트.

---

### Task 1: 암호화 AAD + `project_ai_keys` 테이블 + 키 서비스

**Files:**
- Modify: `lib/crypto.ts` (AAD 선택 인자)
- Modify: `lib/db/schema/ai.ts` (새 테이블), `lib/db/schema/projects.ts` (`repoVisibility`)
- Create: `drizzle/0009_*.sql` (`pnpm db:generate` 후 백필 SQL 수동 추가)
- Create: `lib/ai/keys.ts`, `lib/ai/redact.ts`
- Test: `tests/crypto.test.ts`, `tests/ai/keys.test.ts`, `tests/ai/redact.test.ts`

**Interfaces:**
- Produces:
  - `encrypt(plain: string, opts?: { aad?: string }): string`, `decrypt(enc: string, opts?: { aad?: string }): string` — aad 없으면 기존과 동일.
  - 테이블 `projectAiKeys` (컬럼은 스펙 5.1 그대로, `UNIQUE(project_id, provider)`, `ON DELETE CASCADE`).
  - `projects.repoVisibility: "public" | "private"` 기본 `"public"`; 마이그레이션에서 `UPDATE projects SET repo_visibility='private' WHERE github_token_enc IS NOT NULL`.
  - `lib/ai/redact.ts`: `redactSecrets(text: string): string` — `sk-[A-Za-z0-9_-]{8,}`, `sk-ant-[A-Za-z0-9_-]{8,}`, `AIza[0-9A-Za-z_-]{20,}`, `gh[pousr]_[A-Za-z0-9]{20,}`, `github_pat_[A-Za-z0-9_]{20,}` → `[가림]`.
  - `lib/ai/keys.ts` (server-only):
    - `type AiKeySummary = { provider: AiProvider; last4: string; verifiedAt: Date }`
    - `type VerifyResult = "ok" | "rejected" | "unavailable"`
    - `type KeyVerifier = (provider: AiProvider, key: string) => Promise<VerifyResult>`
    - `verifyProviderKey: KeyVerifier` — 스펙 5.3 엔드포인트, `AbortSignal.timeout(10_000)`, 401/403→rejected, 2xx→ok, 그 외·네트워크 오류→unavailable. `MPM_FAKE_AI=1`이면 `key.startsWith("fake-")`→ok 아니면 rejected (네트워크 없음).
    - `class AiKeyRuleError extends Error` (화면 표시용 고정 문구만)
    - `saveAiKey(db, input: { projectId: string; provider: AiProvider; key: string; actorId: string }, verify?: KeyVerifier): Promise<AiKeySummary>` — trim, 빈 값이면 AiKeyRuleError, verify 결과가 ok 아니면 해당 고정 문구로 AiKeyRuleError, ok면 upsert.
    - `deleteAiKey(db, projectId, provider): Promise<void>`
    - `listAiKeys(db, projectId): Promise<AiKeySummary[]>`
    - `getDecryptedAiKey(db, projectId, provider): Promise<string | null>`

- [ ] **Step 1: 실패하는 테스트 작성**
  - `tests/crypto.test.ts`: `"aad가 같아야 복호화된다"` — `decrypt(encrypt("k",{aad:"a"}),{aad:"a"})==="k"`, `{aad:"b"}`와 aad 없음은 throw; `"aad 없는 기존 값은 그대로 복호화"`.
  - `tests/ai/redact.test.ts`: `redactSecrets("bad key sk-ant-api03-abcdefghij")`에 `sk-ant`가 없음, `AIza`+24자, `ghp_`+24자 모두 가림, 일반 문장은 그대로.
  - `tests/ai/keys.test.ts` (PGlite, 테스트 헬퍼로 프로젝트 2개 생성):
    - `"저장하면 암호문만 남고 last4가 맞다"` — `saveAiKey(..., key:"  sk-test-1234abcd \n" , verify: async()=>"ok")` → `last4==="abcd"`; DB `key_enc`에 `sk-test` 없음; `getDecryptedAiKey`가 `"sk-test-1234abcd"`.
    - `"검증 거절이면 저장하지 않는다"` — verify `"rejected"` → `"키가 올바르지 않거나 권한이 없어요."` throw, 행 0개. `"unavailable"` → 검증 불가 문구.
    - `"같은 제공자 재저장은 교체"` — 두 번 저장 후 행 1개, 새 last4.
    - `"다른 프로젝트 행으로 암호문을 옮기면 복호화 실패"` — A의 `key_enc`를 B 행에 직접 UPDATE → `getDecryptedAiKey(db,B,…)` throw.
    - `"삭제"`, `"listAiKeys는 평문 필드가 없다"` (`Object.keys` ⊆ `provider,last4,verifiedAt`).
    - `"가짜 모드 검증"` — env 목으로 `MPM_FAKE_AI="1"`: `fake-x`→ok, `sk-x`→rejected.
- [ ] **Step 2: 실행해 실패 확인** — `pnpm test tests/crypto.test.ts tests/ai/keys.test.ts tests/ai/redact.test.ts` → FAIL.
- [ ] **Step 3: 구현** — `crypto.ts`는 `cipher.setAAD(Buffer.from(aad))`/`decipher.setAAD(...)`를 aad 있을 때만. 스키마 추가 후 `pnpm db:generate`, 생성된 0009 SQL 끝에 백필 UPDATE 추가. `keys.ts` 맨 위 `import "server-only";`.
- [ ] **Step 4: 통과 확인** — 같은 명령 PASS. `pnpm test` 전체 PASS.
- [ ] **Step 5: 커밋** — `feat(ai-keys): 프로젝트별 AI 키 암호화 저장소`

### Task 2: 프로젝트 키로 모델 만들기 + 준비 상태 판단 + env 제거

**Files:**
- Modify: `lib/ai/registry.ts`, `lib/ai/run-agent.ts`, `lib/env.ts`, `.env.example`, `tests/ai/registry.test.ts`, `tests/env.test.ts`(있으면)
- Create: `lib/ai/readiness.ts`, `tests/ai/readiness.test.ts`
- Modify: `lib/demo/seed.ts` (가짜 모드 키)

**Interfaces:**
- Consumes: `getDecryptedAiKey`, `listAiKeys` (Task 1), `getActiveProfile`, `AGENT_ROLES`.
- Produces:
  - `class MissingAiKeyError extends Error { provider: AiProvider }` — message `"AI API 키가 없어 진행하지 못했어요."` (in `lib/ai/registry.ts`)
  - `getModel(db: Db, projectId: string, modelId: string): Promise<LanguageModel>` — 가짜 모드면 기존 가짜 모델; 모르는 제공자 기존 오류; 키 없으면 `MissingAiKeyError`; 있으면 `createAnthropic({apiKey}).languageModel(name)` 등. 모듈 전역 레지스트리 캐시 삭제.
  - `runRoleAgent`: `opts.model ?? await getModel(db, opts.telemetry.projectId, profile.modelId)` — `RunRoleAgentOptions`에 `db: Db` 필드 추가(기존 호출부 모두 전달). 
  - `lib/ai/readiness.ts`: `type AiTask = "ticketReview" | "repoAnalysis"`; `type Readiness = { ok: boolean; missing: AiProvider[] }`; `getAiReadiness(db, projectId): Promise<Record<AiTask, Readiness>>` — ticketReview = 역할 `resolver, lead, recommender, summarizer`의 활성 프로필 제공자, repoAnalysis = `repo` 프로필 제공자. `requireAiReady(db, projectId, task): Promise<void>` — 안 되면 `MissingAiKeyError(missing[0])`.
  - `seed.ts`: `env.MPM_FAKE_AI === "1"`일 때 시연 프로젝트에 3개 제공자 모두 `fake-seed-0000` 키 저장(verify 생략용 내부 insert 함수 `insertAiKeyUnchecked`를 keys.ts에 테스트·시드 전용으로 추가).

- [ ] **Step 1: 실패하는 테스트** — `registry.test.ts` 재작성:
  - `"프로젝트 키로 모델을 만든다"` (A에 anthropic 키 저장 → `getModel(db,A,"anthropic:claude-sonnet-5-5")` provider에 `anthropic`).
  - `"키 없는 제공자는 MissingAiKeyError"`.
  - `"다른 프로젝트 키를 쓰지 않는다"` — A만 키, B 호출은 MissingAiKeyError (Review Focus 1). 
  - `readiness.test.ts`: 키 없음 → 둘 다 `ok:false, missing:["anthropic"]`; anthropic 키 → 둘 다 ok; `repo` 프로필을 `openai:…`로 저장 → repoAnalysis `missing:["openai"]`, ticketReview ok.
- [ ] **Step 2: 실패 확인** — `pnpm test tests/ai` → FAIL.
- [ ] **Step 3: 구현** — 위 시그니처대로. `getModel` 호출부(`grep -rn "getModel(" lib`) 모두 갱신. env 3개 제거 후 `grep -rn "ANTHROPIC_API_KEY\|OPENAI_API_KEY\|GOOGLE_GENERATIVE_AI_API_KEY" --exclude-dir=node_modules .`가 문서 외 0건.
- [ ] **Step 4: 통과 확인** — `pnpm test` 전체 PASS (`run-agent.test.ts`의 텔레메트리 테스트에 "키 평문이 trace 속성에 없음" 단언 추가 후 PASS).
- [ ] **Step 5: 커밋** — `feat(ai-keys): 프로젝트 키로 모델 생성, 준비 상태 판단, env 키 제거`

### Task 3: 서버 측 차단과 실패 문구

**Files:**
- Modify: `lib/tickets/service.ts:78-90`, `lib/tickets/detail.ts:62`, `lib/review/pipeline.ts:42-46,111`, `lib/projects/service.ts` (`requestReanalysis`), `lib/agents/repo-analyst.ts` (`errorText`), `lib/repo/messages.ts`, 검토 단계 실패 카드 문구 처리부(`MissingAiKeyError` 분기)
- Test: `tests/review/*`, `tests/projects/service.test.ts`, `tests/repo/*`, `tests/agents/*`

**Interfaces:**
- Consumes: `getAiReadiness`, `requireAiReady`, `MissingAiKeyError`, `redactSecrets`.
- Produces:
  - 티켓 생성 시 `aiAvailable = readiness.ticketReview.ok`; `detail.ts`의 `project.aiAvailable`도 같은 값(현재 준비 상태).
  - `requestReview`: `requireAiReady(db, projectId, "ticketReview")` 먼저 → 실패 시 `AiUnavailableError("AI 검토에는 AI API 키가 필요해요.")`. 통과하면 `cur.aiAvailable`이 false여도 진행하고 true로 갱신(키를 나중에 등록한 초안 허용).
  - `requestReanalysis(db, projectId)`: 먼저 `requireAiReady(..., "repoAnalysis")` — 실패 시 `ProjectRuleError("레포 분석에는 AI API 키가 필요해요.")`, 작업 미생성.
  - 레포 분석 스냅샷 `error` 형식: `source:<code>: <msg>` / `ai:<code>: <msg>` — ai code ∈ `missing_key | rejected | timeout | unknown`; 메시지는 `redactSecrets` 거침. `rejected`는 AI SDK `APICallError.statusCode` 401/403.
  - `repoFailureText`: source 코드 기존 3종 + `unknown`→"레포 정보를 가져오지 못했어요"; ai 코드 → "AI API 키가 없어요" / "AI 키가 거절됐어요" / "AI 분석 시간이 초과됐어요" / "AI 분석 중 문제가 생겼어요". 접두 없는 옛 값은 기존 규칙 유지.
  - 검토 단계에서 `MissingAiKeyError` → 기존 실패 카드 경로, 문구 "AI API 키가 없어 진행하지 못했어요."; 저장되는 오류 문자열은 `redactSecrets` 적용.

- [ ] **Step 1: 실패하는 테스트**
  - `"키 없으면 재분석 작업을 만들지 않는다"` — throw 문구 확인 + jobs 0건.
  - `"키 없으면 검토 요청 거부, 키 등록 후 같은 초안은 검토 가능"` (Review Focus 5 포함: repo 외 프로필 제공자를 openai로 바꾸면 거부).
  - `"검토 중 키 삭제 → 실패 카드, ai_reviewing에 남지 않음"` (Review Focus 2) — 작업 실행 전에 `deleteAiKey`, 작업 실행 후 티켓 상태가 실패 카드 상태이고 문구 일치.
  - `"레포 분석 AI 단계 실패는 ai: 접두, 문구 구분"` — 주입 모델이 401 `APICallError` 던짐 → `repoFailureText`가 "AI 키가 거절됐어요"; 에러에 `sk-ant-…` 포함시켜 저장값에 없음 확인(Review Focus 4).
  - `messages.test`: 접두 없는 `"unauthorized: x"` → 기존 "토큰 권한을 확인해 주세요".
- [ ] **Step 2: 실패 확인** — 관련 테스트 FAIL.
- [ ] **Step 3: 구현** — 위 Interfaces대로.
- [ ] **Step 4: 통과 확인** — `pnpm test` PASS.
- [ ] **Step 5: 커밋** — `feat(ai-keys): 키 없을 때 서버에서 차단, 분석 실패 문구 단계별 구분`

### Task 4: 프로젝트 설정 화면 — AI 키 카드, 레포 공개/비공개, 자동완성 차단

**Files:**
- Modify: `app/p/[projectId]/admin/settings/page.tsx` (NOT_DEMO_NOTICE 삭제, 키 요약 전달), `app/p/[projectId]/admin/actions.ts`, `app/p/[projectId]/admin/schemas.ts`, `components/admin/project-settings.tsx`, `components/admin/new-project-form.tsx`, `app/projects/new/actions.ts`, `lib/projects/service.ts` (`setRepoAccess`), `lib/projects/admin.ts` (`repoVisibility` 포함)
- Create: `components/admin/ai-keys-card.tsx`, `lib/repo/verify-token.ts`
- Test: `tests/projects/service.test.ts`, `tests/repo/verify-token.test.ts`, `e2e/admin.spec.ts`

**Interfaces:**
- Consumes: `saveAiKey`, `deleteAiKey`, `listAiKeys`, `AiKeyRuleError`.
- Produces:
  - 서버 액션(리드 전용): `saveAiKeyAction(projectId, { provider, key }) → ActionResult<AiKeySummary>`, `deleteAiKeyAction(projectId, provider) → ActionResult<void>`. 반환에 평문 없음. 기존 액션 결과 타입·오류 처리 패턴 재사용.
  - `lib/repo/verify-token.ts`: `verifyRepoToken(repoUrl: string, token: string): Promise<"ok" | "rejected" | "unavailable">` — `GET https://api.github.com/repos/{owner}/{repo}`, 10초, 가짜 모드는 `fake-` 접두 ok.
  - `setRepoAccess(db, projectId, input: { visibility: "public" } | { visibility: "private"; token: string | null }, verify?)` — public이면 토큰 null로; private+token이면 검증 후 저장(실패 시 "토큰으로 레포를 읽을 수 없어요."); private+null이면 기존 토큰 유지(없으면 "비공개 레포에는 토큰이 필요해요."). 기존 `setGithubToken` 액션은 이걸로 교체.
  - UI: 제공자 3줄(Claude/ChatGPT/Gemini 라벨은 기존 표기). 등록됨: `…abcd 등록됨 · 11월 30일 확인` + [교체][삭제]; 미등록: 비밀 입력 칸 + [저장]. 저장 중 "확인하는 중…". 기본 제공자 줄 위에 "기본" 배지. 삭제는 대화상자 없이 인라인 2단계 확인(버튼이 "정말 삭제" 로 바뀜) — alert 금지.
  - GitHub 카드: `[공개 레포 | 비공개 레포]` 세그먼트. 공개면 토큰 칸 숨김. 새 프로젝트 폼도 같은 세그먼트(기본 공개).
  - 강조색 입력: `name="accent-hex" autoComplete="off"`. 모든 비밀 칸: Global Constraints의 속성.

- [ ] **Step 1: 실패하는 테스트**
  - service: `"public으로 바꾸면 토큰 삭제"`, `"private+잘못된 토큰은 저장 안 함"`, `"private+null은 기존 토큰 유지, 없으면 오류"`.
  - verify-token: fetch 목으로 200/401/404/500·네트워크 오류 매핑(404 → rejected).
  - e2e `admin.spec.ts` (`MPM_FAKE_AI=1`): 새 프로젝트에서 Anthropic에 `fake-e2e-9999` 저장 → "…9999 등록됨" 보임 → 입력 칸 비어 있음 → 삭제 → 입력 칸 다시 보임; `sk-wrong` 저장 → 거절 문구. 비밀 입력 칸의 `autocomplete` 속성이 `new-password`.
- [ ] **Step 2: 실패 확인** — `pnpm test tests/projects tests/repo` FAIL, `pnpm e2e e2e/admin.spec.ts` FAIL.
- [ ] **Step 3: 구현** — 디자인 규칙(`design/design-rules.md`, A 구조형 토큰) 준수, 기존 카드 컴포넌트 패턴 재사용.
- [ ] **Step 4: 통과 확인** — 위 명령 PASS, `SKIP_ENV_VALIDATION=1 pnpm build` PASS.
- [ ] **Step 5: 커밋** — `feat(admin): AI 키 등록 카드, 레포 공개/비공개 스위치, 자동완성 차단`

### Task 5: 키 없음 안내 (레포·티켓·에이전트 화면)

**Files:**
- Modify: `app/p/[projectId]/repo/page.tsx`, `components/repo/reanalyze-button.tsx`, `components/ticket/ticket-form.tsx`, `components/review/draft-card.tsx`, `app/p/[projectId]/tickets/new/page.tsx`, 에이전트 관리 카드 컴포넌트(`app/p/[projectId]/admin/agents/*`)
- Create: `components/ai/ai-key-notice.tsx`
- Test: `e2e/admin.spec.ts` 또는 `e2e/shell.spec.ts`

**Interfaces:**
- Consumes: `getAiReadiness` (서버 컴포넌트에서 호출), 사용자 역할(리드 여부)은 기존 페이지 컨텍스트에서.
- Produces: `<AiKeyNotice task="repoAnalysis" | "ticketReview" isLead={boolean} projectId={string} />` — 문구는 Global Constraints 고정값, 리드면 `/p/{projectId}/admin/settings` 링크, 아니면 리드 요청 문구. `role="note"`. 레포 화면은 준비 안 됐을 때 `ReanalyzeButton disabled` + 안내 상자(실패 배너보다 위). 티켓 작성·초안 카드: 기존 "바로 제출" 흐름 유지 + 안내 한 줄. 에이전트 카드: 해당 제공자 키 없으면 "키 없음" 배지.

- [ ] **Step 1: 실패하는 e2e** — 키 없는 새 프로젝트: 레포 화면에 "레포 분석에는 AI API 키가 필요해요." + 링크 + "다시 분석" 비활성; 새 티켓에 "AI 검토에는 AI API 키가 필요해요."; 키 등록 후 안내 사라지고 버튼 활성.
- [ ] **Step 2: 실패 확인** — `pnpm e2e` 해당 스펙 FAIL.
- [ ] **Step 3: 구현** — 서버 컴포넌트에서 readiness를 읽어 Suspense 안에서 렌더(`await connection()` 패턴 준수, `export const dynamic` 금지).
- [ ] **Step 4: 통과 확인** — `pnpm e2e` 전체 PASS, 빌드 PASS.
- [ ] **Step 5: 커밋** — `feat(ui): AI 키가 없을 때 레포·티켓·에이전트 화면 안내`

### Task 6: 문서 정리, 전체 검토, 배포 확인

**Files:**
- Modify: `README.md` (env 표에서 AI 키 제거, "AI 키는 프로젝트 설정에서 등록" 절), `.env.example`, `docs/superpowers/plans/2026-11-24-mpm-phase1.md`에는 손대지 않음.

- [ ] **Step 1:** `grep -rn "isDemo" lib app components | grep -v test` — 남은 용도가 시드·가짜 규칙뿐인지 확인. 
- [ ] **Step 2:** `pnpm lint && pnpm test && pnpm e2e && SKIP_ENV_VALIDATION=1 pnpm build` 모두 PASS.
- [ ] **Step 3:** 브랜치 전체 리뷰(가장 강한 모델 1회) — 안티골 3개(평문 누출, 비리드 노출, 프로젝트 간 키 섞임) 집중.
- [ ] **Step 4:** 형준 허락 후 푸시·PR(`gh api …/pulls`), 형준이 merge commit으로 머지.
- [ ] **Step 5:** 배포 후 `pnpm check:deploy https://myprojectmanager-mu.vercel.app`, 크롬으로 설정(자동완성이 칸을 채우지 않는지), 레포 안내, 새 티켓 안내 확인. 형준이 실제 Anthropic 키 등록 → 다시 분석 성공 확인.
