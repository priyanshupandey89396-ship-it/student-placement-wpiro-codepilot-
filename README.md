# CodePilot: AI code workspace (Groq)

Paste, upload or import code, then **optimize** it, **convert** it to another language, **explain** it, or **review** it.
Results stream in beside your original, with a diff view and downloads in the exact file format.

## Run it

Requires Python 3.10+.

```bash
python -m venv .venv
source .venv/bin/activate        # Windows: .venv\Scripts\activate
pip install -r requirements.txt

cp .env.example .env             # Windows: copy .env.example .env
# edit .env and set GROQ_API_KEY  (free key: https://console.groq.com/keys)

uvicorn backend.main:app --reload
```

Open http://127.0.0.1:8000

## What's in it
- **Three ways in:** paste into an editor, upload files / a folder / a `.zip` (or drop them anywhere), or import from GitHub (single file link, or browse a whole repo and tick files; optional token for private repos).
- **Monaco editor** (the VS Code editor) with syntax highlighting. Falls back to a basic editor if the CDN is unreachable.
- **Streaming results** from Groq, with a Stop button.
- **Result / Diff / Notes** tabs. Notes explain what changed and why.
- **Convert** to C++, C, Java, Python, JavaScript, TypeScript, C#, Go, Rust, Kotlin, Swift, PHP, Ruby, SQL. Optional "Optimize first".
- **Multi-file:** file list, per-file results, "Run on all files".
- **Downloads:** result in original format (`main.optimized.cpp`, or `main.java` after conversion), as `.txt`, the original, or a `.zip` of all results that keeps folder structure.
- Recent runs (saved in your browser only), light/dark theme, resizable panes, `Ctrl/Cmd + Enter` to run, mobile layout.

## Models
`GROQ_MODEL` in `.env` sets the default (`openai/gpt-oss-120b`). The dropdown in the top bar lists the models your key can actually use, fetched live from Groq, so retired models never show up. Groq retired `llama-3.3-70b-versatile` and `llama-3.1-8b-instant` on 2026-08-16.

## Security notes
- The API key lives only on the server. The browser never sees it.
- The server now serves **only the `frontend/` folder**. The previous version served the whole project root, which would have exposed `.env` and the backend source.
- AI calls are rate limited per IP (`RATE_LIMIT_PER_MIN`, default 20). The limiter is in memory, so use a gateway or Redis if you run several workers.
- Code is sent to Groq for processing. Tell users before they paste confidential code.
- User code is never executed.

## Limits
60,000 characters per run, 1 MB per imported file, 40 open files, 20 files per GitHub import. AI output can be wrong: review and test before shipping.
