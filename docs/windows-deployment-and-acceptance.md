# ReelVault / Hikidashi — Windows 11 Deployment & Acceptance Testing Guide

This guide covers Milestone 1 deployment, database unification, local media testing, Android HTTPS access, and daily startup on Windows 11.

> **Important:** Do **not** run Option A's Express bridge (`server.ts`) and Option B's background worker (`app.jobs`) simultaneously against the same database if both handle the `enrich` stage. Choose **one** daily mode below.

---

## 1. Environment Verification & Setup (Windows 11)

Run from the repository root in PowerShell:

```powershell
# 1. Check installed versions & read-only DB integrity (safe, makes no changes)
.\scripts\setup-windows.ps1 -CheckOnly

# 2. Install any missing core tools via winget (add -WithOllama for local AI summaries)
.\scripts\setup-windows.ps1 -InstallMissing -WithOllama

# 3. Close and reopen PowerShell so updated PATH entries load, then sync Python 3.12+ extras
.\scripts\setup-windows.ps1 -SyncPython
```

Optional local LLM setup (only if using Ollama for summaries/tags):

```powershell
ollama serve
ollama pull qwen2.5:3b
```

Note: Tesseract OCR default Windows path is usually `C:\Program Files\Tesseract-OCR\`. Ensure that folder is on your Windows `PATH` if `tesseract --version` reports missing after installing.

---

## 2. Single Shared Database Configuration

Upstream `hikidashi/app/config.py` defaults to `data/hikidashi.sqlite3` (relative to `hikidashi/`), while the Express bridge defaults to `data/hikidashi.db` (relative to the repository root). To guarantee **every component uses the exact same database and media directory**, always set absolute paths:

```powershell
$env:HIKIDASHI_DB    = (Join-Path $PWD "data\hikidashi.db")
$env:HIKIDASHI_MEDIA = (Join-Path $PWD "data\media")
```

Verify both stacks resolve to the same files:

- **Express bridge (`server.ts` + `scripts/bridge.py`):** honors `HIKIDASHI_DB` and `HIKIDASHI_MEDIA`, defaults to `<repo>\data\hikidashi.db` and `<repo>\data\media`.
- **Native Hikidashi API + `app.jobs` worker:** honors `HIKIDASHI_DB` and `HIKIDASHI_MEDIA`.
- **`hikidashi/scripts/hikidashi.ps1`:** automatically selects `..\data\hikidashi.db` when it exists, keeping both modes unified.
- **SQLite settings:** `WAL` journal mode, `foreign_keys = ON`, `integrity_check = ok`.

Check integrity anytime (read-only):

```powershell
python -c "import sqlite3; c=sqlite3.connect(r'file:data\hikidashi.db?mode=ro', uri=True); print(c.execute('PRAGMA integrity_check').fetchone()[0], c.execute('PRAGMA journal_mode').fetchone()[0], c.execute('SELECT COUNT(*) FROM item').fetchone()[0])"
```

---

## 3. Startup Modes & Recommended Daily Workflow

### Recommended Daily Mode — Option B (Native Hikidashi API + Built UI + Lease-Based Worker)
Use this once Python 3.12+ and `uv` are installed. It uses Hikidashi's official FastAPI backend and the SQLite `job_lease` table (300s lease, 30s heartbeat, `MAX_ATTEMPTS = 3`), preventing duplicate concurrent worker processing across `enrich`, `asr`, `ocr`, `tag`, `recipe`, and `embed`.

```powershell
# Terminal 1 (from repo root) — API + Web UI on port 8080
$env:HIKIDASHI_DB    = (Join-Path $PWD "data\hikidashi.db")
$env:HIKIDASHI_MEDIA = (Join-Path $PWD "data\media")
.\hikidashi\scripts\hikidashi.ps1 start -HostAddr 127.0.0.1 -Port 8080

# Terminal 2 (from repo root) — Background worker (single instance)
$env:HIKIDASHI_DB    = (Join-Path $PWD "data\hikidashi.db")
$env:HIKIDASHI_MEDIA = (Join-Path $PWD "data\media")
cd hikidashi
uv run python -m app.jobs
```

### Lightweight Fallback — Option A (Express + Vite PWA Bridge)
Use this if you want to run with Node.js + Python 3.11+ + FFmpeg without `uv`/FastAPI. `server.ts` tracks active background fetches with an in-memory `inFlightFetches` set to avoid duplicate concurrent fetch runs for the same reel.

```powershell
$env:HIKIDASHI_DB    = (Join-Path $PWD "data\hikidashi.db")
$env:HIKIDASHI_MEDIA = (Join-Path $PWD "data\media")
$env:PYTHON          = "python"

npm install
npm run build
npm start
```

Open `http://127.0.0.1:3000`.

---

## 4. Real Media-Processing Acceptance Test (Local MP4 Upload)

