# 프로젝트별 AI 키 등록 설계

> 2026-11-30 · 상태: 형준 검토 대기
> 표기: **[형준]** = 형준 결정, **[Claude]** = Claude 제안(형준이 고칠 수 있음)

## 1. 왜 하는가
- **[형준]** AI 키를 Vercel 서버 환경변수로 두고 싶지 않다. 여러 PM이 각자 프로젝트를 만들어 쓰는 도구라, 키(=비용·책임)는 프로젝트 단위여야 한다.
- 지금은 키가 없으면 실행 후 실패해서 원인을 알 수 없다(2026-11-30 레포 분석이 "분석 중 문제가 생겼어요"로만 실패).
- 같은 화면(프로젝트 설정)에서 크롬 비밀번호 자동완성이 강조색 칸에 로그인 아이디, GitHub 토큰 칸에 로그인 비밀번호를 채우는 결함이 있다. 키 칸을 추가하면 같은 사고가 난다 → 함께 고친다.

## 2. 목표 / 비목표 / 안티골
**목표**
1. 리드가 프로젝트 설정에서 제공자별(Anthropic·OpenAI·Google) API 키를 등록·교체·삭제한다.
2. 모든 AI 호출(티켓 검토 단계 전부, 레포 분석)이 **그 프로젝트의 키**로만 돈다.
3. 키가 없으면 AI가 필요한 동작을 **실행 전에** 막고 앱 안 안내를 보여준다.
4. GitHub 레포 공개/비공개 스위치, 자동완성 차단, 레포 분석 실패 문구 구체화.

**비목표**
- 사용자(개인)별 키, 사용량·비용 집계, 키 공유. 회원가입 화면(별도 작업).
- 외부 비밀 저장소(KMS, Vault) 연동.

**안티골** (동작해도 실패로 보는 것)
- 평문 키가 DB, 로그, Langfuse 추적, 에러 메시지, 클라이언트 응답, 서버 액션 반환값 어디에든 남는 것.
- 리드가 아닌 멤버가 키 존재 여부 이상(끝 4자리 포함)을 알 수 있는 것.
- 한 프로젝트의 키가 다른 프로젝트의 AI 호출에 쓰이는 것.

## 3. 결정 사항
- **[형준]** 서버 env 키는 완전히 제거(A안). 시연 프로젝트도 관리자 화면에서 키를 넣는다. `MPM_FAKE_AI=1`(테스트용 가짜 모델)만 남긴다.
- **[형준]** 별도 테이블에 저장한다.
- **[형준]** 키가 없을 때 AI 필요 동작에 "API 키가 필요합니다" 안내를 띄운다.
- **[형준]** 공개/비공개 레포 스위치를 고려한다 → 이번 묶음에 포함 **[Claude]**.

## 4. 접근 방식 (검토한 것)
| 안 | 내용 | 장단점 |
|---|---|---|
| **① 별도 테이블 `project_ai_keys`** ✅ [형준 선택] | (projectId, provider) 한 줄씩 | 추가·삭제·검증 기록이 깔끔, 제공자 늘어도 스키마 불변 |
| ② `projects`에 칸 추가 | 제공자×(키, 끝4자리, 검증시각) 9칸 | 마이그레이션은 단순하지만 넓고 확장 불리 |

안내 방식: 브라우저 `alert()` 대신 앱 안 안내(버튼 비활성 + 안내 상자) **[Claude]** — alert는 화면을 막고 크롬 자동화 점검도 멈춘다.

## 5. 설계

### 5.1 데이터 (마이그레이션 0009)
```
project_ai_keys
  id            text pk
  project_id    text not null → projects.id ON DELETE CASCADE
  provider      text not null  -- 'anthropic' | 'openai' | 'google'
  key_enc       text not null  -- 암호문 (5.2)
  key_last4     text not null  -- 화면 표시용 끝 4자리
  verified_at   timestamptz not null  -- 저장 시 검증 성공 시각
  created_by    text not null → user.id
  created_at, updated_at timestamptz
  UNIQUE (project_id, provider)
```
- 검증 실패한 키는 저장하지 않는다(그래서 `verified_at` not null).
- `projects.github_token_enc`는 그대로 두되, 새 칸 `repo_visibility`('public' | 'private', 기본 'public')를 추가한다. 기존 행은 토큰이 있으면 'private', 없으면 'public'으로 채운다.

