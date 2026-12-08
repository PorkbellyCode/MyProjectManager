"""검색 서비스 진입점 (상태 없음, DB 접근 없음)."""

from contextlib import asynccontextmanager
from typing import Annotated

from fastapi import Depends, FastAPI
from pydantic import BaseModel, Field, StringConstraints

from app.analyze import tokenize
from app.auth import require_token
from app.embed import Kind, get_model, model_name
from app.embed import embed as embed_texts

# 요청 한도 (Task 2의 /embed에서도 재사용)
MAX_TEXTS = 32
MAX_TEXT_CHARS = 8000

Text = Annotated[str, StringConstraints(max_length=MAX_TEXT_CHARS)]



@asynccontextmanager
async def lifespan(_: FastAPI):
    # 기동 시 모델을 1회 로드해 첫 요청 지연을 없앤다
    get_model()
    yield


app = FastAPI(title="search-service", lifespan=lifespan)


class AnalyzeRequest(BaseModel):
    texts: list[Text] = Field(max_length=MAX_TEXTS)


class EmbedRequest(BaseModel):
    texts: list[Text] = Field(max_length=MAX_TEXTS)
    kind: Kind


@app.get("/health")
def health() -> dict:
    # 활성 모델 이름만 반환 (모델 로드를 유발하지 않는다)
    return {"ok": True, "model": model_name()}


@app.post("/analyze", dependencies=[Depends(require_token)])
def analyze(req: AnalyzeRequest) -> dict:
    return {"tokens": [tokenize(t) for t in req.texts]}


@app.post("/embed", dependencies=[Depends(require_token)])
def embed(req: EmbedRequest) -> dict:
    return embed_texts(req.texts, req.kind)
