# Hikidashi Stage 1 Universal Capture — 100% Cloud ₹0 Finalization Plan

This document specifies the complete architecture, file-by-file code changes, environment configuration, Docker deployment setup, and a copy-paste Gemini execution prompt to finalize **Stage 1 Universal Capture** so Hikidashi runs **100% in the cloud** (mobile + desktop) at **₹0/month** and reliably captures **100+ blocked or JS-heavy sites per month** alongside unlimited open websites.

## 1. Architecture Overview (Two-Tier Cloud Routing)

All capture logic executes server-side on a single free cloud container (Render Free, Railway Free, or Google Cloud Run). Users paste any URL from mobile or desktop without needing a browser extension or local computer.

### Tier 1 — Direct Zero-Cost Extraction (Unlimited, 0 External Credits)
Every URL runs through the existing Stage 1 pipeline first:
- Direct HTTP fetch + `@mozilla/readability` / `linkedom` (`server-web-extractor.ts`)
- Public syndication & oEmbed adapters (`extractXPublicSyndication`, `extractVimeoPublicOEmbed`, `extractRumblePublicOEmbed`, `extractTumblrPublicOEmbed`, `extractDeviantArtPublicFeedOrOEmbed`, `extractTikTokPublicOEmbed`, `extractImgurPublicOEmbed`, `extractDailymotionPublicMetadata`)
- `yt-dlp`, `gallery-dl`, and `ffmpeg` HLS persistence (`server-media-adapters.ts`, `server-media-lab.ts`)

If Tier 1 achieves `fully_extracted` (meaningful text/metadata and/or persisted media), **Tier 2 is never called**.

### Tier 2 — Free-Tier Cloud Fallback Chain (Triggered Only on Bot Blocks / 403 / 412 / 999 / Empty JS Shell)
Only when Tier 1 is blocked or returns an empty JS shell does Stage 1 route the URL to the configured fallback chain:

| Priority | Provider | Role | Monthly Free Allowance | Hard Stop? | Signup Link |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Primary 1** | **ScrapingAnt** | E-commerce, India geo-locked (Blinkit, Amazon, Flipkart), Cloudflare walls | 10,000 credits/mo (400 residential HTML or 80 res + Chrome or 1,000 Chrome; failed = 0) | Yes | https://scrapingant.com/ |
| **Primary 2** | **Apify Free** | Social platforms (Instagram, TikTok, Facebook, LinkedIn) + Unblocker | $5/mo recurring prepaid (~500–1,000+ captures) | Yes (hard-stops at $5) | https://apify.com/pricing |
| **Backup 1** | **ZenRows** | Automatic failover for blocked stores/sites | 5,000 credits/mo (500 residential or 200 res + JS) | Yes | https://www.zenrows.com/pricing |
| **Backup 2** | **Bright Data** | High-volume failover for toughest bot walls | 5,000 credits/mo (Web Unlocker / Fetch / Scraper API) | **No — enforce hard cap in code (4,500/mo)** | https://brightdata.com/pricing |
| **Backup 3** | **Cloudflare Browser Run** | Heavy React/Next.js SPAs (datacenter IP) | 10 min/day (~1,800–3,600 pages/mo) | Yes (HTTP 429) | https://developers.cloudflare.com/browser-run/limits/ |
| **Backup 4** | **Firecrawl** | Clean Markdown fallback for articles/docs | 1,000 credits/mo (1,000 pages) | Yes | https://www.firecrawl.dev/pricing |

### Two-Step Media Acquisition Rule (0 Extra API Credits for Photos & Videos)
1. **Step 1 (API Call — HTML/JSON Only):** The fallback provider fetches only the page HTML or social post JSON. On Apify, keep media KV storage **OFF** so only direct CDN URLs are returned.
2. **Step 2 (Direct Backend Download — 0 Credits):** Extracted photo and video URLs (`og:image`, JSON-LD `image`, product carousel `<img>`, Apify `videoUrl`/`displayUrl`) are passed directly into Stage 1's existing `processAttachmentQueue` / `safeDownloadAttachmentAsset` to download from the CDN, validate SSRF rules, compute SHA-256 hashes, and persist to disk.

---

## 2. Exact File-by-File Code Changes

