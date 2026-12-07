"""CodePilot API: FastAPI backend that streams code transformations from Groq."""
import json
import os
import re
import time
from collections import defaultdict, deque
from pathlib import Path
from typing import Literal, Optional

import httpx
from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

ROOT = Path(__file__).resolve().parent.parent
FRONTEND = ROOT / "frontend"
load_dotenv(ROOT / ".env")

GROQ_BASE = os.getenv("GROQ_BASE_URL", "https://api.groq.com/openai/v1").rstrip("/")
DEFAULT_MODEL = os.getenv("GROQ_MODEL", "openai/gpt-oss-120b")
RATE_LIMIT = int(os.getenv("RATE_LIMIT_PER_MIN", "20"))
MAX_CODE_CHARS = 60_000
MAX_GH_FILE_BYTES = 1_000_000

app = FastAPI(title="CodePilot API", version="2.0.0")

# ---------------------------------------------------------------- helpers
EXT = {
    "C++": "cpp", "Python": "py", "Java": "java", "JavaScript": "js", "TypeScript": "ts",
    "C": "c", "C#": "cs", "Go": "go", "Rust": "rs", "PHP": "php", "Ruby": "rb",
    "Kotlin": "kt", "Swift": "swift", "SQL": "sql", "Dart": "dart", "Scala": "scala",
}

_hits: dict[str, deque] = defaultdict(deque)


def check_rate_limit(request: Request) -> None:
    """Simple in-memory sliding window. Use Redis or a gateway if you run several workers."""
    ip = request.client.host if request.client else "unknown"
    now = time.time()
    q = _hits[ip]
    while q and now - q[0] > 60:
        q.popleft()
    if len(q) >= RATE_LIMIT:
        raise HTTPException(429, f"Too many requests. Limit is {RATE_LIMIT} per minute, try again shortly.")
    q.append(now)


def safe_name(name: str) -> str:
    name = Path(name.replace("\\", "/")).name
    return re.sub(r"[^\w.\-+ ]", "_", name) or "main.txt"


def output_name(filename: str, action: str, target: str, keep_name: bool) -> str:
    p = Path(safe_name(filename))
    stem = p.stem or "output"
    if action == "convert":
        return f"{stem}.{EXT.get(target, 'txt')}"
    return f"{stem}{'' if keep_name else '.optimized'}{p.suffix or '.txt'}"


TASKS = {
    "optimize": (
        "Optimize the supplied code. Preserve observable behavior and public interfaces. Improve "
        "algorithmic efficiency where justified, readability, maintainability, naming and error handling. "
        "Fix real bugs you are certain about. Follow the language's idioms. Add short comments only where "
        "they help. Do not invent dependencies."
    ),
    "convert": (
        "Translate the supplied code into {target}. Preserve behavior and edge cases. Write idiomatic "
        "{target}, not a line-by-line transliteration. Include required imports and a runnable entry point "
        "where appropriate. Use the closest standard-library equivalents."
    ),
    "explain": (
        "Explain the supplied code for a developer who has not seen it: purpose, control flow, key data "
        "structures, and time and space complexity where determinable. Do not rewrite the code."
    ),
    "review": (
        "Review the supplied code for correctness, bugs, security issues, performance, edge cases and "
        "maintainability. Order findings by severity, say why each matters and how to fix it. Do not "
        "invent issues; say so if the code is sound."
    ),
}

SYSTEM = """You are CodePilot, a meticulous senior software engineer.
Reply in EXACTLY this plain-text format and nothing else (no preamble, no closing remarks):

<<<CODE>>>
the complete resulting source code, raw, with NO markdown fences
<<<NOTES>>>
concise markdown: short bullets, each starting with a bold label such as **Performance**, **Readability**, **Bug fix**, **Not 1:1** or **Risk**

Rules:
- For explain and review tasks, OMIT the <<<CODE>>> section and output only <<<NOTES>>>.
- Never claim the code was run or tested.
- If something cannot be translated one-to-one, say so in the notes.
- Keep notes under 220 words unless the task is explain or review."""


class TransformRequest(BaseModel):
    code: str = Field(min_length=1, max_length=MAX_CODE_CHARS)
    filename: str = "main.txt"
    source_language: str = "auto"
    action: Literal["optimize", "convert", "explain", "review"]
    target_language: str = "Java"
    optimize_first: bool = False
    model: Optional[str] = None


class GitHubUrl(BaseModel):
    url: str
    token: Optional[str] = None


class GitHubFile(BaseModel):
    owner: str
    repo: str
    ref: str
    path: str
    token: Optional[str] = None


def gh_headers(token: Optional[str], raw: bool = False) -> dict:
    h = {"Accept": "application/vnd.github.raw" if raw else "application/vnd.github+json",
         "User-Agent": "codepilot"}
    tok = token or os.getenv("GITHUB_TOKEN")
    if tok:
        h["Authorization"] = f"Bearer {tok}"
    return h


