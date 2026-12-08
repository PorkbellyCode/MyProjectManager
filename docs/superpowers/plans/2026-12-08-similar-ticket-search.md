# 비슷한 티켓 찾기: Python 검색 서비스 구현 계획

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 한국어 형태소 + 로컬 임베딩 + 글자 유사도로 비슷한 티켓 후보를 넓게 찾고, 중복 확인 에이전트에게 처음부터 상위 후보를 넘긴다.

**Architecture:** `services/search/`의 FastAPI 서비스(Fly.io, 상태 없음)가 `/analyze`(Kiwi)·`/embed`(fastembed ONNX)를 계산만 한다. Next.js는 제출·수정 때 `ticket.index` 작업으로 토큰·벡터를 받아 Neon에 저장하고, 검색 때 세 갈래(형태소 OR 전문 검색, pg_trgm, pgvector)를 RRF로 합친다. 서비스가 없거나 느리면 앞의 두 갈래만 쓴다.

**Tech Stack:** Python 3.12, FastAPI, uvicorn, kiwipiepy, fastembed, pytest, uv · Next.js 16.4, Drizzle, Neon(pgvector, pg_trgm), PGlite(+pglite-pgvector), Vitest · Fly.io(Free), GitHub Actions

**Spec:** `docs/superpowers/specs/2026-12-08-similar-ticket-search-design.md`

## Global Constraints
- 화면 문구·주석·커밋 메시지·README는 한국어. prettier 쓰지 않음. `export const dynamic` 쓰지 않음.
- 서비스 인증 `Authorization: Bearer <SEARCH_SERVICE_TOKEN>`. Next.js env `SEARCH_SERVICE_URL`·`SEARCH_SERVICE_TOKEN`은 **선택**(없으면 서비스 없이 동작).
- 서비스는 DB에 붙지 않는다. 입력 상한: 텍스트 32개, 각 8,000자 → 초과 422.
- 서비스 호출 타임아웃 2초(검색), 색인 작업은 10초. 실패해도 제출·AI 검토는 막지 않는다.
- 비교는 같은 `model`의 벡터끼리만. RRF 상수 60. 중복 확인 사전 후보 5개.
- Fly: 앱 이름 `mpm-search`(형준이 대시보드에서 다른 이름을 쓰면 그 값), 지역 `nrt`, shared-cpu-1x, 메모리 512MB 목표, `min_machines_running = 0`, auto stop/start.
- **형준은 터미널을 쓰지 않는다.** 앱 생성·시크릿·배포는 모두 GitHub Actions가 한다. 형준은 웹 화면에서 토큰 1개를 만들고 GitHub 시크릿 2개를 넣는다. README는 웹 화면 기준으로 쓴다.
- `DEDUP_CRITERIA`는 바꾸지 않는다.

## Review Focus
1. **서비스가 잠들어 있다가 첫 요청이 2초를 넘음** → 검색은 대체 경로 결과를 돌려주고 에러를 내지 않는다. (Task 6 클라이언트 타임아웃 테스트)
2. **프로젝트에 다른 모델로 만든 벡터가 섞임**(모델 교체 후) → 같은 모델끼리만 비교, 다른 모델 벡터는 무시. (Task 6 검색 테스트)
3. **색인되지 않은 티켓**(서비스 없음·색인 실패) → 글자 유사도·전문 검색으로는 여전히 찾힌다. (Task 6 검색 테스트)
4. **다른 프로젝트·초안·자기 자신이 후보로 섞임** → 나오지 않는다. (Task 6 검색 테스트)
5. **같은 내용으로 색인 작업이 여러 번 돎** → `content_hash`가 같으면 서비스를 다시 부르지 않는다. (Task 7 테스트)

---

### Task 1: Python 서비스 뼈대 + `/analyze`

**Files:**
- Create: `services/search/pyproject.toml`, `services/search/app/__init__.py`, `services/search/app/main.py`, `services/search/app/auth.py`, `services/search/app/analyze.py`, `services/search/tests/test_analyze.py`, `services/search/tests/conftest.py`, `services/search/.python-version`

**Interfaces — Produces:**
- `GET /health → {"ok": true, "model": str}` (인증 없음)
- `POST /analyze {texts: list[str]} → {tokens: list[list[str]]}` (인증 필요)
- `app.analyze.tokenize(text: str) -> list[str]`: Kiwi 품사 중 NNG·NNP·NNB·NR·VV·VA(어간)·SL(소문자)·SN·XR만. 동사·형용사는 어간 그대로(예: "바뀌었어요" → "바뀌").

