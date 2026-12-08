"""다국어 임베딩 (fastembed/ONNX). 모델은 프로세스당 1회만 로드한다."""

import math
import os
from functools import lru_cache
from typing import Literal

Kind = Literal["query", "passage"]

# Task 3 벤치마크 결과로 기본값 확정 예정. EMBED_MODEL env로 교체 가능
DEFAULT_MODEL = "sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2"


def model_name() -> str:
    return os.environ.get("EMBED_MODEL") or DEFAULT_MODEL


def is_e5(name: str) -> bool:
    """e5 계열 모델만 query:/passage: 접두어가 필요하다."""
    return "e5" in name.lower().split("/")[-1]


def prefixed(text: str, kind: Kind, model: str | None = None) -> str:
    if is_e5(model or model_name()):
        return f"{kind}: {text}"
    return text


@lru_cache(maxsize=1)
def _load(name: str):
    from fastembed import TextEmbedding

    return TextEmbedding(model_name=name)


def get_model():
    return _load(model_name())


def _normalize(vec) -> list[float]:
    v = [float(x) for x in vec]
    norm = math.sqrt(sum(x * x for x in v))
    return [x / norm for x in v] if norm > 0 else v


def embed(texts: list[str], kind: Kind) -> dict:
    name = model_name()
    model = _load(name)
    vectors = [_normalize(v) for v in model.embed([prefixed(t, kind, name) for t in texts])]
    dim = len(vectors[0]) if vectors else model.embedding_size
    return {"model": name, "dim": dim, "vectors": vectors}