### 5.2 암호화 **[Claude]**
- 기존 `lib/crypto.ts`의 AES-256-GCM(`APP_ENCRYPTION_KEY`, 무작위 IV 12바이트, 인증 태그)을 쓴다.
- **추가: AAD(연관 데이터) 결합.** `encrypt(plain, { aad })` / `decrypt(enc, { aad })` 선택 인자를 추가하고, AI 키는 `aad = "ai-key:<projectId>:<provider>"`로 암·복호화한다. DB에서 암호문을 다른 프로젝트·제공자 행으로 옮겨 붙이면 복호화가 실패한다. 기존 GitHub 토큰 호출부는 aad 없이 그대로(하위 호환).
- 평문 처리 규칙:
  - 복호화는 `lib/ai/keys.ts` 서버 전용 모듈(`import "server-only"`) 한 곳에서만. 반환된 평문은 제공자 SDK 생성자에 바로 넘기고 변수로 오래 들고 있지 않는다.
  - 서버 액션·페이지에 내려가는 값은 `{ provider, last4, verifiedAt }`뿐.
  - 검증·호출 실패 시 제공자 에러 메시지를 그대로 저장·표시하지 않는다. 상태 코드로 분류한 고정 문구만 쓴다(일부 SDK가 키 일부를 에러에 넣는 경우 대비). 저장되는 에러 문자열에서 `sk-`, `AIza` 등 키 패턴을 가리는 마스킹 함수도 거친다.
  - Langfuse 텔레메트리에 키가 들어가지 않는지 테스트로 확인한다.
- 입력 칸은 `type="password"` + `autoComplete="new-password"` + `data-1p-ignore` `data-lpignore="true"`, 저장 후 칸을 비운다. 저장된 키는 다시 보여주지 않는다("…abcd 등록됨, 11월 30일 확인").
- 키 회전(`APP_ENCRYPTION_KEY` 교체)은 범위 밖. 형식에 `v1` 버전이 있어 나중에 가능.

### 5.3 저장 시 검증
- 제공자별 무료 조회 호출로 확인: Anthropic `GET /v1/models`, OpenAI `GET /v1/models`, Google `GET /v1beta/models`. 10초 시간 제한.
- 결과: 성공 → 저장 / 401·403 → "키가 올바르지 않거나 권한이 없어요" / 그 외 → "지금은 확인할 수 없어요. 잠시 뒤 다시 시도해 주세요"(저장 안 함).
- 리드만 호출 가능(`requireLead`). 검증 호출에 사용자 입력 URL은 없음(SSRF 없음).

### 5.4 모델 조회 경로
- `getModel(modelId)` → `getModel(db, projectId, modelId)` (비동기). 프로젝트 키를 읽어 `createAnthropic({ apiKey })` 등으로 **호출마다** 만든다(전역 레지스트리 캐시 제거 — 프로젝트 간 키 섞임 방지).
- 키가 없으면 `MissingAiKeyError(provider)`를 던진다. `runRoleAgent`는 이미 `projectId`를 텔레메트리로 받으므로 그 값을 쓴다.
- `lib/env.ts`에서 AI 키 3종 제거. `.env.example`, README 갱신.

### 5.5 "AI 사용 가능" 판단
- `aiAvailable`을 `isDemo` 대신 **필요한 에이전트들의 제공자 키가 모두 있는가**로 바꾼다 **[Claude]**:
  - 티켓 검토: 검토 단계 에이전트 프로필(해소 검사·중복·인터뷰·추천·정리 등)의 `modelId` 제공자 집합 ⊆ 등록된 키 제공자.
  - 레포 분석: `repo` 프로필의 제공자 키.