### File 1 (NEW): `server-cloud-fallback.ts`
Create a dedicated, zero-dependency (uses native `fetch` + existing `linkedom` and `@mozilla/readability`) fallback orchestrator with:

1. **Monthly Quota & Hard-Cap Ledger (`data/cloud_fallback_usage.json`)**
   - Tracks `{ month: "YYYY-MM", providers: { scrapingant: { calls, credits }, apify: { calls }, zenrows: { calls, credits }, brightdata: { calls }, cloudflare: { calls }, firecrawl: { calls } } }`.
   - Automatically resets on UTC month rollover (`YYYY-MM`).
   - Enforces configurable hard caps (`BRIGHTDATA_MONTHLY_CAP`, default `4500`, `SCRAPINGANT_MONTHLY_CREDIT_CAP`, default `9500`, `ZENROWS_MONTHLY_CREDIT_CAP`, default `4500`) **before** issuing any external request so no free account can ever be suspended or over-billed.
2. **Geo-Routing Helper**
   - Detects India-specific domains (`blinkit.com`, `zeptonow.com`, `swiggy.com`, `zomato.com`, `flipkart.com`, `myntra.com`, `nykaa.com`, `amazon.in`, `*.in`) and automatically sets `proxy_country=IN` on ScrapingAnt (0 extra credits) and ZenRows.
3. **Provider Implementations**
   - `extractViaScrapingAnt(targetUrl, opts)`:
     - Calls `https://api.scrapingant.com/v2/general` with `x-api-key: process.env.SCRAPINGANT_API_KEY`.
     - **Cheapest-first escalation:** First tries `proxy_type=residential&browser=false` (25 credits). Only retries with `proxy_type=residential&browser=true` (125 credits) if the returned HTML is a JS-only shell (`< 40` readable words and `0` product/media URLs).
     - Records 0 credits on HTTP error / failed response (matching ScrapingAnt billing).
   - `extractViaApify(targetUrl, platform)`:
     - Calls `https://api.apify.com/v2/acts/<actorId>/run-sync-get-dataset-items?token=<APIFY_TOKEN>` with `timeout=45`.
     - Maps platform to env-configurable Actor IDs (`APIFY_INSTAGRAM_ACTOR`, `APIFY_TIKTOK_ACTOR`, `APIFY_FACEBOOK_ACTOR`, `APIFY_LINKEDIN_ACTOR`, `APIFY_GENERAL_ACTOR`).
     - Extracts `title`, `caption`/`text`, `author`, `imageUrls[]`, and `videoUrls[]` from the returned JSON items without downloading binaries into Apify storage.
   - `extractViaZenRows(targetUrl, opts)`:
     - Calls `https://api.zenrows.com/v1/` with `apikey`, `url`, `premium_proxy=true` (10 credits), escalating to `js_render=true` (25 credits) only on empty JS shell.
   - `extractViaBrightData(targetUrl, opts)`:
     - Checks `usage.brightdata.calls < BRIGHTDATA_MONTHLY_CAP` first; aborts provider if cap reached.
     - Calls Bright Data Web Unlocker API (`https://api.brightdata.com/request`) with `Authorization: Bearer <BRIGHTDATA_API_KEY>`, `zone`, `url`, `format: "raw"`.
   - `extractViaCloudflareBrowser(targetUrl)` & `extractViaFirecrawl(targetUrl)`:
     - Optional SPA/Markdown fallbacks when `CF_ACCOUNT_ID`+`CF_API_TOKEN` or `FIRECRAWL_API_KEY` are set.
4. **HTML & E-Commerce Structured Extractor (`parseHtmlToUniversalPayload(html, targetUrl)`)**
   - Uses `linkedom` + `@mozilla/readability` (already installed in `package.json`).
   - Extracts:
     - JSON-LD (`<script type="application/ld+json">`) for `@type: Product`, `Article`, `VideoObject` (captures product name, brand, price, currency, description, and full `image[]` gallery).
     - OpenGraph & Twitter meta tags (`og:title`, `og:description`, `og:image`, `og:video`).
     - High-res `<img src|data-src|srcset>` URLs filtered via existing `isLikelyUiNoiseImage`.
     - Clean article/product body text.
