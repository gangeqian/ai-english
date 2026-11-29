import os
import json
import re
import secrets
from collections import deque
from pathlib import Path
from time import monotonic

import httpx
from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException, Request, Response
from fastapi.responses import HTMLResponse
from fastapi.staticfiles import StaticFiles

root = Path(__file__).parent
version = (root / "VERSION").read_text(encoding="utf-8").strip()
load_dotenv(root / ".env")
app = FastAPI(openapi_url=None, version=version)
attempts = deque()


def model():
    return os.getenv("QWEN_REALTIME_MODEL") or "qwen3.8-omni-flash-realtime"


def upstream_host():
    workspace = os.getenv("DASHSCOPE_WORKSPACE_ID", "")
    host = os.getenv("DASHSCOPE_API_HOST") or f"{workspace}.cn-beijing.maas.aliyuncs.com"
    return host if re.fullmatch(r"[\w-]+\.(cn-beijing|ap-southeast-1)\.maas\.aliyuncs\.com", host, re.ASCII) else None


@app.get("/health")
def health():
    return {"status": "ok"}


@app.get("/api/config")
def config():
    settings = json.loads((root / "configs/tutors.json").read_text(encoding="utf-8"))
    prices = json.loads((root / "configs/pricing.json").read_text(encoding="utf-8"))
    return {**settings, "version": version, "model": model(), "pricing": prices.get(model()),
            "maxSeconds": max(1, int(os.getenv("MAX_SESSION_SECONDS") or "600")),
            "requiresToken": bool(os.getenv("APP_ACCESS_TOKEN")),
            "configured": bool(os.getenv("DASHSCOPE_API_KEY") and upstream_host())}


async def forward_offer(host, key, offer):
    async with httpx.AsyncClient(timeout=15, trust_env=False) as client:
        return await client.post(f"https://{host}/api/v1/webrtc/realtime",
                                 params={"model": model()}, content=offer,
                                 headers={"Authorization": f"Bearer {key}", "Content-Type": "application/sdp"})


@app.post("/api/realtime/sdp")
async def exchange(request: Request):
    token = os.getenv("APP_ACCESS_TOKEN")
    if token:
        if not secrets.compare_digest(request.headers.get("authorization", "").encode(), f"Bearer {token}".encode()):
            raise HTTPException(401, "访问口令错误")
    elif (not request.client or request.client.host not in {"127.0.0.1", "::1"}
          or request.url.hostname not in {"127.0.0.1", "localhost", "::1"}):
        raise HTTPException(403, "仅允许本机访问，远程访问需要 APP_ACCESS_TOKEN")
    if request.headers.get("sec-fetch-site") not in {None, "same-origin", "none"}:
        raise HTTPException(403, "仅允许同源请求")
    if request.headers.get("content-type", "").split(";")[0].strip() != "application/sdp":
        raise HTTPException(415, "需要 application/sdp")
    host, key = upstream_host(), os.getenv("DASHSCOPE_API_KEY")
    if not host or not key:
        raise HTTPException(503, "请配置百炼 API Key 和 Workspace ID 或 API Host")
    now = monotonic()
    while attempts and attempts[0] < now - 60:
        attempts.popleft()
    if len(attempts) >= 15:
        raise HTTPException(429, "建连过于频繁，请稍后重试")
    attempts.append(now)
    body = bytearray()
    async for chunk in request.stream():
        if len(body) + len(chunk) > 65536:
            raise HTTPException(413, "SDP 超出大小限制")
        body.extend(chunk)
    if not body.startswith(b"v=0") or not re.search(rb"^m=audio ", body, re.M):
        raise HTTPException(400, "需要包含音频媒体段的 Offer SDP")
    try:
        answer = await forward_offer(host, key, bytes(body))
    except httpx.TimeoutException:
        raise HTTPException(504, "百炼 SDP 交换超时") from None
    except httpx.RequestError:
        raise HTTPException(502, "无法连接百炼") from None
    if answer.status_code != 200:
        hint = {401: "检查 API Key", 403: "检查模型权限和业务空间", 429: "检查限流和额度"}
        raise HTTPException(502, f"百炼拒绝建连（HTTP {answer.status_code}），{hint.get(answer.status_code, '检查模型、地域和业务空间')}")
    if not answer.content.startswith(b"v=0"):
        raise HTTPException(502, "百炼未返回有效的 Answer SDP")
    return Response(answer.content, media_type="application/sdp", headers={"Cache-Control": "no-store"})


@app.get("/", response_class=HTMLResponse)
@app.get("/index.html", response_class=HTMLResponse)
def index():
    html = (root / "static/index.html").read_text(encoding="utf-8")
    return HTMLResponse(html.replace("__APP_VERSION__", version), headers={"Cache-Control": "no-cache"})


app.mount("/", StaticFiles(directory=root / "static"), name="static")

if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host=os.getenv("HOST") or "127.0.0.1",
                port=int(os.getenv("PORT") or "8000"), proxy_headers=False)
