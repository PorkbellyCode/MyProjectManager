# 유사 티켓 검색 서비스 (`services/search`)

한국어 형태소 분석(Kiwi)과 다국어 임베딩(fastembed)을 돌려 주는 상태 없는(stateless) FastAPI 서비스다. Next.js 앱이 티켓을 색인하고 유사 티켓을 찾을 때 호출한다. 설계는 `docs/superpowers/specs/2026-12-08-similar-ticket-search-design.md` 참고.

## 배포하기 (웹 화면만 사용, 터미널 불필요)

아래 준비는 이미 끝났다: Fly 계정, Fly 조직 토큰, GitHub Environment `production`의 시크릿 `FLY_API_TOKEN`·`SEARCH_SERVICE_TOKEN`, Vercel 환경변수 `SEARCH_SERVICE_TOKEN`.

1. **배포 실행**: GitHub 저장소 → **Actions** 탭 → 왼쪽 목록에서 **search-deploy** → **Run workflow** 버튼 → 브랜치 `main` 선택 후 실행.
   - 첫 실행은 이미지를 빌드하고 모델을 내려받아 몇 분 걸린다. `main`에 `services/search/**` 변경이 들어오면 이후에는 자동으로 배포된다.
2. **성공 확인**: 실행 줄이 초록 체크가 될 때까지 기다린다. 이어서 [Fly 대시보드](https://fly.io/dashboard)에서 앱 `mpm-search`가 생겼고 Machines에 머신이 보이는지 확인한다. 실패하면 Actions 실행 화면의 빨간 단계 로그를 연다.
3. **Vercel에 주소 넣기**: Vercel 프로젝트 → Settings → Environment Variables에 `SEARCH_SERVICE_URL` = `https://mpm-search.fly.dev` 추가(`SEARCH_SERVICE_TOKEN`은 이미 있음) → Deployments에서 최신 배포를 **Redeploy**.
4. **색인 만들기**: 앱의 관리자 화면에서 **검색 색인 다시 만들기**를 누른다. 기존 티켓이 색인된다.
5. **시연 날**: 머신이 꺼져 있으면 첫 요청이 수 초 걸린다. 시연 전에 켜 둔다.
   - 대시보드 방법: Fly 대시보드 → `mpm-search` → Machines에서 머신 **Start**. (요청이 없으면 다시 자동으로 꺼진다.)
   - 계속 켜 두려면: 저장소의 `services/search/fly.toml`에서 `min_machines_running = 0`을 `1`로 바꾸는 PR을 만들어 머지한다(자동 배포됨). 시연이 끝나면 `0`으로 되돌린다.
6. **결제 알림**: Fly 대시보드 → Billing에서 알림(사용 한도 경고)을 설정한다. Free 플랜은 매달 $5 사용량이 포함되고, 넘으면 꺼지지 않고 Pay As You Go로 과금된다. 요청이 없을 때 머신이 자동으로 꺼지므로(auto-stop) 평소 사용량은 매우 적다.

## 구성·API

| 엔드포인트 | 인증 | 설명 |
|---|---|---|
| `GET /health` | 없음 | `{"ok": true, "model": "<모델 이름>"}`. Fly 헬스체크용 |
| `POST /analyze` | 필요 | `{"texts": [...]}` → `{"tokens": [[...], ...]}` 형태소(내용어) 토큰 |
| `POST /embed` | 필요 | `{"texts": [...], "kind": "query" \| "passage"}` → `{"model", "dim", "vectors"}` |

- **인증**: `Authorization: Bearer <SEARCH_SERVICE_TOKEN>` 헤더. 값은 Fly 시크릿 `SEARCH_SERVICE_TOKEN`.
- **입력 상한**: 텍스트 최대 32개, 각 8,000자. 초과하면 422.
- **모델**: `Xenova/multilingual-e5-small` (int8 양자화, 384차원). `EMBED_MODEL` 환경변수로 바꿀 수 있다. 이미지 빌드 때 모델을 미리 받아 두므로 기동 때 다운로드가 없다.
- **메모리**: Fly 머신은 **1GB**(shared-cpu-1x, 도쿄 `nrt`). Kiwi와 모델을 합친 최대 RSS가 약 870MB라 512MB로는 안 된다. 근거: [eval/RESULTS.md](eval/RESULTS.md).
- 머신이 자동으로 꺼졌다 켜지므로(최소 0대) 깨어난 직후 첫 요청은 느릴 수 있다.

## 로컬 개발 (개발자용)

```bash
cd services/search
uv sync                      # 의존성 설치 (개발용 포함)
uv run pytest                # 테스트
SEARCH_SERVICE_TOKEN=dev uv run uvicorn app.main:app --port 8080
uv run python -m eval.retrieval   # 검색 평가 (eval/RESULTS.md)

# 이미지 빌드·실행 확인
docker build -t mpm-search .
docker run --rm -e SEARCH_SERVICE_TOKEN=dev -p 8080:8080 mpm-search
curl localhost:8080/health
```
