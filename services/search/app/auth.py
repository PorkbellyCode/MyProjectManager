"""Bearer 토큰 인증 의존성. /analyze, /embed 등에서 재사용한다."""

import hmac
import os

from fastapi import Header, HTTPException


def require_token(authorization: str | None = Header(default=None)) -> None:
    expected = os.environ.get("SEARCH_SERVICE_TOKEN", "")
    # 환경변수가 비어 있으면 모든 요청을 거부한다 (전부 허용 금지)
    if not expected:
        raise HTTPException(status_code=401, detail="unauthorized")
    prefix = "Bearer "
    if not authorization or not authorization.startswith(prefix):
        raise HTTPException(status_code=401, detail="unauthorized")
    given = authorization[len(prefix):]
    if not hmac.compare_digest(given.encode(), expected.encode()):
        raise HTTPException(status_code=401, detail="unauthorized")