- 함수 하나로: `getAiReadiness(db, projectId) → { ticketReview: {ok, missing[]}, repoAnalysis: {ok, missing[]} }`.
- `isDemo`는 시드·가짜 AI 규칙 용도로만 남는다. 설정 화면의 "AI 키 등록은 3차에 열려요" 안내는 삭제.

### 5.6 키 없을 때 안내
- **레포 화면**: "다시 분석" 버튼 비활성 + 안내 상자 "레포 분석에는 AI API 키가 필요해요." 리드에게는 "[프로젝트 설정에서 키 등록하기]" 링크, 그 외에는 "프로젝트 리드에게 요청해 주세요."
- **새 티켓 작성**: 이미 AI 불가 시 "바로 제출"만 보임 → 같은 안내 한 줄 추가.
- **에이전트 관리 화면**: 프로필 모델의 제공자 키가 없으면 해당 카드에 "키 없음" 표시.
- **서버 측 차단**: `requestReanalysis`, AI 검토 시작 액션이 실행 전 readiness를 확인하고 작업을 넣지 않은 채 같은 문구를 반환. (화면만 막으면 우회 가능)
- 실행 도중 키가 삭제된 경우: `MissingAiKeyError` → 기존 실패 카드/실패 스냅샷 경로, 문구는 "AI API 키가 없어 진행하지 못했어요".

### 5.7 레포 공개/비공개 스위치와 실패 문구
- 설정의 GitHub 카드: `[공개 레포 | 비공개 레포]` 스위치. 공개면 토큰 칸 숨김, 저장 시 토큰 삭제. 비공개로 저장할 때 토큰으로 `GET /repos/{owner}/{repo}` 확인 후 저장(실패 시 저장 안 함).
- 새 프로젝트 폼도 같은 스위치(기본 공개).
- 레포 분석 실패 문구를 단계별로: GitHub 단계(기존 3종 + "레포 정보를 가져오지 못했어요") / AI 단계 ("AI API 키가 없어요", "AI 키가 거절됐어요", "AI 분석 시간이 초과됐어요", 그 외 "AI 분석 중 문제가 생겼어요"). `errorText`에 단계 접두(`source:`/`ai:`)를 붙여 구분.
- 강조색 칸: `autoComplete="off"` + `name="accent-hex"`, 토큰 칸: 5.2와 같은 속성.

## 6. 테스트
- 단위(Vitest/PGlite): AAD 불일치 시 복호화 실패, 평문이 DB·반환값·에러 문자열에 없음, 리드 아닌 사용자 거부, readiness 계산, 키 없을 때 재분석·검토가 작업을 넣지 않음, `MissingAiKeyError`가 실패 카드로 감, 검증 실패 시 저장 안 함(제공자 호출은 목).
- 이식성: 기존 `schema-portability` 테스트 유지.
- E2E(Playwright, `MPM_FAKE_AI=1`): 키 등록 → 끝 4자리 표시 → 삭제 → 레포 화면 안내 표시. 가짜 모드에서 검증 호출은 고정 성공(접두 `fake-` 키만).
- 화면 확인: 배포 후 크롬으로 설정·레포·새 티켓 화면을 직접 눌러 보고, 자동완성이 칸을 채우지 않는지 확인.
- `SKIP_ENV_VALIDATION=1 pnpm build` 통과.

## 7. 배포·운영 순서
1. 머지 → Production 배포 시 0009 마이그레이션 자동 실행.
2. 형준이 시연 프로젝트 설정에서 Anthropic 키 등록(채팅에 쓰지 않음).
3. Vercel에 AI 키 env가 있었다면 제거(지금은 없음).
4. 레포 다시 분석, 실제 AI 검토 1회 확인(남은 작업 ②).

## 8. 빌더에게 맡기는 것
- 정확한 컴포넌트 구조·문구 다듬기(디자인 규칙 `design/design-rules.md` 준수), 마스킹 정규식 세부, 작업 분할.
- 제공자 검증 엔드포인트 응답 세부 처리.
