"""평가 지표·순위 합치기 순수 함수 테스트 (모델 로드 없음)."""

import pytest

from eval.retrieval import char_trigrams, recall_at_k, rrf, wrong_top1_rate


def test_recall_at_k_hit_within_k():
    assert recall_at_k(["a", "b", "c"], {"b"}, 2) == 1.0


def test_recall_at_k_miss_outside_k():
    assert recall_at_k(["a", "b", "c"], {"c"}, 2) == 0.0


def test_recall_at_k_partial():
    # 정답 2개 중 1개만 상위 2에 있음
    assert recall_at_k(["a", "b", "c"], {"a", "c"}, 2) == 0.5


def test_recall_at_k_empty_gold_is_none():
    # 정답이 없는 질의는 평균에서 빼야 하므로 None
    assert recall_at_k(["a"], set(), 5) is None


def test_wrong_top1_rate_counts_only_queries_with_gold():
    rankings = [["x", "a"], ["b", "y"], ["z"]]
    golds = [{"a"}, {"b"}, set()]  # 세 번째는 정답 없음 → 제외
    # 첫 질의는 1위가 다른 건(x), 두 번째는 정답(b) → 1/2
    assert wrong_top1_rate(rankings, golds) == 0.5


def test_wrong_top1_rate_empty_ranking_is_wrong():
    assert wrong_top1_rate([[]], [{"a"}]) == 1.0


def test_wrong_top1_rate_no_gold_queries():
    assert wrong_top1_rate([["a"]], [set()]) == 0.0


def test_rrf_sums_reciprocal_ranks():
    fused = rrf([["a", "b"], ["b", "c"]], k=60)
    assert fused[0] == "b"  # 두 갈래 모두에 등장
    assert set(fused) == {"a", "b", "c"}
    # a(1위 한 번)가 c(2위 한 번)보다 앞
    assert fused.index("a") < fused.index("c")


def test_char_trigrams_pg_trgm_style():
    # pg_trgm처럼 단어마다 앞 공백 2개·뒤 공백 1개로 감싼다
    assert char_trigrams("ab") == {"  a", " ab", "ab "}
    assert char_trigrams("AB, ab") == {"  a", " ab", "ab "}


@pytest.mark.parametrize("k", [1, 5])
def test_recall_at_k_all_hit(k):
    assert recall_at_k(["g"], {"g"}, k) == 1.0
