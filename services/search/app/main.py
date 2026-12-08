"""검색 서비스 진입점 (상태 없음, DB 접근 없음)."""

import os
from typing import Annotated

from fastapi import Depends, FastAPI
from pydantic import BaseModel, Field, StringConstraints

from app.analyze import tokenize
from app.auth import require_token

# 요청 한도 (Task 2의 /embed에서도 재사용)
MAX_TEXTS = 32
MAX_TEXT_CHARS = 8000

Text = Annotated[str, StringConstraints(max_length=MAX_TEXT_CHARS)]

app = FastAPI(title="search-service")


class AnalyzeRequest(BaseModel):
    texts: list[Text] = Field(max_length=MAX_TEXTS)


@app.get("/health")
def health() -> dict:
    # 모델은 Task 2에서 연결. 그 전까지는 env 또는 자리표시자
    return {"ok": True, "model": os.environ.get("EMBED_MODEL", "none")}


@app.post("/analyze", dependencies=[Depends(require_token)])
def analyze(req: AnalyzeRequest) -> dict:
    return {"tokens": [tokenize(t) for t in req.texts]}
