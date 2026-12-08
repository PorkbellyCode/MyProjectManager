"""유사 티켓 검색 평가: Next.js 검색 셈법을 파이썬으로 흉내 내 모델 후보를 비교한다.

갈래 3개를 RRF(k=60)로 합친다.
  1. 형태소 OR 겹침: Kiwi 토큰이 하나라도 겹치면 후보, 겹친 토큰 수로 순위
  2. 글자 3-gram 유사도: pg_trgm식 3-gram, |질의∩문서| / |질의| (word_similarity 근사)
  3. 임베딩 코사인 (모델을 지정했을 때만)
질의 = 각 티켓의 제목+본문, 자기 자신은 제외. LLM은 쓰지 않는다.

사용법:
  uv run python -m eval.retrieval                 # 기본 후보 전체 비교 (+ 메모리 측정)
  uv run python -m eval.retrieval --model M       # 모델 하나만
  uv run python -m eval.retrieval --no-rss        # 메모리 측정 생략
"""

import argparse
import json
import re
import subprocess
import sys
from pathlib import Path

RRF_K = 60
TOP_K = 5
DATA = Path(__file__).with_name("tickets.json")

# 비교할 임베딩 후보 (fastembed 기본 + CUSTOM_MODELS 등록분)
CANDIDATES = [
    "sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2",
    "Xenova/paraphrase-multilingual-MiniLM-L12-v2",
    "Xenova/multilingual-e5-small",
    "intfloat/multilingual-e5-small",
]


# ---------- 순수 함수 (tests/test_eval.py) ----------


def recall_at_k(ranked: list[str], gold: set[str], k: int) -> float | None:
    """상위 k 안에 든 정답 비율. 정답이 없는 질의는 None(평균에서 제외)."""
    if not gold:
        return None
    return len(set(ranked[:k]) & gold) / len(gold)


def wrong_top1_rate(rankings: list[list[str]], golds: list[set[str]]) -> float:
    """정답이 있는 질의 중 1위가 정답이 아닌(=다른 건이 1위인) 비율."""
    judged = [(r, g) for r, g in zip(rankings, golds) if g]
    if not judged:
        return 0.0
    wrong = sum(1 for r, g in judged if not r or r[0] not in g)
    return wrong / len(judged)


def rrf(rank_lists: list[list[str]], k: int = RRF_K) -> list[str]:
    """역순위 합. 동점은 id 순으로 고정해 결과가 매번 같게 한다."""
    score: dict[str, float] = {}
    for ranks in rank_lists:
        for i, doc in enumerate(ranks):
            score[doc] = score.get(doc, 0.0) + 1.0 / (k + i + 1)
    return sorted(score, key=lambda d: (-score[d], d))


_WORD = re.compile(r"\w+")


def char_trigrams(text: str) -> set[str]:
    """pg_trgm 방식: 소문자화, 단어마다 앞 공백 2개·뒤 공백 1개를 붙여 3글자씩."""
    out: set[str] = set()
    for w in _WORD.findall(text.lower()):
        p = f"  {w} "
        out.update(p[i : i + 3] for i in range(len(p) - 2))
    return out


def _ranked(scores: dict[str, float]) -> list[str]:
    """점수 > 0 인 것만 내림차순 (동점은 id 순)."""
    return sorted((d for d, s in scores.items() if s > 0), key=lambda d: (-scores[d], d))


# ---------- 검색 흉내 ----------


def load_tickets() -> list[dict]:
    return json.loads(DATA.read_text(encoding="utf-8"))


def _text(t: dict) -> str:
    return f"{t['title']}\n{t['body']}"


def rank_all(
    tickets: list[dict],
    qvecs: list[list[float]] | None = None,
    pvecs: list[list[float]] | None = None,
) -> list[list[str]]:
    """각 티켓을 질의로 다른 티켓 순위를 낸다. 임베딩은 질의=query, 문서=passage 벡터."""
    from app.analyze import tokenize

    ids = [t["id"] for t in tickets]
    toks = [set(tokenize(_text(t))) for t in tickets]
    trgs = [char_trigrams(_text(t)) for t in tickets]
    out = []
    for qi in range(len(tickets)):
        others = [j for j in range(len(tickets)) if j != qi]
        kw = {ids[j]: float(len(toks[qi] & toks[j])) for j in others}
        tg = {ids[j]: len(trgs[qi] & trgs[j]) / max(len(trgs[qi]), 1) for j in others}
        branches = [_ranked(kw), _ranked(tg)]
        if qvecs is not None and pvecs is not None:
            cos = {ids[j]: sum(a * b for a, b in zip(qvecs[qi], pvecs[j])) for j in others}
            # 코사인은 음수가 될 수 있어 모두 순위에 넣는다
            branches.append(sorted(cos, key=lambda d: (-cos[d], d)))
        out.append(rrf(branches))
    return out