- [ ] **Step 1: 실패하는 테스트** (`uv run pytest`)
  - `tokenize("날짜가 오늘로 바뀌었어요")`에 `"날짜"`, `"오늘"`, `"바뀌"`가 있고 `"가"`, `"로"`는 없다.
  - `tokenize("날짜를")`와 `tokenize("날짜가")`가 모두 `["날짜"]`.
  - `tokenize("README가 기본")`에 `"readme"`.
  - `/analyze` 토큰 없이 → 401, 틀린 토큰 → 401, 맞으면 200과 입력 순서대로 결과.
  - 텍스트 33개 → 422, 8,001자 → 422.
- [ ] **Step 2:** FAIL 확인 → **Step 3:** 구현(토큰은 env `SEARCH_SERVICE_TOKEN`, 비교는 `hmac.compare_digest`; Kiwi 인스턴스는 기동 시 1회) → **Step 4:** PASS
- [ ] **Step 5: 커밋** `feat(search): 검색 서비스 뼈대와 한국어 형태소 분석`

### Task 2: `/embed`

**Files:** Create `services/search/app/embed.py`, `services/search/tests/test_embed.py`; Modify `app/main.py`

**Interfaces — Produces:**
- `POST /embed {texts: list[str], kind: "query"|"passage"} → {model: str, dim: int, vectors: list[list[float]]}`
- env `EMBED_MODEL`(기본값은 Task 3 결과로 확정, 그 전엔 fastembed가 지원하는 다국어 모델 중 하나), 모델이 e5 계열이면 `query: `/`passage: ` 접두어를 서비스가 붙인다.
- 벡터는 L2 정규화.

- [ ] **Step 1: 실패하는 테스트**
  - 응답 `dim == len(vectors[0])`, 각 벡터 노름 ≈ 1(1e-3).
  - 같은 뜻 쌍("녹음이 늦게 시작돼요" / "녹음 앞부분이 잘려요")의 코사인이 무관한 쌍("녹음이 늦게 시작돼요" / "README가 기본 문서예요")보다 크다.
  - e5 모델일 때 접두어 함수 `prefixed("x","query") == "query: x"`.
  - 인증·상한은 Task 1과 같은 규칙(401·422).
- [ ] **Step 2→4:** FAIL → 구현(모델은 기동 시 1회 로드) → PASS
- [ ] **Step 5: 커밋** `feat(search): 다국어 임베딩 엔드포인트`

### Task 3: 평가 스크립트와 모델 선택

**Files:** Create `services/search/eval/__init__.py`, `services/search/eval/tickets.json`, `services/search/eval/retrieval.py`, `services/search/tests/test_eval.py`; Modify `app/embed.py`(기본 모델 확정)

**Interfaces — Produces:** `python -m eval.retrieval [--model M]` → 표 출력(모델, Recall@5, 다른 건 1위 비율, 메모리 MB).