def gh_error(r: httpx.Response, has_token: bool) -> HTTPException:
    if r.status_code == 404:
        hint = "" if has_token else " If it is private, add a GitHub token."
        return HTTPException(404, f"Repository or file not found.{hint}")
    if r.status_code in (403, 429):
        return HTTPException(429, "GitHub rate limit reached. Add a GitHub token or try again later.")
    if r.status_code == 401:
        return HTTPException(401, "GitHub rejected that token.")
    return HTTPException(502, f"GitHub returned {r.status_code}.")


# ---------------------------------------------------------------- routes
@app.get("/api/health")
async def health():
    return {"status": "ok", "ai_configured": bool(os.getenv("GROQ_API_KEY")),
            "provider": "groq", "default_model": DEFAULT_MODEL}


@app.get("/api/models")
async def models():
    """Lists chat models available to the key so the UI never offers a retired model."""
    key = os.getenv("GROQ_API_KEY")
    fallback = {"default": DEFAULT_MODEL, "models": [DEFAULT_MODEL], "live": False}
    if not key:
        return fallback
    try:
        async with httpx.AsyncClient(timeout=10) as c:
            r = await c.get(f"{GROQ_BASE}/models", headers={"Authorization": f"Bearer {key}"})
        if r.status_code != 200:
            return fallback
        skip = ("whisper", "tts", "guard", "orpheus", "compound", "embed", "safeguard")
        ids = sorted(m["id"] for m in r.json().get("data", [])
                     if m.get("active", True) and not any(s in m["id"] for s in skip))
        if DEFAULT_MODEL not in ids:
            ids.insert(0, DEFAULT_MODEL)
        return {"default": DEFAULT_MODEL, "models": ids, "live": True}
    except httpx.HTTPError:
        return fallback


@app.post("/api/github/import")
async def github_import(req: GitHubUrl):
    """Import one file from a github.com/.../blob/... or raw.githubusercontent.com URL."""
    url = req.url.strip()
    m = re.match(r"https?://github\.com/([^/]+)/([^/]+)/blob/([^/]+)/(.+?)(?:\?.*)?$", url)
    raw = re.match(r"https?://raw\.githubusercontent\.com/([^/]+)/([^/]+)/([^/]+)/(.+?)(?:\?.*)?$", url)
    hit = m or raw
    if not hit:
        raise HTTPException(400, "Use a file URL like github.com/owner/repo/blob/main/path/file.py")
    owner, repo, ref, path = hit.groups()
    return await fetch_gh_file(GitHubFile(owner=owner, repo=repo, ref=ref, path=path, token=req.token))


@app.post("/api/github/tree")
async def github_tree(req: GitHubUrl):
    """List importable files in a repo (optionally a branch or subfolder)."""
    m = re.match(r"https?://github\.com/([^/\s]+)/([^/\s#?]+?)(?:\.git)?(?:/tree/([^/\s]+)(?:/(.*?))?)?/?$",
                 req.url.strip())
    if not m:
        raise HTTPException(400, "Use a repository URL like github.com/owner/repo")
    owner, repo, ref, sub = m.groups()
    sub = (sub or "").strip("/")
    has_token = bool(req.token or os.getenv("GITHUB_TOKEN"))
    try:
        async with httpx.AsyncClient(timeout=20, follow_redirects=True) as c:
            if not ref:
                info = await c.get(f"https://api.github.com/repos/{owner}/{repo}", headers=gh_headers(req.token))
                if info.status_code != 200:
                    raise gh_error(info, has_token)
                ref = info.json().get("default_branch", "main")
            r = await c.get(f"https://api.github.com/repos/{owner}/{repo}/git/trees/{ref}?recursive=1",
                            headers=gh_headers(req.token))
        if r.status_code != 200:
            raise gh_error(r, has_token)
    except httpx.HTTPError:
        raise HTTPException(502, "Could not reach GitHub. Try again.")
    skip_dirs = ("node_modules/", ".git/", "dist/", "build/", "vendor/", "__pycache__/", ".next/")
    skip_ext = (".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".pdf", ".zip", ".gz", ".woff", ".woff2",
                ".ttf", ".mp4", ".mp3", ".lock", ".exe", ".dll", ".so", ".jar", ".class", ".svg", ".min.js")
    files = []
    for node in r.json().get("tree", []):
        p = node.get("path", "")
        if node.get("type") != "blob" or (sub and not p.startswith(sub + "/")):
            continue
        if any(d in "/" + p for d in ("/" + s for s in skip_dirs)) or p.lower().endswith(skip_ext):
            continue
        if node.get("size", 0) > MAX_GH_FILE_BYTES:
            continue
        files.append({"path": p, "size": node.get("size", 0)})
    return {"owner": owner, "repo": repo, "ref": ref, "files": files[:600],
            "truncated": len(files) > 600 or bool(r.json().get("truncated"))}


@app.post("/api/github/file")
async def github_file(req: GitHubFile):
    return await fetch_gh_file(req)