5. **Orchestrator (`runCloudFallbackChain(targetUrl, context)`)**
   - Routing order:
     - Social domains (`instagram.com`, `tiktok.com`, `facebook.com`, `threads.net`, `threads.com`, `linkedin.com`) → **Apify** → **ScrapingAnt** → **ZenRows** → **Bright Data**.
     - E-commerce & general blocked domains (`blinkit.com`, `amazon.*`, `flipkart.com`, etc.) → **ScrapingAnt** → **ZenRows** → **Bright Data** → **Apify** → **Cloudflare Browser Run** → **Firecrawl**.
   - Skips any provider whose env var is unset or whose monthly cap is reached.
   - Returns `{ ok, provider, title, text, author, imageUrls, videoUrls, rawMetadata, creditsEstimated, attempts[] }`.

### File 2 (MODIFY): `server-media-adapters.ts`
- Add optional telemetry fields to `UniversalMediaResult`:
  - `cloudFallbackProvider?: string | null`
  - `cloudFallbackCreditsEstimated?: number`
  - `cloudFallbackAttempts?: Array<{ provider: string; ok: boolean; reason?: string }>`
- Inside `runUniversalMediaExtraction(...)`:
  - Keep all existing Tier 1 extraction paths untouched.
  - Add a Tier 2 trigger gate right before finalizing `computeSeparatedStatuses(...)`:
    - Trigger **only** when Tier 1 did not achieve usable extraction (e.g., `status` would be `restricted` or `unavailable`, HTTP `403`/`412`/`429`/`999`, or `text.length < 80 && discoveredAttachments.length === 0`) **and** at least one cloud fallback provider key is configured (`isCloudFallbackConfigured()`).
    - Call `runCloudFallbackChain(targetUrl, { platform, tier1Status, tier1Error })`.
    - When `fallback.ok` is true:
      - Merge `title`, `text`, `author`, and `rawMetadata`.
      - Convert `fallback.imageUrls` and `fallback.videoUrls` into candidate `MediaAttachment` items and pass them through `processAttachmentQueue(...)` so every photo/video is downloaded directly from its CDN (0 extra API credits), SSRF-checked, and persisted with SHA-256.
      - Re-run `computeSeparatedStatuses(...)` so `fully_extracted` is only granted when real content/media is actually verified on disk.

### File 3 (MODIFY): `server-adapter-registry.ts`
- Add `'tier_4_cloud_fallback'` to `RoutingPriorityTier`.
- Register a `cloud-fallback` entry in `UNIVERSAL_ADAPTER_REGISTRY` with `authRequirement: 'optional_public_token'` and `priorityTier: 'tier_4_cloud_fallback'`, so `listRegisteredAdapters()` and `selectAdaptersForTarget()` transparently report cloud fallback availability.

### File 4 (MODIFY): `.env.example`
Append the optional Stage 1 Cloud Fallback variables (all optional; app runs fine with any subset):

```env
# ============================================================
# Stage 1 Cloud Fallback Providers (Optional — All ₹0 Free Tiers)
# Only triggered when Tier 1 direct extraction hits a bot block
# ============================================================

# Primary 1: ScrapingAnt (10,000 credits/mo free, no card)
# https://scrapingant.com/
SCRAPINGANT_API_KEY=""
SCRAPINGANT_MONTHLY_CREDIT_CAP="9500"

# Primary 2: Apify Free ($5/mo recurring, hard-stops at $5, no card)
# https://apify.com/pricing
APIFY_TOKEN=""
APIFY_INSTAGRAM_ACTOR="apify~instagram-scraper"
APIFY_TIKTOK_ACTOR="clockworks~tiktok-scraper"
APIFY_FACEBOOK_ACTOR="apify~facebook-posts-scraper"
APIFY_GENERAL_ACTOR="apify~web-scraper"

# Backup 1: ZenRows (5,000 credits/mo free, no card)
# https://www.zenrows.com/pricing
ZENROWS_API_KEY=""
ZENROWS_MONTHLY_CREDIT_CAP="4500"

# Backup 2: Bright Data (5,000 credits/mo free — MUST keep hard cap set!)
# https://brightdata.com/pricing
BRIGHTDATA_API_KEY=""
BRIGHTDATA_ZONE="web_unlocker1"
BRIGHTDATA_MONTHLY_CAP="4500"

# Backup 3: Cloudflare Browser Rendering (10 min/day free)
# https://developers.cloudflare.com/browser-run/limits/
CF_ACCOUNT_ID=""
CF_API_TOKEN=""

# Backup 4: Firecrawl (1,000 credits/mo free, no card)
# https://www.firecrawl.dev/pricing
FIRECRAWL_API_KEY=""
FIRECRAWL_MONTHLY_CAP="950"

# Usage ledger path for hard-cap enforcement
CLOUD_FALLBACK_USAGE_FILE="data/cloud_fallback_usage.json"
```

