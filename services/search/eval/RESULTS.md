# 검색 평가 결과 · 임베딩 모델 선택 (2026-12-08)

## 결론
- **`EMBED_MODEL=Xenova/multilingual-e5-small`** (multilingual-e5-small int8 양자화, 384차원)을 기본값으로 정했다.
- **Fly 메모리 1GB가 필요하다.** Kiwi + 이 모델 + FastAPI 최대 RSS가 약 870MB다. **512MB에는 어떤 임베딩 모델도 안 들어간다.** Kiwi만 해도 약 330MB다.
- 임베딩은 도움이 된다. Recall@5는 임베딩 없이도 1.0이지만(티켓 19건이라 포화), **다른 건이 1위로 오는 비율이 0.417 → 0.250**, MRR이 0.732 → 0.840으로 좋아진다. 녹음 지연 쌍(#20↔#22)과 함정 #10↔#23이 1위로 올라온다.
- 512MB로 운영하려면 임베딩을 끄고 키워드+3-gram만 쓰는 수밖에 없다(약 360MB). 이것은 서비스가 꺼져 있을 때 Next.js 대체 경로와 같은 품질이다.
- 모든 모델이 #12↔#13·#21↔#24(고정 시 날짜 변경 D4 vs 함정 규칙 9)를 서로 1위로 올린다. "고정"이라는 말을 같이 써서 생기는 일이다. 설계상 후보에 오르는 것은 괜찮고, 판정은 중복 확인 에이전트가 한다.

## 표 (`uv run python -m eval.retrieval`)
질의 = 티켓 19건 각각의 제목+본문, 자기 자신은 제외한다. 정답이 있는 질의는 12건이다. RRF(k=60)로 합친 갈래는 형태소 OR 겹침, 글자 3-gram, 임베딩 코사인이다.
메모리는 새 프로세스에서 잰다. `app.main`(FastAPI+Kiwi) import → 모델 로드 → 티켓 19건 임베딩 직후가 "정상", 그 뒤 서비스 한도 최대 요청(32개 × 8,000자)을 넣은 직후가 "최대 요청 후", VmHWM이 "최대"다.

| 모델 | Recall@5 | 다른 건 1위 비율 | MRR | RSS 정상(MB) | RSS 최대 요청 후(MB) | 최대 RSS(MB) | 놓친 질의 | 1위 틀린 질의 |
|---|---|---|---|---|---|---|---|---|
| 키워드+3-gram만 (임베딩 없음) | 1.000 | 0.417 | 0.732 | 358 | - | 361 | - | 10,12,13,20,21 |
| sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2 (fastembed 기본, Qdrant 최적화 ONNX) | 1.000 | 0.333 | 0.806 | 985 | 985 | 985 | - | 12,13,20,21 |
| Xenova/paraphrase-multilingual-MiniLM-L12-v2 (int8) | 1.000 | 0.417 | 0.778 | 833 | 882 | 882 | - | 12,13,20,21,24 |
| **Xenova/multilingual-e5-small (int8)** | 1.000 | **0.250** | 0.840 | **834** | **870** | **870** | - | 12,13,21 |
| intfloat/multilingual-e5-small (fp32, 참고용) | 1.000 | 0.250 | 0.847 | 1168 | 1228 | 1233 | - | 12,13,21 |

선택 기준: Recall@5 최대, 같으면 메모리 작은 것. Recall@5가 모두 같고, 메모리가 가장 작은 두 int8 모델 가운데 e5-small이 1위 오류와 MRR 모두 낫다. fp32 e5-small은 품질 차이가 거의 없는데 1GB를 넘는다.

## 메모리 줄이기 실험 (측정 환경: x86_64, 2 vCPU, onnxruntime 1.32, fastembed 0.9.1, kiwipiepy 0.25.1)
| 항목 | 결과 | 적용 |
|---|---|---|
| Kiwi `load_multi_dict=False` (다어절 사전 제외) | Kiwi RSS 514 → 332MB. 평가 결과·형태소 테스트 동일 | ✅ `app/analyze.py` |
| Kiwi `model_type`(`cong-global`/`largest`), `num_workers`, `load_typo_dict=False` | 차이 없음 또는 더 큼. 더 작은 모델(`knlm`/`sbg`)은 기본 패키지에 없음 | ✗ |
| 임베딩 배치 크기 256(fastembed 기본) → **1** | 최대 요청 때 최대 RSS 약 2,000 → 870MB. int8 동적 양자화는 배치 전체로 스케일을 잡아 배치 구성에 따라 벡터가 달라지는데, 1개씩이면 색인·검색 벡터가 항상 같다 | ✅ `EMBED_BATCH=1` |
| ORT `threads=1`, CPU 메모리 아레나 끄기 | 배치 1에서는 차이가 작다(최대 885 → 870MB). shared-cpu-1x가 1 vCPU라 threads=1이 맞다 | ✅ 기본값 (`EMBED_THREADS`, `EMBED_ARENA=1`로 바꿀 수 있음) |
| ORT 그래프 최적화 단계(ALL/BASIC/끄기) | 차이 없음. int8 단어 임베딩 표는 int8 그대로 Gather 후 역양자화 | ✗ |
| `malloc_trim`, `MALLOC_ARENA_MAX=1` | 효과 거의 없음(−16MB) | ✗ |
| **토크나이저**: HF `tokenizers`로 XLM-R `tokenizer.json`(17MB, 어휘 25만 개)을 읽으면 **약 300MB**. 같은 어휘의 `sentencepiece.bpe.model`(5MB)은 약 63MB이고, 평가 글 21개에서 토큰 id가 모두 같음(fairseq 오프셋 +1) | 바꾸면 약 240MB 절감 → 최대 약 630MB 예상. **그래도 512MB는 넘는다** | ✗ 후속 과제(아래) |

### 512MB로 가려면 (기록만)
- 임베딩 프로세스만 약 545MB(Kiwi 없음, 최대 요청 포함), Kiwi+FastAPI만 약 360MB다. 둘을 합치면 512MB 안에 들 수 없다.
- 토크나이저를 sentencepiece로 바꿔도 약 630MB로 예상된다. 768MB 머신은 가능할 수 있지만 측정하지 않았다.
- 결론: **1GB**(shared-cpu-1x 1GB). Free 플랜 사용량 계산도 1GB 기준으로 다시 봐야 한다(auto-stop, 최소 0대 전제).

## 주의
- 데이터가 19건뿐이라 Recall@5는 포화된다. 모델 차이는 "다른 건 1위 비율"과 MRR로 봐야 하고, 질의 1건 차이가 0.083이다. 숫자는 방향만 보여 준다.
- `Xenova/multilingual-e5-small`은 fastembed 기본 목록에 없어 `app/embed.py`의 `CUSTOM_MODELS`로 등록한다(HF `Xenova/multilingual-e5-small`의 `onnx/model_quantized.onnx`, mean pooling, 정규화). 이미지 빌드 때 이 모델을 미리 받아 둬야 한다.
- e5 계열이라 `query:`/`passage:` 접두어가 붙는다. 색인은 passage, 검색 질의는 query로 보내야 한다.
