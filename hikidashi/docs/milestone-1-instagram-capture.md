# Milestone 1: Instagram Reel Capture Integration

## Existing Architecture Summary (`spanthetree/hikidashi` v0.29.0)

- **Backend**: Python 3.12+, FastAPI (`app/api/main.py`), Uvicorn, SQLite WAL with FTS5 (`item_fts`, `recipe_fts`) and optional `sqlite-vec` vectors (`app/schema.sql`, `app/db.py`). Core database/import/library modules are stdlib-only.
- **Ingestion**:
  - Instagram export ZIP (`POST /api/import`, `app/importer/service.py`)
  - Single-link capture (`POST /api/items`, `app/importer/service.py:add_link`)
  - PWA Web Share Target (`frontend/static/manifest.webmanifest` -> `GET /share`, `frontend/src/routes/share/+page.svelte`)
  - Desktop Add by link (`frontend/src/lib/components/AddLink.svelte` inside `ImportDialog.svelte`)
- **Processing Pipeline** (`app/jobs/queue.py`): Lease-based async queue over 6 idempotent stages:
  1. `enrich` (`yt-dlp` metadata, thumbnail, mp4)
  2. `asr` (`ffmpeg` -> `faster-whisper`, timestamped segments, language)
  3. `ocr` (`ffmpeg` frames + cover -> `tesseract` TSV)
  4. `tag` (local Ollama JSON summary, category, confidence, keywords, game)
  5. `recipe` (local Ollama recipe extraction)
  6. `embed` (`fastembed` ONNX embeddings + `phash` repost detection)
- **Frontend**: SvelteKit 3 + Svelte 5 static SPA (`frontend/`), built to `app/web/`.

## Features Reused

- SQLite database schema (`item`, `user_item`, `collection`, `tag`, `item_tag`, `item_fts`, `job_lease`, `job_attempt`, `job_worker`).
- `app/importer/service.py:add_link` deduplication by shortcode.
- Existing `manifest.webmanifest` Web Share Target declaration and Service Worker shell caching.
- Existing `yt-dlp`, `ffmpeg`, `faster-whisper`, `tesseract`, and local Ollama integrations (zero paid APIs).
- Existing `DetailSheet` video player with clickable timestamped transcript seeking.

## Changes Implemented in Milestone 1

| File | Change |
| --- | --- |
| `app/filelock.py` | New portable file locking helper (`fcntl` on POSIX, `msvcrt` on Windows). |
| `app/db.py` | Replaced hard `fcntl` import with `app.filelock`; added idempotent migrations for `published_at`, `ocr_observations`, `analysis_json`, `entities_json`, `processing_stage`, `audio_path`. |
| `app/schema.sql` | Mirrored new `item` columns and added `item_user_tag` table for multiple manual tags per user/reel. |
| `app/cli.py`, `app/places/service.py` | Replaced hard `fcntl` imports with `app.filelock` for native Windows compatibility. |
| `app/importer/shortcode.py` | Extended URL parsing for `instagr.am`, `/share/reel/`, `/share/p/`, `/share/<code>`, and added `extract_url()`. |
| `app/enrich/entities.py` | New deterministic, zero-cost entity extractor grounded strictly in caption, transcript, OCR, and optional local analysis. |
| `app/ocr/reader.py` | Added `read_video_observations()` capturing frame thumbnails, timestamps, optional Tesseract OCR text, and extracted URLs. |
| `app/api/main.py` | Added `POST /api/items/{sc}/media` (manual video upload fallback), extended `POST /api/items/{sc}/retry` for any stage, added `POST/DELETE` endpoints for multi-tag and collections, and enriched `GET /api/items/{sc}` with observations, analysis, entities, `user_tags`, `processing_stage`, `media_note`, `published_at`, and `asr_language`. |
| `frontend/src/lib/share.ts` | Added offline share capture queue helpers (`loadOfflineQueue`, `enqueueOfflineShare`, `removeOfflineShare`). |
| `frontend/src/lib/components/AddLink.svelte` | Changed `type="url"` to `type="text"` so pasted share messages containing Instagram links are accepted. |
| `scripts/hikidashi.ps1` | Added Windows PowerShell helper script for dependency checks and server startup. |

## Required Windows Dependencies

- Python 3.12+ with [`uv`](https://docs.astral.sh/uv/)
- FFmpeg & FFprobe (on `PATH`, e.g. `winget install Gyan.FFmpeg`)
- Node.js 22.17+ (to build the SvelteKit frontend)
- Optional local extractors:
  - Tesseract OCR (`winget install UB-Mannheim.TesseractOCR`)
  - `faster-whisper` (installed via `uv sync --extra worker`; CPU supported)
  - Ollama (`winget install Ollama.Ollama`) for local summaries & tags

## Exact Windows Startup Commands

```powershell
cd hikidashi
.\scripts\hikidashi.ps1 check
uv sync --extra server --extra worker
.\scripts\hikidashi.ps1 start
```

In a second terminal, start the local background worker:

```powershell
cd hikidashi
uv run python -m app.jobs
```

## Android Installation & Share Sheet Setup

1. Serve Hikidashi over HTTPS on your local network or private tunnel (e.g., Tailscale Serve or Caddy with a local cert). Browsers require HTTPS to install PWAs and expose the Web Share Target.
2. Open Hikidashi in Chrome on Android and tap **Install app** / **Add to Home screen**.
3. Open any reel in Instagram -> tap **Share** -> select **Hikidashi**.
4. Hikidashi receives the payload at `/share`, normalizes the URL, deduplicates by shortcode, and begins background processing.

## Supported & Unsupported Instagram Scenarios

- **Supported**:
  - Sharing public/accessible Reel URLs from Android Instagram Share Sheet
  - Pasting bare URLs or full share messages (`instagram.com/reel/...`, `reels/...`, `p/...`, `tv/...`, `instagr.am/...`, `/share/reel/...`)
  - Duplicate detection (re-sharing returns existing reel without duplicating)
  - Local video upload fallback when Instagram blocks automated download
  - Real FFmpeg audio extraction, metadata probing, and frame thumbnail extraction
- **Not Supported (by design in Milestone 1)**:
  - Detecting native Instagram **Save** button presses automatically
  - Logging into Instagram or storing passwords/session cookies
  - Fabricating transcripts, summaries, or visual text when media or local models are unavailable
  - Paid external APIs (Apify, OpenAI, Gemini, Notion)
