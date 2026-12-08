"""한국어 형태소 분석: Kiwi로 내용어(명사·어간 등)만 추출한다."""

from kiwipiepy import Kiwi

# 유지할 품사: 일반/고유/의존명사, 수사, 동사·형용사 어간, 외국어, 숫자, 어근
KEEP_TAGS = {"NNG", "NNP", "NNB", "NR", "VV", "VA", "SL", "SN", "XR"}

# Kiwi 인스턴스는 모듈 import 시 1회만 생성한다 (모델 로딩 비용이 큼).
# 다어절 사전(multi.dict)을 빼면 RSS가 약 510MB → 330MB로 준다. 평가 결과는 같다(eval/RESULTS.md).
_kiwi = Kiwi(load_multi_dict=False)


def tokenize(text: str) -> list[str]:
    """등장 순서대로 토큰을 반환한다 (중복 허용). SL은 소문자로 변환."""
    out: list[str] = []
    for tok in _kiwi.tokenize(text):
        if tok.tag not in KEEP_TAGS:
            continue
        out.append(tok.form.lower() if tok.tag == "SL" else tok.form)
    return out
