from app.analyze import tokenize


def test_tokenize_content_words_only():
    toks = tokenize("날짜가 오늘로 바뀌었어요")
    assert "날짜" in toks and "오늘" in toks and "바뀌" in toks
    assert "가" not in toks and "로" not in toks


def test_tokenize_strips_particles():
    assert tokenize("날짜를") == ["날짜"]
    assert tokenize("날짜가") == ["날짜"]


def test_tokenize_lowercases_latin():
    assert "readme" in tokenize("README가 기본")


def test_analyze_requires_token(client):
    assert client.post("/analyze", json={"texts": ["a"]}).status_code == 401


def test_analyze_wrong_token(client):
    r = client.post("/analyze", json={"texts": ["a"]}, headers={"Authorization": "Bearer nope"})
    assert r.status_code == 401


def test_analyze_rejected_when_env_unset(client, monkeypatch, auth):
    monkeypatch.delenv("SEARCH_SERVICE_TOKEN")
    assert client.post("/analyze", json={"texts": ["a"]}, headers=auth).status_code == 401


def test_analyze_ok_in_order(client, auth):
    r = client.post("/analyze", json={"texts": ["날짜를", "README가 기본"]}, headers=auth)
    assert r.status_code == 200
    tokens = r.json()["tokens"]
    assert tokens[0] == ["날짜"]
    assert "readme" in tokens[1]


def test_analyze_too_many_texts(client, auth):
    r = client.post("/analyze", json={"texts": ["a"] * 33}, headers=auth)
    assert r.status_code == 422


def test_analyze_text_too_long(client, auth):
    r = client.post("/analyze", json={"texts": ["a" * 8001]}, headers=auth)
    assert r.status_code == 422


def test_health_no_auth(client):
    r = client.get("/health")
    assert r.status_code == 200 and r.json()["ok"] is True


def test_analyze_boundary_ok(client, auth):
    r = client.post("/analyze", json={"texts": ["a" * 8000] * 32}, headers=auth)
    assert r.status_code == 200 and len(r.json()["tokens"]) == 32
