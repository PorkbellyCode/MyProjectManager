import math

import pytest

from app.embed import CUSTOM_MODELS, DEFAULT_MODEL, is_e5, prefixed


def _cos(a, b):
    return sum(x * y for x, y in zip(a, b))  # 정규화된 벡터이므로 내적 = 코사인


def test_prefixed_e5():
    assert prefixed("x", "query", "intfloat/multilingual-e5-large") == "query: x"
    assert prefixed("x", "passage", "intfloat/multilingual-e5-large") == "passage: x"


def test_prefixed_non_e5_unchanged():
    m = "sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2"
    assert prefixed("x", "query", m) == "x"


def test_is_e5():
    assert is_e5("intfloat/multilingual-e5-small")
    assert not is_e5("sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2")


def test_embed_requires_token(client):
    r = client.post("/embed", json={"texts": ["a"], "kind": "query"})
    assert r.status_code == 401


def test_embed_rejected_when_env_unset(client, monkeypatch, auth):
    monkeypatch.delenv("SEARCH_SERVICE_TOKEN")
    r = client.post("/embed", json={"texts": ["a"], "kind": "query"}, headers=auth)
    assert r.status_code == 401


def test_embed_invalid_kind(client, auth):
    r = client.post("/embed", json={"texts": ["a"], "kind": "doc"}, headers=auth)
    assert r.status_code == 422


def test_embed_too_many_texts(client, auth):
    r = client.post("/embed", json={"texts": ["a"] * 33, "kind": "query"}, headers=auth)
    assert r.status_code == 422


def test_embed_text_too_long(client, auth):
    r = client.post("/embed", json={"texts": ["a" * 8001], "kind": "query"}, headers=auth)
    assert r.status_code == 422


@pytest.fixture(scope="module")
def embedded():
    """모델 로드가 느리므로 한 번의 호출 결과를 여러 테스트가 공유한다."""
    import os

    from fastapi.testclient import TestClient

    os.environ["SEARCH_SERVICE_TOKEN"] = "test-token"
    from app.main import app

    c = TestClient(app)
    texts = ["녹음이 늦게 시작돼요", "녹음 앞부분이 잘려요", "README가 기본 문서예요"]
    r = c.post(
        "/embed",
        json={"texts": texts, "kind": "passage"},
        headers={"Authorization": "Bearer test-token"},
    )
    assert r.status_code == 200
    return r.json()


def test_embed_shape_and_normalized(embedded):
    vecs = embedded["vectors"]
    assert len(vecs) == 3
    assert embedded["dim"] == len(vecs[0])
    for v in vecs:
        assert abs(math.sqrt(sum(x * x for x in v)) - 1) < 1e-3


def test_embed_semantic_similarity(embedded):
    a, b, c = embedded["vectors"]
    assert _cos(a, b) > _cos(a, c)


def test_health_reports_active_model(client, embedded):
    r = client.get("/health")
    assert r.json()["model"] == embedded["model"] != "none"


def test_embed_boundary_ok(client, auth):
    r = client.post("/embed", json={"texts": ["a" * 8000] * 32, "kind": "passage"}, headers=auth)
    assert r.status_code == 200 and len(r.json()["vectors"]) == 32


def test_default_model_is_registered_e5():
    # 기본 모델은 fastembed 기본 목록에 없어 직접 등록하는 int8 e5-small이다
    assert DEFAULT_MODEL in CUSTOM_MODELS
    assert is_e5(DEFAULT_MODEL)
    assert prefixed("x", "query", DEFAULT_MODEL) == "query: x"


def test_embed_dim_matches_registry(embedded):
    if embedded["model"] in CUSTOM_MODELS:
        assert embedded["dim"] == CUSTOM_MODELS[embedded["model"]][1]


def test_embed_batch_equals_separate_calls(client, auth):
    # 배치 1 결정의 회귀 테스트: 한 번에 보내든 따로 보내든 벡터가 같아야 색인·검색이 일치한다
    a, b = "어제 메모를 고정했더니 날짜가 바뀌었어요", "녹음이 늦게 시작돼서 앞부분이 잘려요 " * 20

    def vecs(texts):
        r = client.post("/embed", json={"texts": texts, "kind": "passage"}, headers=auth)
        assert r.status_code == 200
        return r.json()["vectors"]

    together = vecs([a, b])
    separate = vecs([a]) + vecs([b])
    for x, y in zip(together, separate):
        assert max(abs(p - q) for p, q in zip(x, y)) < 1e-5