### File 5 (NEW): `Dockerfile` and `.dockerignore`
Create a production container compatible with **Render Free**, **Railway Free**, and **Google Cloud Run** (Node 22 + Python 3 + `ffmpeg` + `yt-dlp`):
- Base image: `node:22-bookworm-slim`
- Installs `python3`, `python3-pip`, `ffmpeg`, `ca-certificates`, `yt-dlp` (and `stage1/requirements-stage1.txt` lightweight tools, excluding heavy local Chromium since cloud fallback APIs handle JS/anti-bot rendering).
- Runs `npm ci`, builds Vite frontend (`npm run build`), sets `NODE_ENV=production`, exposes `PORT` (default `3000`), and starts `npx tsx server.ts` (or compiled server entry).
- Ensures mobile + desktop responsive web UI is served from the same origin with `/api/*` endpoints.

### File 6 (NEW): `scripts/test_cloud_fallback.ts`
Automated test suite covering:
1. Tier 1 success (`axevia-html-softivus.netlify.app/projects.html` or mocked 200 HTML) → verifies **0 calls** to Tier 2.
2. Blocked 403/412 response → verifies ScrapingAnt residential HTML is tried first (25 credits), then escalates to Chrome only on empty shell, then fails over to ZenRows on error.
3. Bright Data hard-cap test → verifies calls are blocked locally once `usage.brightdata.calls >= BRIGHTDATA_MONTHLY_CAP`.
4. JSON-LD + OpenGraph product parser test → verifies Blinkit-style product HTML extracts title, price, description, and all carousel image URLs cleanly.
5. Two-step media download test → verifies discovered image URLs download via direct `fetch` without invoking any fallback API for binary bytes.
6. Live smoke test (skipped unless keys exist in `.env`) → runs one real blocked URL (e.g., Blinkit product URL) and prints full verification summary.

---

## 3. Copy-Paste Prompt for Gemini to Finalize Stage 1

Copy everything inside the block below, paste your API keys at the top, and send it to Gemini in your repo workspace:

```text
You are finalizing Stage 1 Universal Capture in my Hikidashi repository (`https://github.com/Sasivan/Autobot`) so it works 100% in the cloud for both mobile and desktop at ₹0/month.

### My Provided API Keys (Save ONLY to local `.env` — NEVER commit secrets to git)
- SCRAPINGANT_API_KEY="<PASTE_OR_LEAVE_BLANK>"
- APIFY_TOKEN="<PASTE_OR_LEAVE_BLANK>"
- ZENROWS_API_KEY="<PASTE_OR_LEAVE_BLANK>"
- BRIGHTDATA_API_KEY="<PASTE_OR_LEAVE_BLANK>"
- BRIGHTDATA_ZONE="web_unlocker1"
- CF_ACCOUNT_ID="<PASTE_OR_LEAVE_BLANK>"
- CF_API_TOKEN="<PASTE_OR_LEAVE_BLANK>"
- FIRECRAWL_API_KEY="<PASTE_OR_LEAVE_BLANK>"

### Strict Guardrails
1. Do NOT modify Stages 2–6, `data/hikidashi.db`, Capture #1, or existing verification ledgers (`stage1/verification/platform-acceptance.json`, `stage1/verification/supplemental-20-acceptance.json`).
2. Do NOT use Gemini API or any Google AI API in the capture pipeline.
3. Never fabricate `fully_extracted` or `PASS_FULL`; every persisted image/video must be verified on disk with real bytes and SHA-256.
4. Keep `.env` in `.gitignore` and never hardcode any API key in source files.