def evaluate(model: str | None) -> dict:
    tickets = load_tickets()
    q = p = None
    if model:
        from app.embed import embed_with

        # Next.js와 같이 저장 벡터는 passage, 검색 질의는 query로 만든다 (e5만 차이 있음)
        texts = [_text(t) for t in tickets]
        q = embed_with(model, texts, "query")
        p = embed_with(model, texts, "passage")
    rankings = rank_all(tickets, q, p)
    golds = [
        {o["id"] for o in tickets if o["group"] == t["group"] and o["id"] != t["id"]}
        for t in tickets
    ]
    recalls = [r for r in (recall_at_k(rk, g, TOP_K) for rk, g in zip(rankings, golds)) if r is not None]
    misses = [t["id"] for t, rk, g in zip(tickets, rankings, golds) if g and not (set(rk[:TOP_K]) & g)]
    wrong = [t["id"] for t, rk, g in zip(tickets, rankings, golds) if g and (not rk or rk[0] not in g)]
    # MRR: 첫 정답 순위의 역수 평균 (Recall@5가 포화될 때 순위 차이를 보려고)
    rr = [next((1 / (i + 1) for i, d in enumerate(rk) if d in g), 0.0) for rk, g in zip(rankings, golds) if g]
    return {
        "recall": sum(recalls) / len(recalls),
        "mrr": sum(rr) / len(rr),
        "wrong_top1": wrong_top1_rate(rankings, golds),
        "n_queries": len(recalls),
        "misses": misses,
        "wrong_ids": wrong,
    }


# ---------- 메모리 측정 (새 프로세스) ----------


def _rss_probe(model: str | None, kiwi: bool, big: bool) -> None:
    """모델 로드 + 임베딩 1회 후 RSS 출력. 반드시 새 프로세스에서 실행한다."""

    def status() -> dict:
        d = {}
        for line in Path("/proc/self/status").read_text().splitlines():
            if line.startswith(("VmRSS", "VmHWM")):
                k, v = line.split(":")
                d[k] = int(v.split()[0]) // 1024  # MB
        return d

    if kiwi:
        import app.main  # noqa: F401 — 실제 서비스처럼 FastAPI까지 올린다
        from app.analyze import tokenize

        tokenize("메모를 고정했더니 날짜가 바뀌었어요")
    res = {}
    if model:
        from app.embed import embed_with

        embed_with(model, [_text(t) for t in load_tickets()], "passage")
    res["steady"] = status()["VmRSS"]
    if model and big:
        # 서비스 한도 최대 요청(32개 × 8,000자) 후 RSS
        embed_with(model, ["녹음 버튼이 늦게 반응해요 " * 600] * 32, "passage")
        res["after_max"] = status()["VmRSS"]
    res["peak"] = status()["VmHWM"]
    print(json.dumps(res))


def measure_rss(model: str | None, kiwi: bool = True, big: bool = True, env: dict | None = None) -> dict:
    import os

    cmd = [sys.executable, "-m", "eval.retrieval", "--rss-probe", model or "none"]
    if not kiwi:
        cmd.append("--no-kiwi")
    if not big:
        cmd.append("--no-big")
    out = subprocess.run(
        cmd, capture_output=True, text=True, check=True,
        cwd=Path(__file__).parent.parent, env={**os.environ, **(env or {})},
    )
    return json.loads(out.stdout.strip().splitlines()[-1])


def main(argv: list[str] | None = None) -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--model", action="append", help="비교할 임베딩 모델 (여러 번 가능)")
    ap.add_argument("--no-rss", action="store_true")
    ap.add_argument("--rss-probe", help=argparse.SUPPRESS)
    ap.add_argument("--no-kiwi", action="store_true", help=argparse.SUPPRESS)
    ap.add_argument("--no-big", action="store_true", help=argparse.SUPPRESS)
    a = ap.parse_args(argv)

    if a.rss_probe:
        _rss_probe(None if a.rss_probe == "none" else a.rss_probe, not a.no_kiwi, not a.no_big)
        return

    rows = [None] + (a.model or CANDIDATES)
    print("| 모델 | Recall@5 | 다른 건 1위 비율 | MRR | RSS 정상(MB) | RSS 최대 요청 후(MB) | 최대 RSS(MB) | 놓친 질의 | 1위 틀린 질의 |")
    print("|---|---|---|---|---|---|---|---|---|")
    for m in rows:
        r = evaluate(m)
        mem = {} if a.no_rss else measure_rss(m)
        name = m or "키워드+3-gram만 (임베딩 없음)"
        print(
            f"| {name} | {r['recall']:.3f} | {r['wrong_top1']:.3f} | {r['mrr']:.3f} "
            f"| {mem.get('steady', '-')} | {mem.get('after_max', '-')} | {mem.get('peak', '-')} "
            f"| {','.join(r['misses']) or '-'} | {','.join(r['wrong_ids']) or '-'} |",
            flush=True,
        )


if __name__ == "__main__":
    main()
