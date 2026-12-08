"""다국어 임베딩 (fastembed/ONNX). 모델은 프로세스당 1회만 로드한다."""

import math
import os
from functools import lru_cache
from typing import Literal

Kind = Literal["query", "passage"]

# Task 3 벤치마크(eval/RESULTS.md)로 확정: e5-small int8 양자화, 384차원. EMBED_MODEL env로 교체 가능.
# Kiwi와 함께 최대 RSS 약 870MB → Fly 메모리 1GB 필요 (512MB에는 안 들어감)
DEFAULT_MODEL = "Xenova/multilingual-e5-small"

# fastembed 기본 목록에 없는 모델: HF 저장소의 ONNX 파일을 직접 등록한다.
# 이름 = HF 저장소 이름. (model_file, dim)
CUSTOM_MODELS: dict[str, tuple[str, int]] = {
    # int8 양자화 (약 118MB)
    "Xenova/paraphrase-multilingual-MiniLM-L12-v2": ("onnx/model_quantized.onnx", 384),
    "Xenova/multilingual-e5-small": ("onnx/model_quantized.onnx", 384),
    # 비양자화 fp32 (약 470MB) — 품질 비교용
    "intfloat/multilingual-e5-small": ("onnx/model.onnx", 384),
}


def model_name() -> str:
    return os.environ.get("EMBED_MODEL") or DEFAULT_MODEL


def is_e5(name: str) -> bool:
    """e5 계열 모델만 query:/passage: 접두어가 필요하다."""
    return "e5" in name.lower().split("/")[-1]


def prefixed(text: str, kind: Kind, model: str | None = None) -> str:
    if is_e5(model or model_name()):
        return f"{kind}: {text}"
    return text


# 한 번에 ONNX로 넘기는 텍스트 수. 1로 둔다:
# - 순간 메모리가 가장 작다 (최대 요청 32개 × 8,000자에서도)
# - int8 동적 양자화는 배치 전체(패딩 포함)로 스케일을 잡아 같은 글도 배치 구성에 따라 벡터가 조금 달라진다.
#   1개씩이면 색인 때와 검색 때 벡터가 항상 같다.
EMBED_BATCH = 1

_registered: set[str] = set()


def _register_custom(name: str) -> None:
    """CUSTOM_MODELS에 있는 모델을 fastembed에 한 번만 등록한다."""
    if name not in CUSTOM_MODELS or name in _registered:
        return
    from fastembed import TextEmbedding
    from fastembed.common.model_description import ModelSource, PoolingType

    model_file, dim = CUSTOM_MODELS[name]
    try:
        TextEmbedding.add_custom_model(
            model=name,
            pooling=PoolingType.MEAN,  # MiniLM·e5 모두 mean pooling
            normalization=True,
            sources=ModelSource(hf=name),
            dim=dim,
            model_file=model_file,
        )
    except ValueError:
        pass  # 이미 등록됨
    _registered.add(name)


def _session_kwargs() -> dict:
    """메모리 절감 옵션. EMBED_THREADS(기본 1), EMBED_ARENA=1이면 ORT 메모리 아레나 사용."""
    return {
        "threads": int(os.environ.get("EMBED_THREADS") or 1),
        "enable_cpu_mem_arena": os.environ.get("EMBED_ARENA") == "1",
    }


@lru_cache(maxsize=1)
def _load(name: str):
    from fastembed import TextEmbedding

    _register_custom(name)
    return TextEmbedding(model_name=name, **_session_kwargs())


def get_model():
    return _load(model_name())


def _normalize(vec) -> list[float]:
    v = [float(x) for x in vec]
    norm = math.sqrt(sum(x * x for x in v))
    return [x / norm for x in v] if norm > 0 else v


def embed_with(name: str, texts: list[str], kind: Kind) -> list[list[float]]:
    """지정한 모델로 임베딩 (평가 스크립트에서 모델을 바꿔 가며 쓴다)."""
    model = _load(name)
    # 배치를 작게 나눠 최대 요청(32개 × 8,000자)에서도 순간 메모리가 튀지 않게 한다
    vecs = model.embed([prefixed(t, kind, name) for t in texts], batch_size=EMBED_BATCH)
    return [_normalize(v) for v in vecs]


def embed(texts: list[str], kind: Kind) -> dict:
    name = model_name()
    vectors = embed_with(name, texts, kind)
    dim = len(vectors[0]) if vectors else _load(name).embedding_size
    return {"model": name, "dim": dim, "vectors": vectors}