async def fetch_gh_file(req: GitHubFile) -> dict:
    has_token = bool(req.token or os.getenv("GITHUB_TOKEN"))
    try:
        async with httpx.AsyncClient(timeout=20, follow_redirects=True) as c:
            if has_token:
                r = await c.get(f"https://api.github.com/repos/{req.owner}/{req.repo}/contents/{req.path}",
                                params={"ref": req.ref}, headers=gh_headers(req.token, raw=True))
            else:
                r = await c.get(f"https://raw.githubusercontent.com/{req.owner}/{req.repo}/{req.ref}/{req.path}")
    except httpx.HTTPError:
        raise HTTPException(502, "Could not reach GitHub. Try again.")
    if r.status_code != 200:
        raise gh_error(r, has_token)
    if len(r.content) > MAX_GH_FILE_BYTES:
        raise HTTPException(413, "That file is larger than 1 MB.")
    try:
        text = r.content.decode("utf-8")
    except UnicodeDecodeError:
        raise HTTPException(415, "That looks like a binary file, so it can't be imported.")
    return {"filename": req.path.split("/")[-1], "path": req.path, "content": text}


@app.post("/api/transform/stream")
async def transform_stream(req: TransformRequest, request: Request):
    check_rate_limit(request)
    key = os.getenv("GROQ_API_KEY")
    if not key:
        raise HTTPException(503, "Groq is not configured. Add GROQ_API_KEY to your .env file and restart.")

    model = req.model or DEFAULT_MODEL
    task = TASKS[req.action].format(target=req.target_language)
    if req.action == "convert" and req.optimize_first:
        task = ("First optimize the code for performance and clarity while keeping behavior, then " + task[0].lower() + task[1:])
    user = (f"Task: {task}\nSource language: {req.source_language}\nFilename: {req.filename}\n"
            f"Action: {req.action}\n\nSOURCE CODE:\n{req.code}")
    payload = {
        "model": model,
        "stream": True,
        "temperature": 0.2,
        "max_tokens": 8000,
        "messages": [{"role": "system", "content": SYSTEM}, {"role": "user", "content": user}],
    }
    if model.startswith("openai/gpt-oss"):
        payload["reasoning_effort"] = "low"  # faster, and keeps the token budget for the code itself

    meta = {"filename": output_name(req.filename, req.action, req.target_language, False),
            "action": req.action, "model": model}

    def sse(obj: dict) -> str:
        return f"data: {json.dumps(obj)}\n\n"

    async def gen():
        yield sse({"meta": meta})
        try:
            async with httpx.AsyncClient(timeout=httpx.Timeout(120, connect=15)) as client:
                async with client.stream("POST", f"{GROQ_BASE}/chat/completions",
                                         headers={"Authorization": f"Bearer {key}"}, json=payload) as r:
                    if r.status_code >= 400:
                        body = (await r.aread()).decode("utf-8", "ignore")
                        yield sse({"error": upstream_message(r.status_code, body, model, r.headers)})
                        return
                    truncated = False
                    async for line in r.aiter_lines():
                        if not line.startswith("data:"):
                            continue
                        data = line[5:].strip()
                        if data == "[DONE]":
                            break
                        try:
                            choice = json.loads(data)["choices"][0]
                        except (ValueError, KeyError, IndexError):
                            continue
                        piece = (choice.get("delta") or {}).get("content")
                        if piece:
                            yield sse({"t": piece})
                        if choice.get("finish_reason") == "length":
                            truncated = True
                    yield sse({"done": True, "truncated": truncated})
        except httpx.TimeoutException:
            yield sse({"error": "Groq took too long to respond. Try a smaller file or a faster model."})
        except httpx.HTTPError:
            yield sse({"error": "Could not reach Groq. Check your internet connection."})

    return StreamingResponse(gen(), media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


def upstream_message(status: int, body: str, model: str, headers) -> str:
    try:
        detail = json.loads(body).get("error", {}).get("message", "")
    except ValueError:
        detail = body[:200]
    if status == 401:
        return "Groq rejected your API key. Check GROQ_API_KEY in .env."
    if status == 429:
        wait = headers.get("retry-after")
        return f"Groq rate limit reached{f'. Retry in {wait}s' if wait else ''}. Try a smaller file or another model."
    if status in (400, 404) and ("model" in detail.lower()):
        return f"Model '{model}' isn't available for your key. Pick another model from the dropdown. ({detail[:140]})"
    if status == 413:
        return "That request is too large for this model. Try a smaller file."
    return f"Groq error {status}: {detail[:240]}"


@app.exception_handler(HTTPException)
async def http_exc(_: Request, exc: HTTPException):
    return JSONResponse({"detail": exc.detail}, status_code=exc.status_code)


# Serve ONLY the frontend folder. (The old version served the project root, which exposed .env and the backend source.)
app.mount("/", StaticFiles(directory=FRONTEND, html=True), name="frontend")
