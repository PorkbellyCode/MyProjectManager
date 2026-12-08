# 유사 티켓 검색 서비스 이미지 (Fly.io 배포용)
FROM python:3.12-slim

# uv 바이너리 (의존성 설치용)
COPY --from=ghcr.io/astral-sh/uv:latest /uv /usr/local/bin/uv

# 모델 캐시를 이미지 안 고정 경로에 둔다 (fastembed가 FASTEMBED_CACHE_PATH를 읽는다)
ENV FASTEMBED_CACHE_PATH=/opt/models \
    UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy \
    PATH="/app/.venv/bin:$PATH" \
    PYTHONUNBUFFERED=1

WORKDIR /app

# 1) 의존성: uv.lock 그대로(frozen), 개발용 의존성 제외. 앱 코드가 바뀌어도 이 층은 재사용된다.
COPY pyproject.toml uv.lock .python-version ./
RUN uv sync --frozen --no-dev --no-install-project

# 2) 앱 코드
COPY app ./app

# 3) 빌드 때 임베딩 모델 다운로드: 앱의 embed 모듈을 그대로 써서 같은 등록 코드로 받는다.
#    Kiwi 모델은 kiwipiepy-model 패키지에 들어 있어 별도 다운로드가 없다(import로 확인).
RUN python -c "from app.embed import get_model; get_model(); import app.analyze; print('model ready')" \
    && useradd --system --uid 10001 --no-create-home app \
    && chown -R app:app /opt/models

# 기동 때 네트워크로 모델을 받지 않는다. 캐시가 없으면 바로 실패해서 빌드 문제를 드러낸다.
ENV HF_HUB_OFFLINE=1

USER app
EXPOSE 8080
# 워커 1개: 메모리(1GB) 때문에 프로세스를 늘리지 않는다
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8080"]