1. Start Option A (or Option B).
2. Add a test reel link via Desktop Add Reel (e.g., `https://www.instagram.com/reel/TEST_ACCEPT_01/`).
3. Open its Detail Page and upload a real `.mp4` video file (5–30 seconds with audible speech and visible on-screen text is best).
4. Verify each stage honestly reflects installed tools:
   - **Metadata (`ffprobe`):** Duration, width, height, file size populated.
   - **Thumbnail (`ffmpeg`):** JPEG image displayed on library card and detail page.
   - **Audio (`ffmpeg`):** 16 kHz mono WAV generated (`audio_path`).
   - **Frames (`ffmpeg`):** Key frames extracted (`ocr_observations`).
   - **OCR (`tesseract`):** Populated only if Tesseract is installed; otherwise `null` with clear message.
   - **Speech Transcription (`faster-whisper`):** Populated only if `faster-whisper` is installed; otherwise `null` with clear message.
   - **Summary & Tags (`Ollama`):** Populated only if Ollama is running with a pulled model; otherwise `null` with clear message.
5. Refresh the page and confirm all persisted values remain visible from SQLite.
6. Delete the test reel once verified.

---

## 5. Instagram Capture Test Checklist

- **Desktop Add Reel:** Paste a valid Reel URL, click **Add Reel**, verify spinner appears, input clears only after DB save, card appears immediately.
- **Duplicate Submissions:** Re-submit the same URL, a version with `?igsh=...`, and an `instagr.am/reel/...` URL; verify **no** duplicate record is created.
- **Invalid / Unsupported URLs:** Test empty input, plain text, YouTube URL, and Instagram profile URL; verify clean inline errors and input is **not** cleared.
- **Offline Submission:** Disable network (DevTools → Offline), submit a valid Reel URL, verify it queues locally in `localStorage` and explicitly warns it is not saved to SQLite yet. Re-enable network and confirm automatic sync.
- **Unavailable Instagram Media:** Submit a reel when `yt-dlp` is missing or blocked; verify the URL stays saved with status `Media unavailable` and Retry preserves the record.
- **Manual MP4 Upload:** Upload a real MP4 from the detail page and verify metadata/thumb/audio/frames update.
- **Android Share Target:** Perform after HTTPS setup below. Confirm Instagram → Share → Hikidashi sends the reel URL (including when wrapped in share text), captures immediately, and offers **Open Detail Page** and **Go to Library**.

---

## 6. Secure Android HTTPS Setup on Windows 11 (No Public Exposure)

Android Chrome requires **HTTPS** (or `localhost` via ADB) to install a PWA and register the Web Share Target (`/share`). Never expose ports `3000`, `8080`, `11434`, or `data\hikidashi.db` to the public internet.

### Option 1 (Recommended) — Tailscale Serve (Private HTTPS to Your Own Devices)
1. Install Tailscale on Windows 11 and your Android phone, signed into the same account.
2. Bind Hikidashi to loopback only (`127.0.0.1`) so it is never directly reachable on public Wi-Fi:
   - Option B: `.\hikidashi\scripts\hikidashi.ps1 start -HostAddr 127.0.0.1 -Port 8080`
   - Option A: `npm start` (set `$env:PORT = "3000"`)
3. Expose ONLY the web app port privately inside your tailnet with automatic trusted HTTPS:
   ```powershell
   tailscale serve --bg http://127.0.0.1:8080   # Option B
   # or: tailscale serve --bg http://127.0.0.1:3000   # Option A
   ```
4. Check your private HTTPS URL with `tailscale serve status` (e.g., `https://<laptop-name>.<tailnet>.ts.net`).
5. On Android Chrome, open that URL → menu → **Install app** / **Add to Home screen**.
6. Open Instagram → any Reel → **Share** → **Hikidashi**.
7. Verify the reel appears immediately in the library on both Android and Windows 11.

### Option 2 — Local LAN HTTPS with `mkcert` + Caddy (No Cloud Account)
1. Install via winget: `winget install FiloSottile.mkcert` and `winget install CaddyServer.Caddy`.
2. Create a local CA: `mkcert -install` (note the CA file path via `mkcert -CAROOT`).
3. Generate a certificate for your laptop's LAN IP (replace `192.168.1.50`):
   ```powershell
   mkcert 192.168.1.50 localhost 127.0.0.1
   ```
4. Copy `rootCA.pem` to your Android phone and install it under **Settings → Security → Encryption & credentials → Install a certificate → CA certificate**.
5. Create a `Caddyfile` (proxies only the web app on your LAN, never exposes DB files or Ollama):
   ```caddy
   192.168.1.50:8443 {
       tls ./192.168.1.50+2.pem ./192.168.1.50+2-key.pem
       reverse_proxy 127.0.0.1:8080
   }
   ```
   Run `caddy run` and open `https://192.168.1.50:8443` in Android Chrome to install the PWA.
6. Confirm Windows Firewall allows inbound TCP `8443` on **Private** networks only (not Public).