- [ ] **Step 1: 데이터** `tickets.json` — 항목 `{id, title, body, group}`; `group`이 같으면 같은 건. 내용: 정답표 14건(스펙 문서 `demo-eval-set-proposal` 3절 요지를 요청자 말투로), 같은 증상 쌍 3개(#7↔#8 날짜 이동, #12↔#21 고정 시 날짜 변경, #20↔#22 녹음 지연), 비슷하지만 다른 건(D1 vs D4, D2 vs 함정#4, D4 vs 함정#7)은 다른 group.
- [ ] **Step 2: 실패하는 테스트** — `recall_at_k(ranked, gold, k)`, `wrong_top1_rate(...)` 순수 함수: 작은 손 예제로 값 확인.
- [ ] **Step 3: 구현** — 검색은 Next.js와 같은 셈법(형태소 OR 겹침 + 글자 3-gram 유사도 + 코사인, RRF 60)을 파이썬으로 흉내 낸다.
- [ ] **Step 4: 실행** — 후보 모델 2~3개 비교. 기준: Recall@5 최대, 같으면 메모리 작은 것. 결과 표를 `services/search/eval/RESULTS.md`에 남기고 `EMBED_MODEL` 기본값 확정. 512MB 안에 안 들면 그 사실과 필요한 메모리를 기록.
- [ ] **Step 5: 커밋** `feat(search): 검색 평가 스크립트와 임베딩 모델 선택`

### Task 4: 배포 (Docker · Fly · GitHub Actions · README)

**Files:** Create `services/search/Dockerfile`, `services/search/fly.toml`, `services/search/.dockerignore`, `services/search/README.md`, `.github/workflows/search-deploy.yml`, `.github/workflows/search-test.yml`

- Dockerfile: `python:3.12-slim`, uv로 설치, **빌드 때 모델 다운로드**(기동 시 다운로드 없음), `uvicorn app.main:app --host 0.0.0.0 --port 8080`.
- fly.toml: Global Constraints 값, `[[http_service.checks]]` `/health`.
- `search-test.yml`: `services/search/**` 변경 시 pytest.
- `search-deploy.yml`: main push + `services/search/**` 변경 시, 그리고 수동 실행(`workflow_dispatch`). `superfly/flyctl-actions/setup-flyctl` 후 작업 폴더 `services/search`에서:
  1. 앱이 없으면 만든다(`flyctl status || flyctl apps create <앱 이름>`).
  2. `flyctl secrets set SEARCH_SERVICE_TOKEN=… --stage`(GitHub 시크릿에서).
  3. `flyctl deploy --remote-only`.
  GitHub 시크릿: `FLY_API_TOKEN`(조직 토큰 — 앱 생성까지 하므로 앱 전용 배포 토큰이 아님), `SEARCH_SERVICE_TOKEN`.
- README(터미널 없이, 웹 화면만): ① Fly 대시보드 → Tokens에서 조직 토큰 만들기 ② GitHub 저장소 Settings → Secrets and variables → Actions에 `FLY_API_TOKEN`·`SEARCH_SERVICE_TOKEN` 넣기 ③ GitHub Actions에서 "search-deploy" 수동 실행 → 성공 확인, Fly 대시보드에 앱이 생긴 것 확인 ④ Vercel 환경변수 `SEARCH_SERVICE_URL`(`https://<앱 이름>.fly.dev`)·`SEARCH_SERVICE_TOKEN` → 재배포 ⑤ 관리자 화면에서 "검색 색인 다시 만들기" ⑥ 시연 날 머신 1대 켜 두기(대시보드 Machines에서 시작, 또는 fly.toml `min_machines_running` 1로 바꿔 머지) ⑦ Billing 결제 알림.
- [ ] **Step 1:** 로컬에서 `docker build` 성공, 컨테이너에서 `/health` 200, 메모리 사용량(RSS) 기록. (Docker가 없으면 Ruling으로 남기고 Actions 첫 실행에서 확인)
- [ ] **Step 2: 커밋** `chore(search): Fly 배포 설정과 GitHub Actions`

### Task 5: DB — 확장 · 토큰 칸 · 임베딩 테이블

**Files:** Modify `lib/db/schema/tickets.ts`; Create `lib/db/schema/search.ts`(`ticketEmbeddings`), `drizzle/00xx_*.sql`(generate 후 맨 앞에 `CREATE EXTENSION IF NOT EXISTS vector; CREATE EXTENSION IF NOT EXISTS pg_trgm;` 손으로), `tests/helpers/db.ts`(PGlite에 `vector`·`pg_trgm` 확장), `package.json`(`@electric-sql/pglite-pgvector` dev)

**Interfaces — Produces:**
- `tickets.searchTokens: text | null`; `search_vector` 생성식 = `to_tsvector('simple', coalesce(search_tokens, coalesce(title,'') || ' ' || coalesce(body,'')))`
- `ticketEmbeddings { ticketId (pk, fk tickets cascade), projectId, model text, dim int, embedding vector, contentHash text, updatedAt }`
- GIN trigram 인덱스: `tickets` `(title || ' ' || body) gin_trgm_ops`

- [ ] **Step 1:** `pnpm db:generate` → SQL 확인·확장 줄 추가 → `pnpm test`(기존 전부 PASS로 마이그레이션 검증)
- [ ] **Step 2: 커밋** `feat(db): 검색 토큰 칸과 티켓 임베딩 테이블`

### Task 6: 서비스 클라이언트 · 하이브리드 검색

**Files:** Create `lib/search/client.ts`, `tests/search/client.test.ts`, `tests/tickets/search.test.ts`; Modify `lib/env.ts`, `lib/tickets/search.ts`

**Interfaces — Produces:**
- `lib/search/client.ts`
  - `type SearchClient = { analyze(texts: string[]): Promise<string[][] | null>; embed(texts: string[], kind: "query"|"passage"): Promise<{ model: string; vectors: number[][] } | null> }`
  - `createSearchClient(opts?: { url?: string; token?: string; timeoutMs?: number; fetch?: typeof fetch }): SearchClient` — env 없으면 항상 `null`을 돌려주는 클라이언트. 타임아웃·HTTP 오류·네트워크 오류도 `null`(throw 안 함), `console.warn` 한 줄.
- `lib/tickets/search.ts`
  - `searchSimilarTickets(db, projectId, query, excludeId?, limit = 5, client: SearchClient = defaultClient)` 시그니처 유지(+client). `SimilarTicket`에 `matchedBy: ("keyword"|"trigram"|"vector")[]`, `rank`는 RRF 점수.
  - 갈래: keyword = 질의를 `analyze`한 토큰(없으면 공백 분리)으로 `to_tsquery('simple', 'a | b | c')`; trigram = `word_similarity(query, title||' '||body) > 0.3` 상위 20; vector = 질의 `embed(kind:"query")` 후 같은 `model` 벡터와 `<=>` 상위 20.

- [ ] **Step 1: 실패하는 테스트**
  - client: env 없음 → `analyze`가 `null`; 가짜 fetch가 3초 지연·`timeoutMs: 50` → `null`; 500 → `null`; 정상 → 값.
  - search(PGlite, 가짜 client로 고정 벡터 주입):
    - "날짜가 바뀌어요"로 "날짜를 고정하면 바뀜" 티켓이 keyword로 찾힌다(조사 차이).
    - 띄어쓰기만 다른 "녹음버튼" vs "녹음 버튼"이 trigram으로 찾힌다.
    - 말이 다른 같은 뜻 티켓이 vector로만 찾힌다(고정 벡터).
    - 다른 model 벡터는 무시(Review Focus 2).
    - client가 전부 `null`이어도 keyword·trigram 결과가 나온다(Review Focus 1·3).
    - 다른 프로젝트·draft·자기 자신은 안 나온다(Review Focus 4).
    - 결과에 `matchedBy`가 맞게 붙는다.
- [ ] **Step 2→4:** FAIL → 구현 → `pnpm vitest run tests/search tests/tickets/search.test.ts` PASS
- [ ] **Step 5: 커밋** `feat(search): 형태소·글자 유사도·임베딩을 합친 비슷한 티켓 찾기`

### Task 7: 색인 작업 · 다시 만들기

**Files:** Create `lib/search/index-ticket.ts`, `tests/search/index-ticket.test.ts`; Modify `lib/db/schema/jobs.ts`(`"ticket.index"`), `lib/jobs/handlers.ts`, `lib/tickets/service.ts`(submit 액션 트랜잭션에서 enqueue), `lib/tickets/edit.ts`(제출된 티켓 제목·본문 수정 시 enqueue), 정리본 저장 지점(`ticket.summarize` 처리기 끝)에서 enqueue, `app/p/[projectId]/admin/actions.ts`(`reindexSearchAction`, 리드만)

**Interfaces — Produces:**
- `indexTicket(db, ticketId, client = defaultClient): Promise<"indexed" | "skipped" | "unavailable">` — 글 = 제목 + 본문 + 최신 정리본. `content_hash`(sha256) 같으면 `skipped`. 토큰은 `tickets.search_tokens`에, 벡터는 `ticket_embeddings` upsert. client가 `null`을 주면 `unavailable`을 돌려주고 **throw**(작업 재시도 대상).
- `reindexProject(db, projectId): Promise<number>` — 제출된 티켓마다 `ticket.index` enqueue, 개수 반환.

- [ ] **Step 1: 실패하는 테스트** — 색인 후 토큰·벡터 저장; 같은 내용 재실행 → `skipped`이고 가짜 client 호출 0회(Review Focus 5); 본문 수정 후 → 다시 `indexed`; client null → throw; 제출 액션 후 jobs에 `ticket.index` 1건; draft 수정 시엔 없음; 리드 아닌 사람이 다시 만들기 → Forbidden.
- [ ] **Step 2→4:** FAIL → 구현 → PASS
- [ ] **Step 5: 커밋** `feat(search): 제출·수정 때 검색 색인, 관리자 다시 만들기`

### Task 8: 중복 확인에 사전 후보 넣기

**Files:** Modify `lib/review/pipeline.ts`(`checkDuplicates`), `lib/agents/dedup.ts`(`dedupPrompt(t, candidates)`); Test `tests/review/pipeline.test.ts`(또는 dedup 전용 테스트 파일)

**Interfaces:**
- Consumes: Task 6 `searchSimilarTickets`.
- Produces: `dedupPrompt(ticketPromptText: string, candidates: { id: string; number: number; title: string; matchedBy: string[] }[]): string` — 원래 티켓 프롬프트 뒤에 "## 먼저 찾아 둔 비슷한 티켓(같은 건인지는 기준대로 직접 확인)" 목록. 후보가 없으면 원래 프롬프트 그대로.

- [ ] **Step 1: 실패하는 테스트** — 가짜 실행기(`deps.runRoleAgent`)가 받은 prompt에 사전 후보 번호·제목이 들어 있다; 후보 0개면 prompt가 기존과 같다; 사전 후보 검색이 실패해도 단계가 진행된다.
- [ ] **Step 2→4:** FAIL → 구현(제목+본문 앞 1,000자로 검색, limit 5) → PASS
- [ ] **Step 5: 커밋** `feat(review): 중복 확인에 미리 찾은 비슷한 티켓 후보를 넘김`

### Task 9: 관리자 화면 — 색인 다시 만들기

**Files:** Modify 관리자 설정 화면(`app/p/[projectId]/admin/settings/page.tsx` 또는 AI 섹션 컴포넌트), e2e `e2e/admin.spec.ts`

- 리드만 보이는 "검색 색인 다시 만들기" 버튼 + 짧은 설명("새 검색 방식으로 기존 티켓을 다시 색인해요. 몇 분 걸릴 수 있어요.") + 결과 문구 `티켓 N건을 색인 대기열에 넣었어요.`
- 서비스 env가 없으면 버튼 아래 흐린 문구 `검색 서비스가 연결되지 않아 글자 검색만 써요.`
- [ ] **Step 1:** e2e — 리드가 누르면 결과 문구, 개발자는 버튼 없음.
- [ ] **Step 2: 커밋** `feat(admin): 검색 색인 다시 만들기`

### Task 9b: 상단 메뉴 검색(명령 팔레트)에 같은 검색 쓰기 (형준 결정, 2026-12-08)

**Files:** Modify `lib/tickets/list.ts`(`searchTickets`), `components/app-shell/command-palette.tsx`(필요하면 디바운스), Test `tests/tickets/list.test.ts` 또는 `tests/tickets/palette-search.test.ts`

**Interfaces:** Consumes Task 6 하이브리드 검색(같은 갈래·RRF를 쓰되 보이는 범위는 `visibleTo(userId)` 유지 — 남의 draft 제외, 본인 draft 포함).
- `#12`·`12` 번호 검색은 지금처럼 먼저.
- 제목에 질의가 그대로 들어 있는 티켓이 맨 위(지금 정렬 유지), 그 아래 하이브리드 순위.
- 임베딩 갈래는 질의가 **4글자 이상**일 때만. 형태소·글자 유사도는 항상.
- 서비스가 느리면(2초) 글자 검색 결과만. 팔레트 입력 디바운스 250ms(이미 있으면 유지).
- 반환 타입 `TicketHit` 그대로(화면 변경 최소).

- [ ] **Step 1: 실패하는 테스트** — "날짜가"로 "날짜를 고정하면…" 티켓이 나온다; "녹음버튼"으로 "녹음 버튼…"이 나온다; 3글자 질의에서는 가짜 client의 embed가 호출되지 않고 4글자에서는 호출된다; 번호 검색·제목 포함 우선 정렬 유지; 남의 draft 안 나옴.
- [ ] **Step 2→4:** FAIL → 구현 → PASS
- [ ] **Step 5: 커밋** `feat(search): 상단 검색도 형태소·글자 유사도·임베딩으로`

### Task 10: 마무리
- [ ] `pnpm test`, `pnpm typecheck`, `pnpm lint`, `pnpm build:check`, 관련 e2e, `services/search`의 `uv run pytest` 모두 PASS.
- [ ] 전체 브랜치 리뷰 → PR. PR 본문에 형준 할 일(README 순서)과 배포 후 실측 표(놓친 세 쌍·함정 티켓) 자리.
