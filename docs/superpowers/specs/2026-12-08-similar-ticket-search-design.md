# 비슷한 티켓 찾기: Python 검색 서비스 (형태소 + 임베딩 + 글자 유사도)

> 2026-12-08 · 형준 결정: C안(여러 갈래로 후보를 넓게 뽑고 판정은 지금처럼 엄격하게), Python + FastAPI 서비스, Fly.io 배포.

## 1. 왜
- 중복 확인이 같은 증상의 앞선 티켓을 계속 놓친다(1차 평가 #8↔#7, 재시험 #21↔#12, #22↔#20). PR #35는 해소 검사만 고쳤고 이 문제는 남았다.
- 원인(코드 확인): "비슷한 티켓 찾기"(`lib/tickets/search.ts`)가 `to_tsvector('simple')` + `plainto_tsquery`다.
  - `simple`은 형태소를 나누지 않아 "날짜가"·"날짜를"·"날짜"가 서로 다른 단어다.
  - `plainto_tsquery`는 모든 단어를 AND로 묶는다. 에이전트가 고른 검색어 중 하나라도 표현이 다르면 후보에 아예 안 올라온다.
  - 후보는 에이전트가 고른 검색어에만 의존한다. 검토 중인 티켓 본문으로 직접 찾는 경로가 없다.
- 티켓들이 서로 비슷한 말(날짜·요약·메모)을 써서, 넓게 찾되 판정은 엄격해야 한다.
- 형준은 이직 포트폴리오로 Python·FastAPI 역량도 보여주고 싶다. 이 서비스는 Python이 실제로 맡을 일이 있다(한국어 형태소 분석, 로컬 임베딩, 평가).

## 2. 목표 / 비목표 / 실패
- **목표**
  - 놓쳤던 세 쌍이 검색 후보(상위 5)에 오른다.
  - 비슷하지만 다른 건(D1 날짜 이동 vs D4 고정 시 날짜 변경, 함정 티켓)이 중복으로 **판정**되지 않는다(후보에 오르는 것은 괜찮다).
  - AI 키 제공자와 무관하게 모든 프로젝트에서 같은 검색이 된다(Claude 키만 있는 MyProjectManager 포함).
  - 검색 품질을 숫자로 재는 평가 스크립트가 있다.
- **비목표**: 티켓 목록 화면 검색 개선(다음에 같은 서비스로), 재순위 모델, 외부 임베딩 API(OpenAI·Google·Voyage), 서버 공용 AI 키.
- **실패로 보는 것**
  - 검색 서비스가 죽거나 느려서 제출·AI 검토가 막히는 것.
  - 티켓 본문이 프로젝트 밖 외부 업체로 나가는 것(로컬 모델이라 나가지 않아야 한다).
  - 중복 오판(다른 건을 같은 건으로)이 늘어나는 것.

## 3. Approaches
| 안 | 내용 | 장단점 | 결정 |
|---|---|---|---|
| A | Postgres만: `pg_trgm` 글자 유사도 + OR 전문 검색 | 인프라 추가 없음. 조사·띄어쓰기엔 강하나 표현이 다른 같은 증상은 못 잡음 | 단독으로는 X, **대체 경로로 포함** |
| B | 외부 임베딩 API(OpenAI·Google) | 품질 좋음. Claude 키만 있는 프로젝트는 못 씀, 본문이 외부로 | X |
| **C** | **Python 서비스: Kiwi 형태소 색인 + 로컬 다국어 임베딩 + Postgres 글자 유사도, 순위 합치기** | 키 무관, 한국어 키워드 근본 해결, 포트폴리오. 배포처가 하나 늘고 첫 요청 지연 가능 | **선택** |

## 4. 구성
```
Next.js(Vercel) ──HTTPS+공유 비밀키──▶ mpm-search (FastAPI, Fly.io)
     │                                   ├ POST /analyze  한국어 형태소 → 색인용 토큰
     │                                   ├ POST /embed    다국어 임베딩(로컬 모델)
     │                                   └ GET  /health
     └── Neon Postgres: 토큰·벡터 저장, 검색(pgvector + pg_trgm + tsvector)
```
- **서비스는 계산만 하고 상태를 갖지 않는다.** DB에 직접 붙지 않는다. 저장·검색은 Next.js가 Neon에서 한다(권한·소유권 검사가 한곳에 있게).
- 위치: 같은 레포의 `services/search/`(Python 프로젝트, `fly.toml`·`Dockerfile`·`pyproject.toml`·`tests/`). 레포 하나로 포트폴리오에서 한눈에 보인다.
- 인증: `Authorization: Bearer <SEARCH_SERVICE_TOKEN>`. Next.js env `SEARCH_SERVICE_URL`·`SEARCH_SERVICE_TOKEN`(둘 다 선택; 없으면 서비스 없이 동작).

## 5. Python 서비스 (`services/search/`)
- Python 3.12, FastAPI, uvicorn, `kiwipiepy`(형태소), `fastembed`(ONNX 런타임, torch 없이 — 이미지 작게).
- `/analyze {texts: string[]} → {tokens: string[][]}`: 명사·동사/형용사 어간·영문·숫자만 남기고 조사·어미는 버린다. 소문자화.
- `/embed {texts: string[], kind: "query"|"passage"} → {model, dim, vectors}`: 모델이 요구하는 접두어(e5의 `query:`/`passage:`)는 서비스가 붙인다.
- 모델: 다국어 지원 소형 모델 후보(예: `intfloat/multilingual-e5-small` 계열)를 평가 스크립트로 비교해 고른다. 고른 모델 이름·차원은 응답에 실어 보내고 DB에 함께 저장한다.
- 모델 파일은 이미지 빌드 때 내려받아 둔다(기동 시 다운로드 없음).
- 입력 상한: 텍스트 32개, 각 8,000자. 초과는 422.
- 테스트: pytest(형태소 결과, 접두어, 인증 실패 401, 상한 422).

## 6. Fly.io
- **Free 플랜 안에서 운영한다(형준 결정).** Free 플랜은 매달 $5 사용량을 포함하고, 넘으면 꺼지지 않고 Pay As You Go로 넘어가 과금된다(2026-11-23 Fly 공지). 그래서 넘지 않게 설계하고 결제 알림을 건다.
- 앱 하나, 지역 `nrt`(도쿄), shared-cpu-1x, 머신 1대. 메모리는 **1GB**. Task 3 측정에서 Kiwi + 양자화 e5-small + FastAPI의 최대 RSS가 약 870MB라 512MB에는 들어가지 않는다(`services/search/eval/RESULTS.md`).
- `auto_stop_machines`/`auto_start_machines`, 최소 0대. 요청이 없으면 꺼져 있어 사용량이 거의 안 나간다. 대신 깨어날 때 첫 요청이 수 초 걸린다 → Next.js 쪽 2초 타임아웃에 걸리면 대체 경로로 찾고, 색인 작업은 재시도로 채워진다.
- 시연 날만 최소 1대로 올리는 방법(`services/search/fly.toml`의 `min_machines_running`을 `1`로 바꾸는 PR → 자동 배포)을 README에 적는다. 터미널 명령은 쓰지 않는다.
- `/health` 헬스체크. 비밀키는 `fly secrets`.
- GitHub 시크릿(`FLY_API_TOKEN`, `SEARCH_SERVICE_TOKEN`)은 저장소 전체가 아니라 Environment `production`에 둔다. 배포 잡이 `environment: production`을 선언한다.
- 배포: GitHub Actions `search-deploy` 워크플로가 한다(main에 `services/search/**`가 바뀌면 자동, 또는 Actions 화면의 Run workflow). 앱 만들기·시크릿 설정·`flyctl deploy --ha=false`(머신 1대)까지 워크플로 안에서 하므로 형준은 웹 화면만 쓴다(순서는 `services/search/README.md`).

## 7. Next.js 쪽
### 7-1. 저장
- `tickets`에 `search_tokens text`(형태소 토큰을 공백으로 이은 것) 추가. 기존 `search_vector`는 `to_tsvector('simple', title||' '||body||' '||coalesce(nullif(search_tokens,''),''))`로 바꾼다 — 원문 어절과 형태소를 둘 다 담아, 서비스가 꺼져 공백으로 나눈 질의(`날짜가`)도 색인된 티켓에 맞는다(최종 리뷰 I2).
- 새 테이블 `ticket_embeddings(ticket_id pk fk cascade, project_id, model, dim, embedding vector, content_hash, updated_at)`. 비교는 같은 `model`끼리만. 차원이 모델마다 다를 수 있어 `vector`(차원 없음) + 모델별 부분 인덱스는 쓰지 않는다(프로젝트당 티켓 수가 작아 순차 비교로 충분 — 수천 건까지).
- 확장: `vector`, `pg_trgm`(Neon 지원). 테스트 PGlite는 `pg_trgm` 내장, `@electric-sql/pglite-pgvector` 추가.

### 7-2. 색인 시점
- 제출될 때, 그리고 제출된 티켓의 제목·본문·정리본이 바뀔 때 `ticket.index` 작업을 큐(`lib/jobs/queue.ts`)에 넣는다. 처리기가 서비스로 토큰·벡터를 받아 저장한다.
- 색인 대상 글: 제목 + 본문 + 정리본. `content_hash`가 같으면 건너뛴다.
- 서비스 실패는 작업 재시도(기존 MAX_ATTEMPTS). 끝내 실패해도 제출·검토에는 영향 없다.
- 기존 티켓 채우기: 관리자 전용 서버 액션 "검색 색인 다시 만들기"(프로젝트 단위) + 스크립트.

### 7-3. 찾기 (`lib/tickets/search.ts`)
- 세 갈래로 후보를 모아 **RRF(역순위 합)**로 합친다.
  1. 형태소 토큰 OR 전문 검색(`to_tsquery`를 OR로).
  2. `pg_trgm` `word_similarity`(제목+본문).
  3. 임베딩 코사인(서비스와 저장 벡터가 있을 때만).
- 서비스가 없거나 2초 안에 답이 없으면 1(토큰은 Postgres `simple` 분리로 대체)과 2만 쓴다.
- 결과에 어느 갈래에서 걸렸는지(`matchedBy`)를 함께 돌려준다(활동 이력·디버깅용).
- 범위는 지금과 같다: 같은 프로젝트, 제출된 티켓, 자기 자신 제외.

### 7-4. 중복 확인 단계
- 검토 중인 티켓의 제목+본문으로 위 검색을 먼저 돌려 **상위 5개 후보를 프롬프트에 처음부터 넣는다**. 에이전트는 여기에 더해 `searchTickets` 도구로 더 찾을 수 있다(도구도 같은 하이브리드 검색).
- 판정 기준 `DEDUP_CRITERIA`는 바꾸지 않는다.

## 8. 평가
- `services/search/eval/`: 정답표 기반 고정 데이터(JSON). 시연 평가 티켓 14건 + 재시험 쌍 + 비슷하지만 다른 쌍. Workwrap 샘플의 실제 티켓 본문을 옮겨 적는다.
- `python -m eval.retrieval`: 각 티켓을 질의로 Recall@5(정답 중복이 상위 5에 드는 비율), 다른 건이 1위로 오는 비율을 출력. 모델 후보 비교에 쓴다. LLM은 쓰지 않는다.
- 배포 후 실측: Workwrap 샘플에서 놓쳤던 세 쌍 다시 제출 + 함정 티켓 → 중복 판정 결과를 표로(PR 본문).

## 9. 빌더에게 맡기는 것
- 임베딩 모델 최종 선택(평가 결과로), Kiwi 품사 필터 세부, RRF 상수(기본 60), 2초 타임아웃 값 조정.
- 관리자 화면에서 "검색 색인 다시 만들기" 버튼 위치·문구.