### Implementation Tasks
1. **Create `server-cloud-fallback.ts`**:
   - Implement a persistent monthly usage ledger at `data/cloud_fallback_usage.json` (auto-resets on UTC `YYYY-MM` rollover) with strict local hard caps (`SCRAPINGANT_MONTHLY_CREDIT_CAP=9500`, `ZENROWS_MONTHLY_CREDIT_CAP=4500`, `BRIGHTDATA_MONTHLY_CAP=4500`, `FIRECRAWL_MONTHLY_CAP=950`) checked BEFORE every external API call.
   - Implement providers:
     - `extractViaScrapingAnt`: cheapest-first (`proxy_type=residential&browser=false` = 25 cr, escalate to `browser=true` = 125 cr only if HTML has < 40 words and 0 media URLs). Auto-set `proxy_country=IN` for Indian domains (`blinkit.com`, `zeptonow.com`, `swiggy.com`, `zomato.com`, `flipkart.com`, `amazon.in`, `*.in`). Record 0 credits on failed calls.
     - `extractViaApify`: run platform Actor via `run-sync-get-dataset-items` (Instagram, TikTok, Facebook, LinkedIn, general) returning JSON metadata + direct CDN `imageUrls`/`videoUrls` only (never store media in Apify KV Store).
     - `extractViaZenRows`, `extractViaBrightData` (hard-capped), `extractViaCloudflareBrowser`, `extractViaFirecrawl`.
   - Implement `parseHtmlToUniversalPayload(html, targetUrl)` using existing `linkedom` + `@mozilla/readability` to extract JSON-LD (`Product`, `Article`, `VideoObject`), OpenGraph/Twitter tags, clean text, and non-UI high-res image/video URLs.
   - Implement `runCloudFallbackChain(targetUrl, context)`:
     - Social domains → Apify → ScrapingAnt → ZenRows → Bright Data.
     - E-commerce / general blocked domains → ScrapingAnt → ZenRows → Bright Data → Apify → Cloudflare Browser Run → Firecrawl.

2. **Wire Tier 2 Fallback into `server-media-adapters.ts` & `server-adapter-registry.ts`**:
   - Keep all existing Tier 1 direct extractors untouched as primary (0 external credits).
   - Call `runCloudFallbackChain` ONLY when Tier 1 hits HTTP 403/412/429/999, bot block, login wall, or returns empty text + 0 attachments.
   - Pass all discovered `imageUrls` and `videoUrls` from Tier 2 directly into `processAttachmentQueue` so media binaries download directly from the CDN at 0 extra API credits, with SSRF checks and SHA-256 verification.
   - Record `cloudFallbackProvider`, `cloudFallbackCreditsEstimated`, and `cloudFallbackAttempts` on `UniversalMediaResult`.
   - Register `cloud-fallback` as `tier_4_cloud_fallback` in `server-adapter-registry.ts`.

3. **Update `.env.example` & Add Production Cloud `Dockerfile` + `.dockerignore`**:
   - Add all optional cloud fallback env vars and monthly cap defaults to `.env.example`.
   - Create a production `Dockerfile` (`node:22-bookworm-slim` + Python 3 + `ffmpeg` + `yt-dlp`) ready for Render Free, Railway Free, or Google Cloud Run so the web app works seamlessly on both mobile and desktop.

4. **Create `scripts/test_cloud_fallback.ts` & Verify Everything**:
   - Add unit tests for: (a) Tier 1 open-site bypass (0 Tier 2 calls), (b) ScrapingAnt residential → Chrome escalation & ZenRows failover, (c) Bright Data hard-cap enforcement at 4,500, (d) Blinkit-style JSON-LD + gallery extraction, and (e) two-step direct CDN download.
   - Run `npm run lint`, all existing Stage 1 tests (`scripts/test_universal_batch2.ts`, `batch3`, `batch4`), and `scripts/test_cloud_fallback.ts`.
   - If I provided live API keys above, run one live smoke test on `https://blinkit.com/prn/zippo-classic-lurid-windproof-lighter/prid/787877` and report exact extracted title, price, persisted image count, SHA-256 hashes, and credits used.
```
