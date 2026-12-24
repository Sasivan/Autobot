import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { probeMediaFile, resolveYtDlpInvocation } from './server-media-lab.ts';
import {
  cleanText,
  detectBotChallengeOrLoginWall,
  extractDomain,
  extractHtmlMetadata,
  safeHttpGet,
  sanitizeAndNormalizeUrl,
  validatePublicTargetUrl,
} from './server-resource-enrichment.ts';
import {
  extractWebOrSocialContent,
  runTrafilaturaViaBridge,
  type SourceForWebLab,
  type WebExtractionPayload,
} from './server-web-extractor.ts';
import {
  isCloudFallbackConfigured,
  runCloudFallbackChain,
  type CloudFallbackAttempt,
  type CloudFallbackChainContext,
  type CloudFallbackChainResult,
} from './server-cloud-fallback.ts';

const execFileAsync = promisify(execFile);

export type BridgeCallFn = <T = Record<string, unknown>>(
  payload: Record<string, unknown>
) => Promise<{ ok: boolean; code: number; data: T }>;

export type UniversalMediaStatus =
  | 'fully_extracted'
  | 'partial'
  | 'metadata_only'
  | 'content_only'
  | 'authentication_required'
  | 'blocked_external'
  | 'unsupported'
  | 'failed';

export type MetadataStatus = 'extracted' | 'partial' | 'unavailable';
export type TextStatus = 'extracted' | 'partial' | 'unavailable';
export type AttachmentDiscoveryStatus =
  | 'discovered'
  | 'partial'
  | 'none_found'
  | 'authentication_required'
  | 'blocked_external'
  | 'failed';
export type MediaPersistenceStatus =
  | 'complete'
  | 'partial'
  | 'queued'
  | 'skipped_policy'
  | 'descriptor_only'
  | 'none'
  | 'authentication_required'
  | 'blocked_external'
  | 'failed';

export type MediaAttachmentType = 'image' | 'video' | 'audio';
export type AttachmentDownloadState =
  | 'downloaded'
  | 'queued'
  | 'skipped_policy'
  | 'unavailable_stream'
  | 'failed';

export interface UniversalExtractionBudgets {
  max_image_bytes: number;
  max_video_bytes: number;
  max_capture_bytes: number;
  max_video_duration_seconds: number;
  max_queue_items: number;
  download_batch_size: number;
  yt_dlp_timeout_ms: number;
}

export interface MediaAttachment {
  order_index: number;
  media_type: MediaAttachmentType;
  mime_type: string | null;
  width: number | null;
  height: number | null;
  duration_seconds: number | null;
  file_size_bytes: number | null;
  source_url: string;
  local_rel_path: string | null;
  title_or_alt: string | null;
  provenance: string;
  download_state: AttachmentDownloadState;
  download_error: string | null;
  skip_reason: string | null;
  attempt_count: number;
  last_attempt_at: number | null;
  sha256: string | null;
}

export interface VideoAcquisitionTelemetry {
  stream_discovery: 'manifest_verified' | 'formats_listed' | 'none' | 'not_applicable';
  segment_availability:
    | 'progressive_direct'
    | 'segments_verified'
    | 'manifest_unreachable'
    | 'blocked_or_auth'
    | 'unknown'
    | 'not_applicable';
  protocol: string | null;
  format_id: string | null;
  segment_count: number | null;
  estimated_bytes: number | null;
  disk_free_bytes: number | null;
  partial_bytes_on_disk: number | null;
  resumable_part_present: boolean;
  js_runtime?: string | null;
  ejs_available?: boolean;
  po_token_configured?: boolean;
  media_persistence_status: 'persisted' | 'partial_or_interrupted' | 'skipped_policy' | 'descriptor_only' | 'failed' | 'not_applicable';
}

export interface PersistenceSummary {
  total_discovered: number;
  downloaded_count: number;
  queued_count: number;
  skipped_policy_count: number;
  unavailable_stream_count: number;
  failed_count: number;
  total_saved_bytes: number;
  disk_free_bytes: number | null;
}

export interface MissingAttachmentDiagnostics {
  initial_html_media_urls_found: number;
  yt_dlp_checked: boolean;
  yt_dlp_outcome: string;
  gallery_dl_checked: boolean;
  gallery_dl_outcome: string;
  playwright_checked: boolean;
  playwright_outcome: string;
  access_classification:
    | 'ok'
    | 'bot_challenge'
    | 'authentication_required'
    | 'rate_limited'
    | 'blocked_external'
    | 'unsupported'
    | 'failed';
  cooldown_active?: boolean;
  cooldown_until?: number | null;
  retry_after_seconds?: number | null;
  video_acquisition?: VideoAcquisitionTelemetry;
  media_absence_verdict:
    | 'media_extracted'
    | 'media_likely_js_or_auth_gated'
    | 'media_extraction_blocked'
    | 'confirmed_text_only_after_multi_adapter'
    | 'html_only_no_media_detected_unverified';
  notes: string[];
}

export interface UniversalMediaResult {
  source_id: number;
  capture_id: number;
  platform: string;
  source_type: string;
  status: UniversalMediaStatus;
  metadata_status: MetadataStatus;
  text_status: TextStatus;
  attachment_discovery_status: AttachmentDiscoveryStatus;
  media_persistence_status: MediaPersistenceStatus;
  adapter_used: string;
  metadata: {
    status: MetadataStatus;
    title: string | null;
    description: string | null;
    author: string | null;
    author_url: string | null;
    site_name: string | null;
    canonical_url: string | null;
    published_at: string | null;
    language: string | null;
    thumbnail_url: string | null;
    http_status: number | null;
    provenance: Record<string, string>;
  };
  text: {
    status: TextStatus;
    provider: string | null;
    clean_text: string;
    excerpt: string | null;
    word_count: number;
    quality_score: number | null;
    quality_tier: string | null;
    product: Record<string, unknown> | null;
    provenance: Record<string, string>;
  };
  images: MediaAttachment[];
  video_audio: MediaAttachment[];
  attachments: MediaAttachment[];
  diagnostics: MissingAttachmentDiagnostics;
  budgets: UniversalExtractionBudgets;
  persistence_summary: PersistenceSummary;
  media_count: number;
  images_count: number;
  video_audio_count: number;
  text_word_count: number;
  http_status: number | null;
  final_url: string | null;
  last_error: string | null;
  extracted_at: number | null;
  last_checked_at: number;
  cloudFallbackProvider?: string | null;
  cloudFallbackCreditsEstimated?: number;
  cloudFallbackAttempts?: CloudFallbackAttempt[];
}

export const YTDLP_UNIVERSAL_PLATFORMS = new Set([
  'youtube',
  'instagram',
  'facebook',
  'reddit',
  'x',
  'threads',
  'tiktok',
  'tumblr',
  'imgur',
  'vimeo',
  'dailymotion',
  'twitch',
  'soundcloud',
  'bilibili',
  'rumble',
  'peertube',
  'bluesky',
]);

export const GALLERYDL_UNIVERSAL_PLATFORMS = new Set([
  'instagram',
  'facebook',
  'reddit',
  'x',
  'threads',
  'tiktok',
  'pinterest',
  'tumblr',
  'flickr',
  'deviantart',
  'pixiv',
  'imgur',
  'bluesky',
]);

export const PLAYWRIGHT_ELIGIBLE_PLATFORMS = new Set([
  'instagram',
  'facebook',
  'x',
  'threads',
  'tiktok',
  'pinterest',
  'tumblr',
  'flickr',
  'deviantart',
  'pixiv',
  'imgur',
  'bluesky',
  'linkedin',
  'amazon',
  'awwwards',
  'web',
]);

const ASSET_DL_TIMEOUT_MS = 20_000;
const MIN_FREE_DISK_BYTES = 150 * 1024 * 1024;

function envInt(name: string, fallback: number, min: number, max: number): number {
  const raw = Number(process.env[name]);
  if (Number.isFinite(raw) && raw >= min && raw <= max) return Math.round(raw);
  return fallback;
}

export function resolveUniversalBudgets(overrides?: Partial<UniversalExtractionBudgets>): UniversalExtractionBudgets {
  const defImage = envInt('UNIVERSAL_MAX_IMAGE_BYTES', 20 * 1024 * 1024, 64 * 1024, 100 * 1024 * 1024);
  const defVideo = envInt('UNIVERSAL_MAX_VIDEO_BYTES', 220 * 1024 * 1024, 256 * 1024, 1024 * 1024 * 1024);
  const defCapture = envInt('UNIVERSAL_MAX_CAPTURE_BYTES', 250 * 1024 * 1024, 256 * 1024, 2048 * 1024 * 1024);
  const defDur = envInt('UNIVERSAL_MAX_VIDEO_DURATION_S', 3600, 10, 21600);
  const defQueue = envInt('UNIVERSAL_MAX_QUEUE_ITEMS', 200, 1, 500);
  const defBatch = envInt('UNIVERSAL_DOWNLOAD_BATCH_SIZE', 200, 1, 500);
  const defTimeout = envInt('UNIVERSAL_YTDLP_TIMEOUT_MS', 90_000, 10_000, 240_000);

  const clamp = (val: unknown, fb: number, min: number, max: number) =>
    typeof val === 'number' && Number.isFinite(val) ? Math.max(min, Math.min(max, Math.round(val))) : fb;

  return {
    max_image_bytes: clamp(overrides?.max_image_bytes, defImage, 16 * 1024, 100 * 1024 * 1024),
    max_video_bytes: clamp(overrides?.max_video_bytes, defVideo, 64 * 1024, 1024 * 1024 * 1024),
    max_capture_bytes: clamp(overrides?.max_capture_bytes, defCapture, 64 * 1024, 2048 * 1024 * 1024),
    max_video_duration_seconds: clamp(overrides?.max_video_duration_seconds, defDur, 5, 21600),
    max_queue_items: clamp(overrides?.max_queue_items, defQueue, 1, 500),
    download_batch_size: clamp(overrides?.download_batch_size, defBatch, 1, 500),
    yt_dlp_timeout_ms: clamp(overrides?.yt_dlp_timeout_ms, defTimeout, 10_000, 240_000),
  };
}

const IMAGE_CT_EXT: Record<string, string> = {
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'image/avif': '.avif',
  'image/svg+xml': '.svg',
};

function getFreeDiskBytes(dirPath: string): number | null {
  try {
    fs.mkdirSync(dirPath, { recursive: true });
    const st = fs.statfsSync(dirPath);
    if (st && typeof st.bavail === 'number' && typeof st.bsize === 'number') {
      return st.bavail * st.bsize;
    }
  } catch {
    // ignore
  }
  return null;
}

function resolveVerifiedLocalFile(mediaLabDir: string, relPath: string | null | undefined): {
  absPath: string;
  size: number;
} | null {
  if (!relPath || typeof relPath !== 'string') return null;
  const base = path.resolve(mediaLabDir);
  const abs = path.resolve(base, relPath);
  if (!abs.startsWith(base + path.sep)) return null;
  try {
    const st = fs.statSync(abs);
    if (st.isFile() && st.size > 0) return { absPath: abs, size: st.size };
  } catch {
    // missing
  }
  return null;
}

function computeFileSha256(absPath: string): string | null {
  try {
    const hash = crypto.createHash('sha256');
    hash.update(fs.readFileSync(absPath));
    return hash.digest('hex');
  } catch {
    return null;
  }
}

function classifyToolAccessError(
  msg: string
): 'bot_challenge' | 'authentication_required' | 'rate_limited' | 'blocked_external' | 'unsupported' | 'failed' {
  const low = msg.toLowerCase();
  if (/confirm you['’]?re not a bot|confirm that you are not a bot/i.test(low)) {
    return 'bot_challenge';
  }
  if (/daily api rate limit|rate limit|429 too many|http error 429/i.test(low)) {
    return 'rate_limited';
  }
  if (
    /sign in to confirm|login required|requires login|only works when logged-in|authentication|not logged in|cookie|cookies|private account|account required|http error 401|unauthorized|nsfw.*login|18\+/i.test(
      low
    )
  ) {
    return 'authentication_required';
  }
  if (/http error 403|403 forbidden|cloudflare|captcha|bot|challenge|blocked|unable to extract.*token|ip.*blocked/i.test(low)) {
    return 'blocked_external';
  }
  if (/unsupported url|no suitable extractor|is not a valid url/i.test(low)) {
    return 'unsupported';
  }
  return 'failed';
}

function extractRetryAfterSeconds(msg: string, headerVal?: string | null): number {
  if (headerVal) {
    const num = Number(headerVal.trim());
    if (Number.isFinite(num) && num > 0) return Math.max(30, Math.min(86_400, Math.round(num)));
  }
  const low = msg.toLowerCase();
  const mSec = /retry[-_\s]?after[:=\s]+(\d+)/i.exec(low);
  if (mSec) return Math.max(30, Math.min(86_400, Number(mSec[1])));
  if (low.includes('daily api rate limit')) return 21_600;
  if (low.includes('rate limit') || low.includes('429')) return 900;
  return 0;
}

function guessMimeFromUrlOrExt(urlStr: string, fallback: MediaAttachmentType): string {
  try {
    const ext = path.extname(new URL(urlStr).pathname).toLowerCase();
    if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
    if (ext === '.png') return 'image/png';
    if (ext === '.webp') return 'image/webp';
    if (ext === '.gif') return 'image/gif';
    if (ext === '.avif') return 'image/avif';
    if (ext === '.svg') return 'image/svg+xml';
    if (ext === '.mp4' || ext === '.m4v') return 'video/mp4';
    if (ext === '.webm') return 'video/webm';
    if (ext === '.mov') return 'video/quicktime';
    if (ext === '.m3u8') return 'application/x-mpegURL';
    if (ext === '.mpd') return 'application/dash+xml';
    if (ext === '.m4a') return 'audio/mp4';
    if (ext === '.mp3') return 'audio/mpeg';
    if (ext === '.ogg' || ext === '.opus') return 'audio/ogg';
    if (ext === '.wav') return 'audio/wav';
  } catch {
    // ignore
  }
  return fallback === 'image' ? 'image/jpeg' : fallback === 'audio' ? 'audio/mpeg' : 'video/mp4';
}

export function cleanMediaUrlEntities(raw: string | null | undefined): string {
  if (!raw || typeof raw !== 'string') return '';
  return raw
    .replace(/&amp%3B/gi, '&')
    .replace(/&amp;/gi, '&')
    .trim();
}

export function canonicalAttachmentFingerprint(urlStr: string): string {
  try {
    const u = new URL(cleanMediaUrlEntities(urlStr));
    // Strip volatile Meta/CDN auth & cache-buster query tokens while preserving core asset identity
    const volatileParams = new Set([
      'oh', 'oe', '_nc_gid', '_nc_ohc', '_nc_oc', '_nc_ss', '_nc_ct', '_nc_ht', '_nc_cat', '_nc_sid', '_nc_zt',
      'ccb', 'efg',
    ]);
    const kept: [string, string][] = [];
    u.searchParams.forEach((v, k) => {
      if (!volatileParams.has(k.toLowerCase())) kept.push([k, v]);
    });
    kept.sort((a, b) => a[0].localeCompare(b[0]));
    const q = kept.map(([k, v]) => `${k}=${v}`).join('&');
    const hostNorm = u.hostname.replace(/^scontent-[a-z0-9-]+\.cdninstagram\.com$/i, 'scontent.cdninstagram.com');
    return `${u.protocol}//${hostNorm}${u.pathname}${q ? '?' + q : ''}`;
  } catch {
    return urlStr;
  }
}

export function probeImageDimensionsFromBuffer(buf: Buffer): { width: number | null; height: number | null } {
  try {
    if (buf.length >= 24 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
      const w = buf.readUInt32BE(16);
      const h = buf.readUInt32BE(20);
      return { width: w || null, height: h || null };
    }
    const hdr6 = buf.subarray(0, 6).toString('ascii');
    if ((hdr6 === 'GIF87a' || hdr6 === 'GIF89a') && buf.length >= 10) {
      return { width: buf.readUInt16LE(6) || null, height: buf.readUInt16LE(8) || null };
    }
    if (buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8) {
      let i = 2;
      while (i + 9 < buf.length) {
        if (buf[i] !== 0xff) {
          i += 1;
          continue;
        }
        const marker = buf[i + 1];
        if (
          marker === 0xc0 || marker === 0xc1 || marker === 0xc2 || marker === 0xc3 ||
          marker === 0xc5 || marker === 0xc6 || marker === 0xc7 ||
          marker === 0xc9 || marker === 0xca || marker === 0xcb ||
          marker === 0xcd || marker === 0xce || marker === 0xcf
        ) {
          const h = buf.readUInt16BE(i + 5);
          const w = buf.readUInt16BE(i + 7);
          return { width: w || null, height: h || null };
        }
        if (marker === 0xd8 || marker === 0xd9 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
          i += 2;
          continue;
        }
        const segLen = buf.readUInt16BE(i + 2);
        if (segLen < 2) break;
        i += 2 + segLen;
      }
    }
    if (buf.length >= 30 && buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') {
      const chunk = buf.subarray(12, 16).toString('ascii');
      if (chunk === 'VP8X') {
        const w = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16));
        const h = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16));
        return { width: w, height: h };
      }
    }
  } catch {
    // ignore
  }
  return { width: null, height: null };
}

export async function safeDownloadAttachmentAsset(
  rawUrl: string,
  mediaLabDir: string,
  sourceId: number,
  orderIndex: number,
  expectedType: MediaAttachmentType,
  refererUrl?: string,
  opts: {
    maxBytes?: number;
    existingRelPath?: string | null;
  } = {}
): Promise<
  | {
      ok: true;
      reused: boolean;
      local_rel_path: string;
      mime_type: string;
      file_size_bytes: number;
      width: number | null;
      height: number | null;
      duration_seconds: number | null;
      sha256: string;
    }
  | { ok: false; policy_skipped?: boolean; retry_after_seconds?: number; error: string }
> {
  const cleanBase = path.resolve(mediaLabDir);
  const maxAllowed = opts.maxBytes ?? (expectedType === 'image' ? 20 * 1024 * 1024 : 160 * 1024 * 1024);

  // Reuse verified on-disk file without re-downloading
  if (opts.existingRelPath) {
    const verified = resolveVerifiedLocalFile(cleanBase, opts.existingRelPath);
    if (verified && verified.size <= maxAllowed) {
      const buf = fs.readFileSync(verified.absPath);
      const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
      let width: number | null = null;
      let height: number | null = null;
      let duration_seconds: number | null = null;
      if (expectedType === 'image') {
        const dims = probeImageDimensionsFromBuffer(buf);
        width = dims.width;
        height = dims.height;
      }
      if (width === null || height === null || expectedType !== 'image') {
        try {
          const pr = await probeMediaFile(verified.absPath);
          width = width ?? pr.width;
          height = height ?? pr.height;
          duration_seconds = pr.duration_seconds;
        } catch {
          // ignore
        }
      }
      return {
        ok: true,
        reused: true,
        local_rel_path: opts.existingRelPath,
        mime_type: guessMimeFromUrlOrExt(verified.absPath, expectedType),
        file_size_bytes: verified.size,
        width,
        height,
        duration_seconds,
        sha256,
      };
    }
  }

  const cleanedRawUrl = cleanMediaUrlEntities(rawUrl) || rawUrl;
  let currentUrl = cleanedRawUrl;
  let resp: Response | null = null;
  let lastNetErr: string | null = null;
  const redirectChain: string[] = [];

  for (let retry = 0; retry < 2; retry++) {
    resp = null;
    currentUrl = cleanedRawUrl;
    redirectChain.length = 0;
    for (let hop = 0; hop <= 4; hop++) {
      const check = await validatePublicTargetUrl(currentUrl);
      if (!check.ok) return { ok: false, policy_skipped: true, error: check.reason };
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), ASSET_DL_TIMEOUT_MS);
      try {
        const targetHost = check.url.hostname.toLowerCase();
        const isInstagramAsset = targetHost === 'instagram.com' || targetHost.endsWith('.instagram.com');
        const headers: Record<string, string> = {
          'User-Agent':
            'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
          Accept:
            expectedType === 'image'
              ? 'image/avif,image/webp,image/png,image/jpeg,image/*;q=0.8,*/*;q=0.5'
              : 'video/*,audio/*,*/*;q=0.6',
          'Sec-Fetch-Dest': expectedType === 'image' ? 'image' : expectedType,
          'Sec-Fetch-Mode': 'no-cors',
          'Sec-Fetch-Site': isInstagramAsset ? 'same-origin' : 'cross-site',
        };
        if (refererUrl && /^https?:\/\//i.test(refererUrl)) {
          headers.Referer = isInstagramAsset && !refererUrl.includes('instagram.com')
            ? 'https://www.instagram.com/'
            : refererUrl;
        } else if (isInstagramAsset) {
          headers.Referer = 'https://www.instagram.com/';
        }
        const r = await fetch(check.url.toString(), {
          method: 'GET',
          redirect: 'manual',
          signal: ctrl.signal,
          headers,
        });
        if (r.status >= 300 && r.status < 400) {
          const loc = r.headers.get('location');
          await r.body?.cancel().catch(() => {});
          if (!loc) return { ok: false, error: `Redirect ${r.status} missing Location` };
          const nextUrl = new URL(loc, check.url).toString();
          redirectChain.push(`${r.status}->${nextUrl}`);
          currentUrl = nextUrl;
          continue;
        }
        resp = r;
        break;
      } catch (err) {
        lastNetErr = err instanceof Error ? err.message.slice(0, 140) : String(err);
        resp = null;
        break;
      } finally {
        clearTimeout(timer);
      }
    }

    if (resp && resp.ok) break;
    if (resp && (resp.status === 429 || resp.status >= 500) && retry === 0) {
      const ra = extractRetryAfterSeconds('', resp.headers.get('retry-after'));
      await resp.body?.cancel().catch(() => {});
      if (resp.status === 429 && ra > 10) {
        return { ok: false, retry_after_seconds: ra, error: `HTTP 429 (Retry-After ${ra}s)` };
      }
      await new Promise((r) => setTimeout(r, 500));
      continue;
    }
    if (!resp && retry === 0) {
      await new Promise((r) => setTimeout(r, 400));
      continue;
    }
    break;
  }

  const redirNote = redirectChain.length > 0 ? ` after redirect (${redirectChain.join(' -> ')})` : '';
  if (!resp) return { ok: false, error: `${lastNetErr || 'Network error or too many redirects'}${redirNote}` };
  if (!resp.ok) {
    const ra = resp.status === 429 ? extractRetryAfterSeconds('', resp.headers.get('retry-after')) : 0;
    await resp.body?.cancel().catch(() => {});
    return { ok: false, retry_after_seconds: ra || undefined, error: `HTTP ${resp.status}${redirNote}` };
  }

  const ct = (resp.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  const isUnexpectedMime =
    ct.startsWith('text/') ||
    ct.startsWith('application/json') ||
    ct.startsWith('application/xhtml') ||
    (expectedType === 'image' && ct && !ct.startsWith('image/') && !ct.startsWith('application/octet-stream'));
  if (isUnexpectedMime) {
    let snippet = '';
    try {
      const txt = (await resp.text()).slice(0, 8192);
      const titleMatch = /<title[^>]*>([^<]{1,100})<\/title>/i.exec(txt);
      const htmlTitle = titleMatch ? cleanText(titleMatch[1], 80) : null;
      if (htmlTitle) snippet = ` (HTML title: "${htmlTitle}")`;
      else if (txt.includes('__NEXT_DATA__') || txt.includes('<html')) snippet = ' (HTML shell returned instead of binary media)';
    } catch {
      await resp.body?.cancel().catch(() => {});
    }
    return {
      ok: false,
      error: `Incorrect content-type '${ct}' for ${expectedType} asset${snippet}${redirNote}`,
    };
  }

  const cl = Number(resp.headers.get('content-length') || '0');
  if (Number.isFinite(cl) && cl > maxAllowed) {
    await resp.body?.cancel().catch(() => {});
    return {
      ok: false,
      policy_skipped: true,
      error: `Asset size ${cl} bytes exceeds configured limit (${maxAllowed} bytes)`,
    };
  }

  const arrBuf = await resp.arrayBuffer().catch(() => null);
  if (!arrBuf || arrBuf.byteLength === 0) {
    return { ok: false, error: 'Empty asset body' };
  }
  if (arrBuf.byteLength > maxAllowed) {
    return {
      ok: false,
      policy_skipped: true,
      error: `Downloaded body ${arrBuf.byteLength} bytes exceeds configured limit (${maxAllowed} bytes)`,
    };
  }

  const freeBytes = getFreeDiskBytes(cleanBase);
  if (freeBytes !== null && freeBytes < arrBuf.byteLength + 50 * 1024 * 1024) {
    return { ok: false, policy_skipped: true, error: 'Insufficient free disk space to safely persist asset' };
  }

  const buf = Buffer.from(arrBuf);
  const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
  const urlHash = crypto.createHash('sha1').update(rawUrl).digest('hex').slice(0, 8);
  const attachDir = path.resolve(cleanBase, 'attachments', `source_${sourceId}`);
  if (!attachDir.startsWith(cleanBase + path.sep)) {
    return { ok: false, error: 'Invalid confined attachment path' };
  }
  fs.mkdirSync(attachDir, { recursive: true });

  let ext = IMAGE_CT_EXT[ct] || '';
  if (!ext) {
    try {
      const e = path.extname(new URL(currentUrl).pathname).toLowerCase();
      if (/^\.[a-z0-9]{2,5}$/.test(e)) ext = e;
    } catch {
      // ignore
    }
  }
  if (!ext) ext = expectedType === 'image' ? '.jpg' : expectedType === 'audio' ? '.mp3' : '.mp4';
  const fname = `${String(orderIndex + 1).padStart(3, '0')}_${urlHash}_${expectedType}${ext}`;
  const absPath = path.join(attachDir, fname);
  const partPath = `${absPath}.part`;
  fs.writeFileSync(partPath, buf);
  fs.renameSync(partPath, absPath);

  let width: number | null = null;
  let height: number | null = null;
  let duration_seconds: number | null = null;
  if (expectedType === 'image') {
    const dims = probeImageDimensionsFromBuffer(buf);
    width = dims.width;
    height = dims.height;
  }
  if (width === null || height === null || expectedType !== 'image') {
    try {
      const pr = await probeMediaFile(absPath);
      width = width ?? pr.width;
      height = height ?? pr.height;
      duration_seconds = pr.duration_seconds;
    } catch {
      // ignore ffprobe fallback failure
    }
  }

  return {
    ok: true,
    reused: false,
    local_rel_path: path.relative(cleanBase, absPath).replace(/\\/g, '/'),
    mime_type: ct || guessMimeFromUrlOrExt(currentUrl, expectedType),
    file_size_bytes: buf.length,
    width,
    height,
    duration_seconds,
    sha256,
  };
}

export interface YtDlpExtractResult {
  ok: boolean;
  access_status:
    | 'ok'
    | 'bot_challenge'
    | 'authentication_required'
    | 'rate_limited'
    | 'blocked_external'
    | 'unsupported'
    | 'failed';
  extractor: string | null;
  title: string | null;
  description: string | null;
  author: string | null;
  author_url: string | null;
  duration_seconds: number | null;
  thumbnail_url: string | null;
  upload_date: string | null;
  attachments: MediaAttachment[];
  video_telemetry: VideoAcquisitionTelemetry;
  error: string | null;
}

export function selectBestFormatWithinBudget(
  formats: any[],
  isAudioOnly: boolean,
  durationSeconds: number | null,
  maxBytes: number
): { format: any | null; estimatedBytes: number | null; skippedBySize: boolean; skipNote: string | null } {
  const candidates = formats.filter((f: any) => {
    if (!f || typeof f !== 'object') return false;
    const url = typeof f.url === 'string' ? f.url : '';
    if (!/^https?:\/\//i.test(url)) return false;
    const ext = String(f.ext || '').toLowerCase();
    if (ext === 'mhtml' || String(f.protocol || '').toLowerCase() === 'mhtml') return false;
    if (!isAudioOnly && f.vcodec === 'none') return false;
    return true;
  });

  if (candidates.length === 0) {
    return { format: null, estimatedBytes: null, skippedBySize: false, skipNote: null };
  }

  const estimateBytes = (f: any): number | null => {
    if (typeof f.filesize === 'number' && f.filesize > 0) return f.filesize;
    if (typeof f.filesize_approx === 'number' && f.filesize_approx > 0) return f.filesize_approx;
    if (typeof f.tbr === 'number' && f.tbr > 0 && durationSeconds && durationSeconds > 0) {
      return Math.round((f.tbr * 1000 * durationSeconds) / 8);
    }
    return null;
  };

  // Prefer progressive HTTP/HTTPS over HLS/DASH at bounded resolution <=720p, and respect budget
  const scored = candidates
    .map((f) => {
      const proto = String(f.protocol || '').toLowerCase();
      const isProgressive = proto === 'http' || proto === 'https';
      const hasAudio = f.acodec && f.acodec !== 'none';
      const height = typeof f.height === 'number' ? f.height : 0;
      const est = estimateBytes(f);
      const fitsBudget = est === null || est <= maxBytes;
      const heightPenalty = height > 720 ? -500 : height >= 360 ? 200 : height >= 160 ? 100 : 0;
      const score =
        (fitsBudget ? 10_000 : -10_000) +
        (isProgressive ? 1500 : 0) +
        (hasAudio || isAudioOnly ? 1000 : 0) +
        heightPenalty +
        (height <= 720 ? height : 0);
      return { f, est, fitsBudget, score };
    })
    .sort((a, b) => b.score - a.score);

  const fitting = scored.find((s) => s.fitsBudget);
  if (fitting) {
    return { format: fitting.f, estimatedBytes: fitting.est, skippedBySize: false, skipNote: null };
  }
  const smallest = scored.slice().sort((a, b) => (a.est ?? Infinity) - (b.est ?? Infinity))[0];
  const estMb = smallest?.est ? (smallest.est / (1024 * 1024)).toFixed(1) : '?';
  const limMb = (maxBytes / (1024 * 1024)).toFixed(1);
  return {
    format: smallest?.f || candidates[0],
    estimatedBytes: smallest?.est ?? null,
    skippedBySize: true,
    skipNote: `Smallest playable stream (~${estMb} MB) exceeds configured max_video_bytes limit (${limMb} MB)`,
  };
}

async function inspectStreamingManifest(
  manifestUrl: string,
  protocol: string | null
): Promise<{
  reachable: boolean;
  segmentCount: number | null;
  statusLabel: VideoAcquisitionTelemetry['segment_availability'];
}> {
  const proto = (protocol || '').toLowerCase();
  if (!proto.includes('m3u8') && !proto.includes('dash') && !manifestUrl.includes('.m3u8') && !manifestUrl.includes('.mpd')) {
    return { reachable: true, segmentCount: null, statusLabel: 'progressive_direct' };
  }
  try {
    const res = await safeHttpGet(manifestUrl, 'application/vnd.apple.mpegurl,application/dash+xml,text/plain,*/*');
    if (!res.ok || !res.body) {
      return { reachable: false, segmentCount: null, statusLabel: 'manifest_unreachable' };
    }
    const body = res.body;
    if (proto.includes('dash') || body.includes('<MPD')) {
      const segMatches = body.match(/<(?:S|SegmentURL)\b/gi);
      return {
        reachable: true,
        segmentCount: segMatches ? segMatches.length : null,
        statusLabel: 'segments_verified',
      };
    }
    // HLS m3u8: may be media playlist (#EXTINF) or master playlist (#EXT-X-STREAM-INF)
    const extinf = body.match(/^#EXTINF:/gim);
    if (extinf && extinf.length > 0) {
      return { reachable: true, segmentCount: extinf.length, statusLabel: 'segments_verified' };
    }
    if (body.includes('#EXT-X-STREAM-INF')) {
      const subMatch = /^[^#\s].+$/im.exec(body.split('#EXT-X-STREAM-INF')[1] || '');
      if (subMatch) {
        const subUrl = new URL(subMatch[0].trim(), res.finalUrl || manifestUrl).toString();
        const subRes = await safeHttpGet(subUrl, 'application/vnd.apple.mpegurl,text/plain,*/*');
        if (subRes.ok && subRes.body) {
          const subExtinf = subRes.body.match(/^#EXTINF:/gim);
          return {
            reachable: true,
            segmentCount: subExtinf ? subExtinf.length : null,
            statusLabel: subExtinf && subExtinf.length > 0 ? 'segments_verified' : 'unknown',
          };
        }
      }
      return { reachable: true, segmentCount: null, statusLabel: 'segments_verified' };
    }
    return { reachable: true, segmentCount: null, statusLabel: 'unknown' };
  } catch {
    return { reachable: false, segmentCount: null, statusLabel: 'manifest_unreachable' };
  }
}

export function classifyYtDlpDownloadFailure(
  rawDlStderr: string,
  fallbackErrMsg: string,
  budgetMb: number
): {
  download_state: AttachmentDownloadState;
  download_error: string | null;
  skip_reason: string | null;
  is_drm: boolean;
} {
  if (/drm protected|is drm protected|fairplay|widevine|cbcs/i.test(rawDlStderr)) {
    return {
      download_state: 'unavailable_stream',
      download_error: 'Stream is DRM-protected (cbcs/encrypted); cannot be persisted legitimately',
      skip_reason: null,
      is_drm: true,
    };
  }
  if (/file is larger than max-filesize|exceeds? max-filesize|max-filesize.*abort/i.test(rawDlStderr)) {
    return {
      download_state: 'skipped_policy',
      download_error: null,
      skip_reason: `Stream exceeded --max-filesize ${budgetMb}MB cap`,
      is_drm: false,
    };
  }
  return {
    download_state: 'failed',
    download_error: (rawDlStderr || fallbackErrMsg || 'Video download interrupted or timed out').slice(0, 220),
    skip_reason: null,
    is_drm: false,
  };
}

export async function extractWithYtDlpAdapter(
  targetUrl: string,
  sourceId: number,
  mediaLabDir: string,
  opts: {
    downloadMedia?: boolean;
    budgets?: UniversalExtractionBudgets;
    previousAttachments?: MediaAttachment[];
    remainingCaptureBytes?: number;
    refererUrl?: string;
  } = {}
): Promise<YtDlpExtractResult> {
  const budgets = opts.budgets ?? resolveUniversalBudgets();
  const freeDiskBytes = getFreeDiskBytes(mediaLabDir);
  const ytPoToken = (process.env.YTDLP_YOUTUBE_PO_TOKEN || '').trim();
  const baseTelemetry: VideoAcquisitionTelemetry = {
    stream_discovery: 'none',
    segment_availability: 'unknown',
    protocol: null,
    format_id: null,
    segment_count: null,
    estimated_bytes: null,
    disk_free_bytes: freeDiskBytes,
    partial_bytes_on_disk: null,
    resumable_part_present: false,
    js_runtime: 'node',
    ejs_available: true,
    po_token_configured: Boolean(ytPoToken),
    media_persistence_status: 'not_applicable',
  };

  const check = await validatePublicTargetUrl(targetUrl);
  if (!check.ok) {
    return {
      ok: false,
      access_status: 'unsupported',
      extractor: null,
      title: null,
      description: null,
      author: null,
      author_url: null,
      duration_seconds: null,
      thumbnail_url: null,
      upload_date: null,
      attachments: [],
      video_telemetry: baseTelemetry,
      error: check.reason,
    };
  }

  const ytInv = resolveYtDlpInvocation();
  let info: Record<string, any> | null = null;
  let lastErr: string | null = null;
  let rawStderr = '';

  const sharedExtraArgs: string[] = [];
  if (opts.refererUrl && /^https?:\/\//i.test(opts.refererUrl)) {
    sharedExtraArgs.push('--referer', opts.refererUrl);
  }
  if (ytPoToken) {
    sharedExtraArgs.push('--extractor-args', `youtube:po_token=web+${ytPoToken}`);
  }

  try {
    const { stdout, stderr } = await execFileAsync(
      ytInv.command,
      [
        ...ytInv.prefixArgs,
        '--dump-single-json',
        '--no-playlist',
        '--js-runtimes',
        'node',
        '--socket-timeout',
        '15',
        '--retries',
        '1',
        '--ignore-no-formats-error',
        ...sharedExtraArgs,
        '--',
        check.url.toString(),
      ],
      { timeout: Math.min(budgets.yt_dlp_timeout_ms, 35_000), maxBuffer: 8 * 1024 * 1024 }
    );
    rawStderr = typeof stderr === 'string' ? stderr.trim() : '';
    const trimmed = (stdout || '').trim();
    if (trimmed && trimmed !== 'null') info = JSON.parse(trimmed) as Record<string, any>;
  } catch (err: any) {
    const stderr = typeof err?.stderr === 'string' ? err.stderr : '';
    const msg = `${stderr} ${err?.message || ''}`.trim();
    lastErr = msg.slice(0, 280);
    const cls = classifyToolAccessError(msg);
    return {
      ok: false,
      access_status: cls,
      extractor: null,
      title: null,
      description: null,
      author: null,
      author_url: null,
      duration_seconds: null,
      thumbnail_url: null,
      upload_date: null,
      attachments: [],
      video_telemetry: {
        ...baseTelemetry,
        segment_availability: cls === 'bot_challenge' || cls === 'authentication_required' || cls === 'blocked_external' ? 'blocked_or_auth' : 'unknown',
        media_persistence_status: 'failed',
      },
      error: lastErr || 'yt-dlp failed',
    };
  }

  if (!info || typeof info !== 'object') {
    const stderrStatus = rawStderr ? classifyToolAccessError(rawStderr) : 'failed';
    return {
      ok: false,
      access_status: stderrStatus,
      extractor: null,
      title: null,
      description: null,
      author: null,
      author_url: null,
      duration_seconds: null,
      thumbnail_url: null,
      upload_date: null,
      attachments: [],
      video_telemetry: {
        ...baseTelemetry,
        segment_availability: 'blocked_or_auth',
        media_persistence_status: 'failed',
      },
      error: rawStderr.slice(0, 280) || lastErr || 'yt-dlp returned empty JSON',
    };
  }

  const extractor =
    typeof info.extractor_key === 'string'
      ? info.extractor_key
      : typeof info.extractor === 'string'
        ? info.extractor
        : 'yt_dlp';
  const title = cleanText(info.title, 280);
  const description = cleanText(info.description, 2000);
  const author = cleanText(info.uploader || info.channel || info.creator, 160);
  const author_url = sanitizeAndNormalizeUrl(info.uploader_url || info.channel_url);
  const duration =
    typeof info.duration === 'number' && Number.isFinite(info.duration) ? Math.round(info.duration * 1000) / 1000 : null;
  const thumbUrl = sanitizeAndNormalizeUrl(info.thumbnail);
  const uploadDate =
    typeof info.upload_date === 'string' && /^\d{8}$/.test(info.upload_date)
      ? `${info.upload_date.slice(0, 4)}-${info.upload_date.slice(4, 6)}-${info.upload_date.slice(6, 8)}`
      : null;

  const attachments: MediaAttachment[] = [];
  const entries = Array.isArray(info.entries) && info.entries.length > 0 ? info.entries : [info];
  const prevByUrl = new Map<string, MediaAttachment>((opts.previousAttachments || []).map((a) => [a.source_url, a]));
  let idx = 0;
  let videoTelemetry: VideoAcquisitionTelemetry = { ...baseTelemetry };

  for (const item of entries.slice(0, budgets.max_queue_items)) {
    if (!item || typeof item !== 'object') continue;
    const formats = Array.isArray(item.formats) ? item.formats : [];
    const directUrl = typeof item.url === 'string' && /^https?:\/\//i.test(item.url) ? item.url : null;
    const extRaw = String(item.ext || '').toLowerCase();
    const isAudioOnly =
      ['mp3', 'm4a', 'ogg', 'opus', 'wav', 'aac', 'flac'].includes(extRaw) ||
      (item.vcodec === 'none' && item.acodec && item.acodec !== 'none') ||
      (formats.length > 0 && formats.every((f: any) => f.vcodec === 'none'));

    const dur =
      typeof item.duration === 'number' && Number.isFinite(item.duration) ? Math.round(item.duration * 1000) / 1000 : duration;

    const effectiveMaxVideoBytes = Math.min(budgets.max_video_bytes, opts.remainingCaptureBytes ?? budgets.max_capture_bytes);
    const chosen = selectBestFormatWithinBudget(formats, isAudioOnly, dur, effectiveMaxVideoBytes);
    const bestFmt = chosen.format;

    const mediaSrcUrl =
      (bestFmt?.url as string | undefined) ||
      directUrl ||
      (typeof item.webpage_url === 'string' ? item.webpage_url : check.url.toString());
    const mediaType: MediaAttachmentType = isAudioOnly
      ? 'audio'
      : ['jpg', 'jpeg', 'png', 'webp', 'gif'].includes(extRaw)
        ? 'image'
        : 'video';
    const w =
      typeof bestFmt?.width === 'number' && bestFmt.width > 0
        ? Math.round(bestFmt.width)
        : typeof item.width === 'number' && item.width > 0
          ? Math.round(item.width)
          : null;
    const h =
      typeof bestFmt?.height === 'number' && bestFmt.height > 0
        ? Math.round(bestFmt.height)
        : typeof item.height === 'number' && item.height > 0
          ? Math.round(item.height)
          : null;

    if (formats.length > 0 || directUrl) {
      const proto = typeof bestFmt?.protocol === 'string' ? bestFmt.protocol : directUrl ? 'https' : null;
      const fmtId = typeof bestFmt?.format_id === 'string' ? bestFmt.format_id : null;
      const manifestCheck =
        idx === 0 && (mediaType === 'video' || mediaType === 'audio')
          ? await inspectStreamingManifest(mediaSrcUrl, proto)
          : { reachable: true, segmentCount: null, statusLabel: 'progressive_direct' as const };

      if (idx === 0) {
        videoTelemetry = {
          stream_discovery: manifestCheck.segmentCount !== null ? 'manifest_verified' : 'formats_listed',
          segment_availability: manifestCheck.statusLabel,
          protocol: proto,
          format_id: fmtId,
          segment_count: manifestCheck.segmentCount,
          estimated_bytes: chosen.estimatedBytes,
          disk_free_bytes: freeDiskBytes,
          partial_bytes_on_disk: null,
          resumable_part_present: false,
          media_persistence_status: 'descriptor_only',
        };
      }

      let local_rel_path: string | null = null;
      let file_size_bytes: number | null =
        typeof item.filesize === 'number'
          ? item.filesize
          : typeof bestFmt?.filesize === 'number'
            ? bestFmt.filesize
            : chosen.estimatedBytes;
      let mime_type: string | null = guessMimeFromUrlOrExt(mediaSrcUrl, mediaType);
      let finalW = w;
      let finalH = h;
      let finalDur = dur;
      let download_state: AttachmentDownloadState = 'queued';
      let download_error: string | null = null;
      let skip_reason: string | null = null;
      let attempt_count = 0;
      let last_attempt_at: number | null = null;
      let sha256: string | null = null;

      // Reuse already-downloaded file if identical source URL was persisted cleanly on disk
      const prevAtt = prevByUrl.get(mediaSrcUrl);
      const prevVerified = resolveVerifiedLocalFile(mediaLabDir, prevAtt?.local_rel_path);
      if (prevVerified && prevVerified.size <= effectiveMaxVideoBytes) {
        local_rel_path = prevAtt!.local_rel_path;
        file_size_bytes = prevVerified.size;
        sha256 = prevAtt?.sha256 || computeFileSha256(prevVerified.absPath);
        mime_type = prevAtt?.mime_type || guessMimeFromUrlOrExt(prevVerified.absPath, mediaType);
        download_state = 'downloaded';
        attempt_count = prevAtt?.attempt_count || 1;
        last_attempt_at = prevAtt?.last_attempt_at || Math.floor(Date.now() / 1000);
        if (idx === 0) videoTelemetry.media_persistence_status = 'persisted';
      } else if (opts.downloadMedia && idx === 0) {
        attempt_count = (prevAtt?.attempt_count || 0) + 1;
        last_attempt_at = Math.floor(Date.now() / 1000);

        if (dur !== null && dur > budgets.max_video_duration_seconds) {
          download_state = 'skipped_policy';
          skip_reason = `Duration ${dur}s exceeds max_video_duration_seconds limit (${budgets.max_video_duration_seconds}s)`;
          if (idx === 0) videoTelemetry.media_persistence_status = 'skipped_policy';
        } else if (chosen.skippedBySize) {
          download_state = 'skipped_policy';
          skip_reason = chosen.skipNote || `Estimated size exceeds limit`;
          if (idx === 0) videoTelemetry.media_persistence_status = 'skipped_policy';
        } else if (
          freeDiskBytes !== null &&
          freeDiskBytes < Math.max((chosen.estimatedBytes || 0) * 2, MIN_FREE_DISK_BYTES)
        ) {
          download_state = 'skipped_policy';
          skip_reason = `Insufficient free disk space (${Math.round(freeDiskBytes / (1024 * 1024))} MB free)`;
          if (idx === 0) videoTelemetry.media_persistence_status = 'skipped_policy';
        } else {
          const attachDir = path.resolve(mediaLabDir, 'attachments', `source_${sourceId}`);
          fs.mkdirSync(attachDir, { recursive: true });
          const outTpl = path.join(attachDir, `001_ytdlp.%(ext)s`);

          // Keep .part file for resumable --continue, only delete stale corrupt 0-byte remnants
          try {
            for (const f of fs.readdirSync(attachDir)) {
              if (f.startsWith('001_ytdlp.') && f.endsWith('.part')) {
                const st = fs.statSync(path.join(attachDir, f));
                if (st.size === 0) fs.unlinkSync(path.join(attachDir, f));
              }
            }
          } catch {
            // ignore
          }

          const budgetMb = Math.max(1, Math.floor(effectiveMaxVideoBytes / (1024 * 1024)));
          const formatArg = fmtId
            ? `${fmtId}+bestaudio/${fmtId}+bestaudio[ext=m4a]/${fmtId}/best[height<=720][protocol^=http]/best[height<=480]/best`
            : isAudioOnly
              ? 'bestaudio/best'
              : 'best[height<=480][protocol^=http]/best[height<=720][ext=mp4]/best[height<=480]/best';

          try {
            await execFileAsync(
              ytInv.command,
              [
                ...ytInv.prefixArgs,
                '--no-playlist',
                '--no-warnings',
                '--no-progress',
                '--continue',
                '--concurrent-fragments',
                '6',
                '--fragment-retries',
                '3',
                '--js-runtimes',
                'node',
                '--socket-timeout',
                '20',
                '--retries',
                '2',
                '--max-filesize',
                `${budgetMb}M`,
                ...sharedExtraArgs,
                '-f',
                formatArg,
                '-o',
                outTpl,
                '--',
                typeof item.webpage_url === 'string' ? item.webpage_url : check.url.toString(),
              ],
              { timeout: budgets.yt_dlp_timeout_ms, maxBuffer: 2 * 1024 * 1024 }
            );
            const dlName = fs
              .readdirSync(attachDir)
              .find((f) => f.startsWith('001_ytdlp.') && !f.endsWith('.part') && !f.endsWith('.ytdl'));
            if (dlName) {
              const absFile = path.join(attachDir, dlName);
              const stat = fs.statSync(absFile);
              if (stat.size > 0 && stat.size <= effectiveMaxVideoBytes) {
                local_rel_path = path.relative(path.resolve(mediaLabDir), absFile).replace(/\\/g, '/');
                file_size_bytes = stat.size;
                mime_type = guessMimeFromUrlOrExt(`file://${dlName}`, mediaType);
                sha256 = computeFileSha256(absFile);
                download_state = 'downloaded';
                if (idx === 0) videoTelemetry.media_persistence_status = 'persisted';
                try {
                  const pr = await probeMediaFile(absFile);
                  finalW = pr.width ?? finalW;
                  finalH = pr.height ?? finalH;
                  finalDur = pr.duration_seconds ?? finalDur;
                } catch {
                  // ignore probe error
                }
              } else if (stat.size > effectiveMaxVideoBytes) {
                fs.unlinkSync(absFile);
                download_state = 'skipped_policy';
                skip_reason = `Persisted file (${stat.size} bytes) exceeded budget (${effectiveMaxVideoBytes} bytes)`;
                if (idx === 0) videoTelemetry.media_persistence_status = 'skipped_policy';
              }
            } else {
              download_state = 'failed';
              download_error = 'yt-dlp completed without producing a playable local file';
              if (idx === 0) videoTelemetry.media_persistence_status = 'failed';
            }
          } catch (dlErr: any) {
            const rawDlStderr = typeof dlErr?.stderr === 'string' ? dlErr.stderr : '';
            const errMsg = `${rawDlStderr} ${dlErr?.message || ''}`.trim();
            const partFile = fs.readdirSync(attachDir).find((f) => f.startsWith('001_ytdlp.') && f.endsWith('.part'));
            const partSize = partFile ? fs.statSync(path.join(attachDir, partFile)).size : 0;
            if (partSize > 0 && idx === 0) {
              videoTelemetry.resumable_part_present = true;
              videoTelemetry.partial_bytes_on_disk = partSize;
              videoTelemetry.media_persistence_status = 'partial_or_interrupted';
            } else if (idx === 0) {
              videoTelemetry.media_persistence_status = 'failed';
            }
            const classified = classifyYtDlpDownloadFailure(rawDlStderr, errMsg, budgetMb);
            download_state = classified.download_state;
            download_error = classified.download_error;
            skip_reason = classified.skip_reason;
            if (idx === 0) {
              if (classified.is_drm) {
                videoTelemetry.segment_availability = 'blocked_or_auth';
                videoTelemetry.media_persistence_status = 'descriptor_only';
              } else if (classified.download_state === 'skipped_policy') {
                videoTelemetry.media_persistence_status = 'skipped_policy';
              }
            }
          }
        }
      } else {
        download_state = 'unavailable_stream';
        if (idx === 0) videoTelemetry.media_persistence_status = 'descriptor_only';
      }

      attachments.push({
        order_index: idx,
        media_type: mediaType,
        mime_type,
        width: finalW,
        height: finalH,
        duration_seconds: finalDur,
        file_size_bytes,
        source_url: mediaSrcUrl,
        local_rel_path,
        title_or_alt: cleanText(item.title, 200) || title,
        provenance: `yt_dlp:${extractor}`,
        download_state,
        download_error,
        skip_reason,
        attempt_count,
        last_attempt_at,
        sha256,
      });
      idx += 1;
    }
  }

  // Always preserve thumbnail as an ordered image attachment when present & distinct
  const tUrl = sanitizeAndNormalizeUrl(info.thumbnail);
  if (tUrl) {
    const prevThumb = prevByUrl.get(tUrl);
    let thumbDl: Awaited<ReturnType<typeof safeDownloadAttachmentAsset>> | null = null;
    const nowTs = Math.floor(Date.now() / 1000);
    if (opts.downloadMedia) {
      thumbDl = await safeDownloadAttachmentAsset(tUrl, mediaLabDir, sourceId, idx, 'image', check.url.toString(), {
        maxBytes: budgets.max_image_bytes,
        existingRelPath: prevThumb?.local_rel_path,
      });
    }
    const thumbsArr = Array.isArray(info.thumbnails) ? info.thumbnails : [];
    const bestThumbMeta = thumbsArr[thumbsArr.length - 1] || {};
    attachments.push({
      order_index: idx,
      media_type: 'image',
      mime_type: thumbDl?.ok ? thumbDl.mime_type : guessMimeFromUrlOrExt(tUrl, 'image'),
      width: (thumbDl?.ok ? thumbDl.width : null) ?? (typeof bestThumbMeta.width === 'number' ? bestThumbMeta.width : null),
      height: (thumbDl?.ok ? thumbDl.height : null) ?? (typeof bestThumbMeta.height === 'number' ? bestThumbMeta.height : null),
      duration_seconds: null,
      file_size_bytes: thumbDl?.ok ? thumbDl.file_size_bytes : null,
      source_url: tUrl,
      local_rel_path: thumbDl?.ok ? thumbDl.local_rel_path : null,
      title_or_alt: title ? `${title} (thumbnail)` : 'Video thumbnail',
      provenance: `yt_dlp:${extractor}:thumbnail`,
      download_state: thumbDl?.ok ? 'downloaded' : thumbDl?.policy_skipped ? 'skipped_policy' : opts.downloadMedia ? 'failed' : 'queued',
      download_error: thumbDl && !thumbDl.ok && !thumbDl.policy_skipped ? thumbDl.error : null,
      skip_reason: thumbDl && !thumbDl.ok && thumbDl.policy_skipped ? thumbDl.error : null,
      attempt_count: (prevThumb?.attempt_count || 0) + (opts.downloadMedia ? 1 : 0),
      last_attempt_at: opts.downloadMedia ? nowTs : null,
      sha256: thumbDl?.ok ? thumbDl.sha256 : null,
    });
  }

  const hasPlayableMedia = attachments.some((a) => a.media_type === 'video' || a.media_type === 'audio');
  const drmBlockedAtt = attachments.find(
    (a) =>
      (a.media_type === 'video' || a.media_type === 'audio') &&
      a.download_state === 'unavailable_stream' &&
      /drm/i.test(a.download_error || '')
  );
  const stderrClass = rawStderr ? classifyToolAccessError(rawStderr) : 'ok';
  const finalYtStatus: YtDlpExtractResult['access_status'] = drmBlockedAtt
    ? 'blocked_external'
    : !hasPlayableMedia &&
        (stderrClass === 'bot_challenge' ||
          stderrClass === 'authentication_required' ||
          stderrClass === 'rate_limited' ||
          stderrClass === 'blocked_external')
      ? stderrClass
      : 'ok';
  if (!hasPlayableMedia && finalYtStatus !== 'ok') {
    videoTelemetry.segment_availability = 'blocked_or_auth';
    videoTelemetry.media_persistence_status = 'failed';
  }

  return {
    ok: true,
    access_status: finalYtStatus,
    extractor,
    title,
    description,
    author,
    author_url,
    duration_seconds: duration,
    thumbnail_url: thumbUrl,
    upload_date: uploadDate,
    attachments,
    video_telemetry: videoTelemetry,
    error: drmBlockedAtt?.download_error || (!hasPlayableMedia && rawStderr ? rawStderr.slice(0, 280) : null),
  };
}

async function extractBlueskyPublicPost(
  targetUrl: string
): Promise<{
  ok: boolean;
  title: string | null;
  text: string | null;
  author: string | null;
  author_url: string | null;
  published_at: string | null;
  attachments: MediaAttachment[];
  error?: string;
}> {
  try {
    const u = new URL(targetUrl);
    const m = /^\/profile\/([^/]+)\/post\/([^/]+)/i.exec(u.pathname);
    if (!m) return { ok: false, title: null, text: null, author: null, author_url: null, published_at: null, attachments: [] };
    const handle = m[1];
    const rkey = m[2];
    let actor = handle;
    if (!handle.startsWith('did:')) {
      const didRes = await safeHttpGet(
        `https://public.api.bsky.app/xrpc/com.atproto.identity.resolveHandle?handle=${encodeURIComponent(handle)}`,
        'application/json'
      );
      if (didRes.ok && didRes.body) {
        try {
          const parsedDid = JSON.parse(didRes.body) as { did?: string };
          if (parsedDid.did) actor = parsedDid.did;
        } catch {
          // keep handle fallback
        }
      }
    }
    const atUri = `at://${actor}/app.bsky.feed.post/${rkey}`;
    const apiUrl = `https://public.api.bsky.app/xrpc/app.bsky.feed.getPostThread?uri=${encodeURIComponent(atUri)}&depth=0`;
    const res = await safeHttpGet(apiUrl, 'application/json');
    if (!res.ok || !res.body) {
      return { ok: false, title: null, text: null, author: null, author_url: null, published_at: null, attachments: [], error: res.error || `HTTP ${res.status}` };
    }
    const json = JSON.parse(res.body) as Record<string, any>;
    const post = json?.thread?.post;
    if (!post || typeof post !== 'object') {
      return { ok: false, title: null, text: null, author: null, author_url: null, published_at: null, attachments: [], error: 'Post not found in public ATProto response' };
    }
    const record = post.record || {};
    const postText = cleanText(record.text, 4000);
    const authorHandle = cleanText(post.author?.handle, 120) || handle;
    const authorName = cleanText(post.author?.displayName, 120) || authorHandle;
    const authorFull = authorName && authorHandle && authorName !== authorHandle ? `${authorName} (@${authorHandle})` : `@${authorHandle}`;
    const title = cleanText(postText ? `${authorName || authorHandle}: ${postText}` : `Bluesky post by @${authorHandle}`, 220);
    const published_at = typeof record.createdAt === 'string' ? record.createdAt : typeof post.indexedAt === 'string' ? post.indexedAt : null;

    const atts: MediaAttachment[] = [];
    const embed = post.embed || {};
    const imgs = Array.isArray(embed.images) ? embed.images : Array.isArray(embed.media?.images) ? embed.media.images : [];
    for (const im of imgs) {
      const urlStr = sanitizeAndNormalizeUrl(im?.fullsize || im?.thumb);
      if (urlStr) {
        atts.push({
          order_index: atts.length,
          media_type: 'image',
          mime_type: guessMimeFromUrlOrExt(urlStr, 'image'),
          width: typeof im?.aspectRatio?.width === 'number' ? im.aspectRatio.width : null,
          height: typeof im?.aspectRatio?.height === 'number' ? im.aspectRatio.height : null,
          duration_seconds: null,
          file_size_bytes: null,
          source_url: urlStr,
          local_rel_path: null,
          title_or_alt: cleanText(im?.alt, 200),
          provenance: 'bluesky_public_api:embed',
          download_state: 'queued',
          download_error: null,
          skip_reason: null,
          attempt_count: 0,
          last_attempt_at: null,
          sha256: null,
        });
      }
    }
    if (embed.external?.thumb) {
      const urlStr = sanitizeAndNormalizeUrl(embed.external.thumb);
      if (urlStr) {
        atts.push({
          order_index: atts.length,
          media_type: 'image',
          mime_type: guessMimeFromUrlOrExt(urlStr, 'image'),
          width: null,
          height: null,
          duration_seconds: null,
          file_size_bytes: null,
          source_url: urlStr,
          local_rel_path: null,
          title_or_alt: cleanText(embed.external.title || embed.external.description, 200),
          provenance: 'bluesky_public_api:embed',
          download_state: 'queued',
          download_error: null,
          skip_reason: null,
          attempt_count: 0,
          last_attempt_at: null,
          sha256: null,
        });
      }
    }
    if (embed.thumbnail && (embed.$type?.includes('video') || embed.playlist)) {
      const pUrl = sanitizeAndNormalizeUrl(embed.playlist);
      if (pUrl) {
        atts.push({
          order_index: atts.length,
          media_type: 'video',
          mime_type: 'application/x-mpegURL',
          width: typeof embed.aspectRatio?.width === 'number' ? embed.aspectRatio.width : null,
          height: typeof embed.aspectRatio?.height === 'number' ? embed.aspectRatio.height : null,
          duration_seconds: null,
          file_size_bytes: null,
          source_url: pUrl,
          local_rel_path: null,
          title_or_alt: title,
          provenance: 'bluesky_public_api:video',
          download_state: 'unavailable_stream',
          download_error: null,
          skip_reason: 'HLS playlist URL recorded from ATProto embed',
          attempt_count: 0,
          last_attempt_at: null,
          sha256: null,
        });
      }
      const tUrl = sanitizeAndNormalizeUrl(embed.thumbnail);
      if (tUrl) {
        atts.push({
          order_index: atts.length,
          media_type: 'image',
          mime_type: guessMimeFromUrlOrExt(tUrl, 'image'),
          width: typeof embed.aspectRatio?.width === 'number' ? embed.aspectRatio.width : null,
          height: typeof embed.aspectRatio?.height === 'number' ? embed.aspectRatio.height : null,
          duration_seconds: null,
          file_size_bytes: null,
          source_url: tUrl,
          local_rel_path: null,
          title_or_alt: 'Bluesky video thumbnail',
          provenance: 'bluesky_public_api:embed',
          download_state: 'queued',
          download_error: null,
          skip_reason: null,
          attempt_count: 0,
          last_attempt_at: null,
          sha256: null,
        });
      }
    }

    return {
      ok: true,
      title,
      text: postText,
      author: authorFull,
      author_url: `https://bsky.app/profile/${authorHandle}`,
      published_at,
      attachments: atts,
    };
  } catch (err) {
    return {
      ok: false,
      title: null,
      text: null,
      author: null,
      author_url: null,
      published_at: null,
      attachments: [],
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export interface PublicOEmbedMediaInfo {
  ok: boolean;
  provider: string;
  title: string | null;
  author: string | null;
  author_url: string | null;
  description: string | null;
  published_at: string | null;
  thumbnail_url: string | null;
  player_url: string | null;
  text: string | null;
  attachments: MediaAttachment[];
}

export async function extractVimeoPublicOEmbed(targetUrl: string): Promise<PublicOEmbedMediaInfo> {
  const empty: PublicOEmbedMediaInfo = {
    ok: false, provider: 'vimeo_oembed', title: null, author: null, author_url: null,
    description: null, published_at: null, thumbnail_url: null, player_url: null, text: null, attachments: [],
  };
  try {
    const res = await safeHttpGet(
      `https://vimeo.com/api/oembed.json?url=${encodeURIComponent(targetUrl)}`,
      'application/json'
    );
    if (!res.ok || !res.body) return empty;
    const j = JSON.parse(res.body) as Record<string, any>;
    const htmlStr = typeof j.html === 'string' ? j.html : '';
    const srcMatch = /src=["'](https:\/\/player\.vimeo\.com\/video\/\d+[^"']*)["']/i.exec(htmlStr);
    let playerUrl: string | null = null;
    if (srcMatch) {
      try {
        const pu = new URL(cleanMediaUrlEntities(srcMatch[1]));
        playerUrl = `${pu.origin}${pu.pathname}`;
      } catch {
        playerUrl = null;
      }
    }
    const rawDate = typeof j.upload_date === 'string' ? j.upload_date.trim() : '';
    const pubDate = /^\d{4}-\d{2}-\d{2}/.test(rawDate) ? rawDate.slice(0, 10) : null;
    return {
      ok: true,
      provider: 'vimeo_oembed',
      title: cleanText(j.title, 280),
      author: cleanText(j.author_name, 160),
      author_url: sanitizeAndNormalizeUrl(j.author_url),
      description: cleanText(j.description, 4000),
      published_at: pubDate,
      thumbnail_url: sanitizeAndNormalizeUrl(cleanMediaUrlEntities(j.thumbnail_url)),
      player_url: playerUrl,
      text: cleanText(j.description, 8000),
      attachments: [],
    };
  } catch {
    return empty;
  }
}

export async function extractYouTubePublicOEmbed(targetUrl: string): Promise<PublicOEmbedMediaInfo> {
  const empty: PublicOEmbedMediaInfo = {
    ok: false, provider: 'youtube_oembed', title: null, author: null, author_url: null,
    description: null, published_at: null, thumbnail_url: null, player_url: null, text: null, attachments: [],
  };
  try {
    const res = await safeHttpGet(
      `https://www.youtube.com/oembed?url=${encodeURIComponent(targetUrl)}&format=json`,
      'application/json'
    );
    if (!res.ok || !res.body) return empty;
    const j = JSON.parse(res.body) as Record<string, any>;
    return {
      ok: true,
      provider: 'youtube_oembed',
      title: cleanText(j.title, 280),
      author: cleanText(j.author_name, 160),
      author_url: sanitizeAndNormalizeUrl(j.author_url),
      description: null,
      published_at: null,
      thumbnail_url: sanitizeAndNormalizeUrl(j.thumbnail_url),
      player_url: null,
      text: null,
      attachments: [],
    };
  } catch {
    return empty;
  }
}

export async function extractTumblrPublicOEmbed(targetUrl: string): Promise<PublicOEmbedMediaInfo> {
  const empty: PublicOEmbedMediaInfo = {
    ok: false, provider: 'tumblr_oembed', title: null, author: null, author_url: null,
    description: null, published_at: null, thumbnail_url: null, player_url: null, text: null, attachments: [],
  };
  try {
    const oeRes = await safeHttpGet(
      `https://www.tumblr.com/oembed/1.0?url=${encodeURIComponent(targetUrl)}`,
      'application/json'
    );
    if (!oeRes.ok || !oeRes.body) return empty;
    const oe = JSON.parse(oeRes.body) as Record<string, any>;
    let title = cleanText(oe.title, 280);
    let author = cleanText(oe.author_name, 160);
    let authorUrl = sanitizeAndNormalizeUrl(oe.author_url);
    let publishedAt: string | null = null;
    let textContent: string | null = null;
    let thumbUrl: string | null = null;
    const atts: MediaAttachment[] = [];

    const htmlStr = typeof oe.html === 'string' ? oe.html : '';
    const embedMatch = /data-href=["'](https:\/\/embed\.tumblr\.com\/embed\/post\/[^"']+)["']/i.exec(htmlStr);
    const embedUrl = embedMatch ? cleanMediaUrlEntities(embedMatch[1]) : null;
    if (embedUrl) {
      const emRes = await safeHttpGet(embedUrl, 'text/html,application/xhtml+xml');
      if (emRes.ok && emRes.body) {
        const stateMatch = /id=["']___INITIAL_STATE___["'][^>]*>([\s\S]*?)<\/script>/i.exec(emRes.body);
        if (stateMatch) {
          try {
            const st = JSON.parse(stateMatch[1]) as Record<string, any>;
            const queries = Array.isArray(st?.queries?.queries) ? st.queries.queries : [];
            let postEl: Record<string, any> | null = null;
            for (const q of queries) {
              const els = q?.state?.data?.timeline?.elements;
              if (Array.isArray(els) && els.length > 0) {
                postEl = els[0];
                break;
              }
            }
            if (postEl) {
              if (!title && typeof postEl.summary === 'string') title = cleanText(postEl.summary, 280);
              const blogTitle = cleanText(postEl.blog?.title, 120) || cleanText(postEl.blogName, 120);
              if (blogTitle) author = blogTitle;
              if (typeof postEl.blog?.url === 'string') authorUrl = sanitizeAndNormalizeUrl(postEl.blog.url) || authorUrl;
              if (typeof postEl.timestamp === 'number' && postEl.timestamp > 0) {
                publishedAt = new Date(postEl.timestamp * 1000).toISOString();
              }
              const blocks = [
                ...(Array.isArray(postEl.trail) ? postEl.trail.flatMap((t: any) => (Array.isArray(t?.content) ? t.content : [])) : []),
                ...(Array.isArray(postEl.content) ? postEl.content : []),
              ];
              const textLines: string[] = [];
              for (const b of blocks) {
                if (!b || typeof b !== 'object') continue;
                if (b.type === 'text' && typeof b.text === 'string' && b.text.trim()) {
                  textLines.push(b.text.trim());
                } else if (b.type === 'image' && Array.isArray(b.media) && b.media.length > 0) {
                  const bestImg = b.media[0];
                  const mUrl = sanitizeAndNormalizeUrl(bestImg?.url);
                  if (mUrl) {
                    atts.push({
                      order_index: atts.length,
                      media_type: 'image',
                      mime_type: bestImg.type || guessMimeFromUrlOrExt(mUrl, 'image'),
                      width: typeof bestImg.width === 'number' ? bestImg.width : null,
                      height: typeof bestImg.height === 'number' ? bestImg.height : null,
                      duration_seconds: null,
                      file_size_bytes: null,
                      source_url: mUrl,
                      local_rel_path: null,
                      title_or_alt: cleanText(b.altText, 200) || title,
                      provenance: 'tumblr_embed_npf:image',
                      download_state: 'queued',
                      download_error: null,
                      skip_reason: null,
                      attempt_count: 0,
                      last_attempt_at: null,
                      sha256: null,
                    });
                  }
                } else if ((b.type === 'video' || b.type === 'audio') && b.media?.url) {
                  const mUrl = sanitizeAndNormalizeUrl(b.media.url);
                  if (mUrl) {
                    atts.push({
                      order_index: atts.length,
                      media_type: b.type,
                      mime_type: b.media.type || guessMimeFromUrlOrExt(mUrl, b.type),
                      width: typeof b.media.width === 'number' ? b.media.width : null,
                      height: typeof b.media.height === 'number' ? b.media.height : null,
                      duration_seconds: null,
                      file_size_bytes: null,
                      source_url: mUrl,
                      local_rel_path: null,
                      title_or_alt: title,
                      provenance: `tumblr_embed_npf:${b.type}`,
                      download_state: 'queued',
                      download_error: null,
                      skip_reason: null,
                      attempt_count: 0,
                      last_attempt_at: null,
                      sha256: null,
                    });
                  }
                }
              }
              if (textLines.length > 0) textContent = textLines.join('\n\n');
              const avatars = Array.isArray(postEl.blog?.avatar) ? postEl.blog.avatar : [];
              const hiAvatar = avatars.slice().sort((a: any, b: any) => (b?.width || 0) - (a?.width || 0))[0];
              if (hiAvatar?.url) thumbUrl = sanitizeAndNormalizeUrl(hiAvatar.url);
            }
          } catch {
            // ignore JSON state parse issues
          }
        }
      }
    }

    return {
      ok: true,
      provider: textContent ? 'tumblr_embed_npf' : 'tumblr_oembed',
      title,
      author,
      author_url: authorUrl,
      description: cleanText(textContent || title, 500),
      published_at: publishedAt,
      thumbnail_url: thumbUrl,
      player_url: embedUrl,
      text: textContent,
      attachments: atts,
    };
  } catch {
    return empty;
  }
}

interface GalleryDlBridgeResp {
  ok?: boolean;
  available?: boolean;
  access_status?: 'ok' | 'authentication_required' | 'rate_limited' | 'blocked_external' | 'unsupported' | 'failed';
  retry_after_seconds?: number;
  extractor?: string;
  metadata?: {
    title?: string | null;
    description?: string | null;
    author?: string | null;
    date?: string | null;
    count?: number | null;
  };
  attachments?: Partial<MediaAttachment>[];
  download_warning?: string | null;
  error?: string;
}

export async function extractWithGalleryDlAdapter(
  callBridge: BridgeCallFn,
  targetUrl: string,
  sourceId: number,
  opts: { download?: boolean; maxItems?: number; reuseExisting?: boolean } = {}
): Promise<GalleryDlBridgeResp> {
  const res = await callBridge<GalleryDlBridgeResp>({
    op: 'gallery_dl_extract',
    url: targetUrl,
    source_id: sourceId,
    download: opts.download ?? true,
    reuse_existing: opts.reuseExisting ?? true,
    max_items: opts.maxItems ?? 40,
    timeout_s: 45,
  });
  return res.data || { ok: false, access_status: 'failed', error: 'Empty bridge response from gallery_dl_extract' };
}

export interface PlaywrightInspectResp {
  ok?: boolean;
  available?: boolean;
  blocked_ssrf?: boolean;
  http_status?: number | null;
  final_url?: string | null;
  title?: string | null;
  html?: string;
  dom_images?: { url: string; alt: string; width: number | null; height: number | null; order: number }[];
  dom_videos?: { url: string; poster: string | null; width: number | null; height: number | null; duration: number | null; order: number }[];
  dom_audios?: { url: string; duration: number | null; order: number }[];
  dom_meta_media?: { prop: string; content: string }[];
  body_text_len?: number;
  error?: string;
}

export async function inspectWithPlaywrightFallback(
  callBridge: BridgeCallFn,
  targetUrl: string,
  timeoutMs = 20_000
): Promise<PlaywrightInspectResp> {
  const res = await callBridge<PlaywrightInspectResp>({
    op: 'playwright_inspect',
    url: targetUrl,
    timeout_ms: timeoutMs,
  });
  return res.data || { ok: false, error: 'Empty bridge response from playwright_inspect' };
}

export function isLikelyUiNoiseImage(img: { url: string; alt?: string; width?: number | null; height?: number | null }): boolean {
  const low = img.url.toLowerCase();
  if (/favicon|spacer|1x1|analytics|tracking|grey-pixel/i.test(low)) return true;
  if (img.width && img.height && img.width <= 16 && img.height <= 16) return true;
  return false;
}

export async function processAttachmentQueue(
  attachments: MediaAttachment[],
  sourceId: number,
  mediaLabDir: string,
  refererUrl: string,
  budgets: UniversalExtractionBudgets,
  opts: {
    downloadAssets: boolean;
    previousByUrl?: Map<string, MediaAttachment>;
    retrySkippedPolicy?: boolean;
    callBridge?: BridgeCallFn;
    domain?: string | null;
    downloader?: typeof safeDownloadAttachmentAsset;
  }
): Promise<{
  attachments: MediaAttachment[];
  summary: PersistenceSummary;
  rateLimitedRetryAfter: number | null;
}> {
  const nowTs = Math.floor(Date.now() / 1000);
  const prevByUrl = opts.previousByUrl || new Map<string, MediaAttachment>();
  const prevByFingerprint = new Map<string, MediaAttachment>();
  prevByUrl.forEach((v, k) => {
    prevByFingerprint.set(canonicalAttachmentFingerprint(k), v);
  });
  let totalSavedBytes = 0;
  let downloadsThisBatch = 0;
  let rateLimitedRetryAfter: number | null = null;

  // First account for already-persisted local files (idempotent reuse across URL or rotated CDN tokens)
  const claimedRelPaths = new Set<string>();
  const resolved: MediaAttachment[] = attachments.map((raw, i) => {
    const cleanUrl = cleanMediaUrlEntities(raw.source_url) || raw.source_url;
    const att: MediaAttachment = {
      ...raw,
      source_url: cleanUrl,
      order_index: i,
      download_state: raw.download_state || (raw.local_rel_path ? 'downloaded' : 'queued'),
      download_error: raw.download_error ?? null,
      skip_reason: raw.skip_reason ?? null,
      attempt_count: raw.attempt_count ?? 0,
      last_attempt_at: raw.last_attempt_at ?? null,
      sha256: raw.sha256 ?? null,
    };
    const prev = prevByUrl.get(att.source_url) || prevByFingerprint.get(canonicalAttachmentFingerprint(att.source_url));
    const rawCandidate = att.local_rel_path || prev?.local_rel_path || null;
    const candidateRel = rawCandidate && !claimedRelPaths.has(rawCandidate) ? rawCandidate : null;
    const verified = resolveVerifiedLocalFile(mediaLabDir, candidateRel);
    if (verified && candidateRel) {
      claimedRelPaths.add(candidateRel);
      att.local_rel_path = candidateRel;
      att.file_size_bytes = verified.size;
      att.sha256 = att.sha256 || prev?.sha256 || computeFileSha256(verified.absPath);
      att.download_state = 'downloaded';
      att.download_error = null;
      att.skip_reason = null;
      att.attempt_count = Math.max(att.attempt_count, prev?.attempt_count || 1);
      att.last_attempt_at = att.last_attempt_at || prev?.last_attempt_at || nowTs;
      totalSavedBytes += verified.size;
    } else if (att.download_state === 'downloaded') {
      // Local file vanished or was deduplicated -> re-queue cleanly
      att.local_rel_path = null;
      att.download_state = 'queued';
    }
    return att;
  });

  if (opts.downloadAssets) {
    for (let i = 0; i < resolved.length; i++) {
      const att = resolved[i];
      if (att.download_state === 'downloaded') continue;
      if (att.download_state === 'unavailable_stream') continue;
      if (att.download_state === 'skipped_policy' && !opts.retrySkippedPolicy) continue;
      // yt_dlp primary video/audio descriptors are handled in extractWithYtDlpAdapter
      if (att.provenance.startsWith('yt_dlp:') && !att.provenance.endsWith(':thumbnail')) continue;

      if (i >= budgets.max_queue_items) {
        att.download_state = 'skipped_policy';
        att.skip_reason = `Index ${i + 1} exceeds max_queue_items budget (${budgets.max_queue_items})`;
        continue;
      }

      if (downloadsThisBatch >= budgets.download_batch_size) {
        att.download_state = 'queued';
        att.skip_reason = `Deferred to next resumable batch (batch_size=${budgets.download_batch_size})`;
        continue;
      }

      const remainingCapture = budgets.max_capture_bytes - totalSavedBytes;
      if (remainingCapture <= 1024) {
        att.download_state = 'skipped_policy';
        att.skip_reason = `Per-capture byte budget (${budgets.max_capture_bytes} bytes) reached`;
        continue;
      }

      const perFileLimit = Math.min(
        att.media_type === 'image' ? budgets.max_image_bytes : budgets.max_video_bytes,
        remainingCapture
      );
      att.attempt_count += 1;
      att.last_attempt_at = Math.floor(Date.now() / 1000);

      const downloaderFn = opts.downloader || safeDownloadAttachmentAsset;
      const dlRes = await downloaderFn(att.source_url, mediaLabDir, sourceId, i, att.media_type, refererUrl, {
        maxBytes: perFileLimit,
      });

      if (dlRes.ok) {
        att.local_rel_path = dlRes.local_rel_path;
        att.mime_type = dlRes.mime_type;
        att.file_size_bytes = dlRes.file_size_bytes;
        att.width = dlRes.width ?? att.width;
        att.height = dlRes.height ?? att.height;
        att.duration_seconds = dlRes.duration_seconds ?? att.duration_seconds;
        att.sha256 = dlRes.sha256;
        att.download_state = 'downloaded';
        att.download_error = null;
        att.skip_reason = null;
        totalSavedBytes += dlRes.file_size_bytes;
        downloadsThisBatch += 1;
      } else if (dlRes.policy_skipped) {
        att.download_state = 'skipped_policy';
        att.skip_reason = dlRes.error;
        att.download_error = null;
      } else {
        att.download_state = 'failed';
        att.download_error = dlRes.error;
        att.skip_reason = null;
        if (dlRes.retry_after_seconds) {
          rateLimitedRetryAfter = Math.max(rateLimitedRetryAfter || 0, dlRes.retry_after_seconds);
        }
      }
    }
  }

  if (rateLimitedRetryAfter && opts.callBridge && opts.domain) {
    await opts.callBridge({
      op: 'set_domain_cooldown',
      domain: opts.domain,
      retry_after_seconds: rateLimitedRetryAfter,
      reason: 'attachment_http_429',
      last_error: `HTTP 429 Retry-After ${rateLimitedRetryAfter}s`,
    }).catch(() => {});
  }

  const summary: PersistenceSummary = {
    total_discovered: resolved.length,
    downloaded_count: resolved.filter((a) => a.download_state === 'downloaded' && Boolean(a.local_rel_path)).length,
    queued_count: resolved.filter((a) => a.download_state === 'queued').length,
    skipped_policy_count: resolved.filter((a) => a.download_state === 'skipped_policy').length,
    unavailable_stream_count: resolved.filter((a) => a.download_state === 'unavailable_stream').length,
    failed_count: resolved.filter((a) => a.download_state === 'failed').length,
    total_saved_bytes: totalSavedBytes,
    disk_free_bytes: getFreeDiskBytes(mediaLabDir),
  };

  return { attachments: resolved, summary, rateLimitedRetryAfter };
}

export function computeSeparatedStatuses(params: {
  sourceType: string;
  mTitle: string | null;
  mAuthor: string | null;
  mDesc: string | null;
  mThumb: string | null;
  webPayload: WebExtractionPayload | null;
  attachments: MediaAttachment[];
  summary: PersistenceSummary;
  authRequired: boolean;
  blockedExternal: boolean;
  rateLimited: boolean;
  diag: MissingAttachmentDiagnostics;
}): {
  metadata_status: MetadataStatus;
  text_status: TextStatus;
  attachment_discovery_status: AttachmentDiscoveryStatus;
  media_persistence_status: MediaPersistenceStatus;
  overall_status: UniversalMediaStatus;
} {
  const {
    sourceType,
    mTitle,
    mAuthor,
    mDesc,
    mThumb,
    webPayload,
    attachments,
    summary,
    authRequired,
    blockedExternal,
    rateLimited,
    diag,
  } = params;

  const hasMetadata = Boolean(mTitle || mDesc || mAuthor || mThumb);
  const metadata_status: MetadataStatus = hasMetadata
    ? mTitle && (mAuthor || mDesc || mThumb)
      ? 'extracted'
      : 'partial'
    : 'unavailable';

  const textWords = webPayload?.word_count || 0;
  const hasGoodText = textWords >= 15;
  const text_status: TextStatus = hasGoodText ? 'extracted' : webPayload?.clean_text ? 'partial' : 'unavailable';

  const images = attachments.filter((a) => a.media_type === 'image');
  const video_audio = attachments.filter((a) => a.media_type === 'video' || a.media_type === 'audio');
  const isMediaPrimary = sourceType === 'video' || sourceType === 'audio' || sourceType === 'image';
  const isVideoOrAudio = sourceType === 'video' || sourceType === 'audio';

  let attachment_discovery_status: AttachmentDiscoveryStatus;
  if (attachments.length > 0) {
    const partialDiscovery =
      (isVideoOrAudio && video_audio.length === 0) ||
      rateLimited ||
      (authRequired && (diag.yt_dlp_outcome.includes('authentication_required') || diag.gallery_dl_outcome.includes('authentication_required'))) ||
      (blockedExternal && (diag.yt_dlp_outcome.includes('bot_challenge') || diag.yt_dlp_outcome.includes('blocked_external')));
    attachment_discovery_status = partialDiscovery ? 'partial' : 'discovered';
  } else if (authRequired) {
    attachment_discovery_status = 'authentication_required';
  } else if (blockedExternal) {
    attachment_discovery_status = 'blocked_external';
  } else if (diag.media_absence_verdict === 'confirmed_text_only_after_multi_adapter') {
    attachment_discovery_status = 'none_found';
  } else {
    attachment_discovery_status = 'failed';
  }

  let media_persistence_status: MediaPersistenceStatus;
  if (attachments.length === 0) {
    if (authRequired) media_persistence_status = 'authentication_required';
    else if (blockedExternal) media_persistence_status = 'blocked_external';
    else media_persistence_status = 'none';
  } else if (summary.downloaded_count === summary.total_discovered && summary.total_discovered > 0) {
    media_persistence_status =
      isVideoOrAudio && video_audio.length === 0
        ? authRequired
          ? 'authentication_required'
          : blockedExternal
            ? 'blocked_external'
            : 'partial'
        : 'complete';
  } else if (summary.skipped_policy_count > 0 && summary.failed_count === 0 && summary.queued_count === 0) {
    media_persistence_status = summary.downloaded_count > 0 ? 'skipped_policy' : 'skipped_policy';
  } else if (summary.queued_count > 0 && summary.failed_count === 0) {
    media_persistence_status = summary.downloaded_count > 0 ? 'partial' : 'queued';
  } else if (summary.unavailable_stream_count === summary.total_discovered) {
    media_persistence_status = 'descriptor_only';
  } else if (summary.downloaded_count > 0) {
    media_persistence_status = 'partial';
  } else if (authRequired) {
    media_persistence_status = 'authentication_required';
  } else if (blockedExternal) {
    media_persistence_status = 'blocked_external';
  } else {
    media_persistence_status = 'failed';
  }

  // Strict overall acceptance status (Requirement D):
  // Only `fully_extracted` when all applicable requested content AND all required media assets are persisted locally.
  let overall_status: UniversalMediaStatus;
  const allDiscoveredPersisted = summary.total_discovered > 0 && summary.downloaded_count === summary.total_discovered;
  const confirmedNoMedia = summary.total_discovered === 0 && diag.media_absence_verdict === 'confirmed_text_only_after_multi_adapter';

  if (!hasMetadata && !hasGoodText && summary.total_discovered === 0) {
    if (authRequired) overall_status = 'authentication_required';
    else if (blockedExternal) overall_status = 'blocked_external';
    else overall_status = 'failed';
  } else if (authRequired && summary.downloaded_count === 0 && !hasGoodText) {
    overall_status = 'authentication_required';
  } else if (blockedExternal && summary.downloaded_count === 0 && !hasGoodText) {
    overall_status = 'blocked_external';
  } else if (isMediaPrimary) {
    if (isVideoOrAudio) {
      const hasDownloadedPlayable = video_audio.some((v) => v.download_state === 'downloaded' && Boolean(v.local_rel_path));
      if (hasDownloadedPlayable && allDiscoveredPersisted && hasMetadata && !authRequired && !blockedExternal) {
        overall_status = 'fully_extracted';
      } else if (summary.downloaded_count > 0 || video_audio.length > 0 || hasGoodText) {
        overall_status = 'partial';
      } else if (authRequired) {
        overall_status = 'authentication_required';
      } else if (blockedExternal) {
        overall_status = 'blocked_external';
      } else {
        overall_status = 'metadata_only';
      }
    } else {
      const hasDownloadedImg = images.some((i) => i.download_state === 'downloaded' && Boolean(i.local_rel_path));
      if (hasDownloadedImg && allDiscoveredPersisted && hasMetadata && !authRequired && !blockedExternal && !rateLimited) {
        overall_status = 'fully_extracted';
      } else if (summary.downloaded_count > 0 || images.length > 0 || hasGoodText) {
        overall_status = 'partial';
      } else if (authRequired) {
        overall_status = 'authentication_required';
      } else if (blockedExternal) {
        overall_status = 'blocked_external';
      } else {
        overall_status = 'metadata_only';
      }
    }
  } else {
    // website / article / social_post / social_profile
    if (hasMetadata && !authRequired && !blockedExternal && !rateLimited && (allDiscoveredPersisted || (confirmedNoMedia && hasGoodText))) {
      overall_status = 'fully_extracted';
    } else if (hasGoodText && !hasMetadata && summary.total_discovered === 0) {
      overall_status = 'content_only';
    } else if (hasMetadata && !hasGoodText && summary.total_discovered === 0) {
      overall_status = authRequired ? 'authentication_required' : blockedExternal ? 'blocked_external' : 'metadata_only';
    } else {
      overall_status = 'partial';
    }
  }

  return {
    metadata_status,
    text_status,
    attachment_discovery_status,
    media_persistence_status,
    overall_status,
  };
}

export async function runUniversalMediaExtraction(
  source: {
    id: number;
    capture_id: number;
    platform: string;
    source_type: string;
    original_input: string;
    normalized_url: string | null;
    linked_shortcode?: string | null;
    capture_title?: string | null;
  },
  deps: {
    callBridge: BridgeCallFn;
    mediaLabDir: string;
    downloadAssets?: boolean;
    allowPlaywrightFallback?: boolean;
    allowCloudFallback?: boolean;
    budgets?: Partial<UniversalExtractionBudgets>;
    previousResult?: UniversalMediaResult | null;
    retrySkippedPolicy?: boolean;
    cloudFallbackRunner?: (targetUrl: string, context: CloudFallbackChainContext) => Promise<CloudFallbackChainResult>;
    attachmentDownloader?: typeof safeDownloadAttachmentAsset;
  }
): Promise<UniversalMediaResult> {
  const checkedAt = Math.floor(Date.now() / 1000);
  const platform = (source.platform || 'web').toLowerCase();
  const targetUrl = source.normalized_url || source.original_input;
  const downloadAssets = deps.downloadAssets ?? true;
  const allowPlaywright = deps.allowPlaywrightFallback ?? true;
  const budgets = resolveUniversalBudgets(deps.budgets);
  const prevResult = deps.previousResult || null;
  const previousByUrl = new Map<string, MediaAttachment>((prevResult?.attachments || []).map((a) => [a.source_url, a]));

  const diag: MissingAttachmentDiagnostics = {
    initial_html_media_urls_found: 0,
    yt_dlp_checked: false,
    yt_dlp_outcome: 'not_applicable',
    gallery_dl_checked: false,
    gallery_dl_outcome: 'not_applicable',
    playwright_checked: false,
    playwright_outcome: 'not_needed',
    access_classification: 'ok',
    media_absence_verdict: 'html_only_no_media_detected_unverified',
    notes: [],
  };

  if (!targetUrl || !/^https?:\/\//i.test(targetUrl)) {
    const emptySummary: PersistenceSummary = {
      total_discovered: 0,
      downloaded_count: 0,
      queued_count: 0,
      skipped_policy_count: 0,
      unavailable_stream_count: 0,
      failed_count: 0,
      total_saved_bytes: 0,
      disk_free_bytes: getFreeDiskBytes(deps.mediaLabDir),
    };
    return {
      source_id: source.id,
      capture_id: source.capture_id,
      platform,
      source_type: source.source_type,
      status: 'unsupported',
      metadata_status: 'unavailable',
      text_status: 'unavailable',
      attachment_discovery_status: 'failed',
      media_persistence_status: 'none',
      adapter_used: 'validator',
      metadata: {
        status: 'unavailable',
        title: source.capture_title || null,
        description: null,
        author: null,
        author_url: null,
        site_name: null,
        canonical_url: null,
        published_at: null,
        language: null,
        thumbnail_url: null,
        http_status: null,
        provenance: {},
      },
      text: {
        status: 'unavailable',
        provider: null,
        clean_text: '',
        excerpt: null,
        word_count: 0,
        quality_score: null,
        quality_tier: null,
        product: null,
        provenance: {},
      },
      images: [],
      video_audio: [],
      attachments: [],
      diagnostics: { ...diag, access_classification: 'unsupported' },
      budgets,
      persistence_summary: emptySummary,
      media_count: 0,
      images_count: 0,
      video_audio_count: 0,
      text_word_count: 0,
      http_status: null,
      final_url: null,
      last_error: 'Source has no valid HTTP/HTTPS URL.',
      extracted_at: null,
      last_checked_at: checkedAt,
    };
  }

  const targetDomain = extractDomain(targetUrl) || platform;
  const adaptersUsed: string[] = [];
  const attachments: MediaAttachment[] = [];
  const seenUrls = new Set<string>();
  const addAttachment = (att: Partial<MediaAttachment> & { source_url: string; media_type: MediaAttachmentType; provenance: string }) => {
    const key = att.source_url;
    if (!key) return;
    if (seenUrls.has(key)) {
      // Preserve better persistence metadata if duplicate discovered across adapters
      const existing = attachments.find((a) => a.source_url === key);
      if (existing && !existing.local_rel_path && att.local_rel_path) {
        existing.local_rel_path = att.local_rel_path;
        existing.file_size_bytes = att.file_size_bytes ?? existing.file_size_bytes;
        existing.download_state = 'downloaded';
        existing.sha256 = att.sha256 ?? existing.sha256;
      }
      return;
    }
    seenUrls.add(key);
    attachments.push({
      order_index: attachments.length,
      media_type: att.media_type,
      mime_type: att.mime_type ?? guessMimeFromUrlOrExt(key, att.media_type),
      width: att.width ?? null,
      height: att.height ?? null,
      duration_seconds: att.duration_seconds ?? null,
      file_size_bytes: att.file_size_bytes ?? null,
      source_url: key,
      local_rel_path: att.local_rel_path ?? null,
      title_or_alt: att.title_or_alt ?? null,
      provenance: att.provenance,
      download_state: att.download_state ?? (att.local_rel_path ? 'downloaded' : 'queued'),
      download_error: att.download_error ?? null,
      skip_reason: att.skip_reason ?? null,
      attempt_count: att.attempt_count ?? 0,
      last_attempt_at: att.last_attempt_at ?? null,
      sha256: att.sha256 ?? null,
    });
  };

  let authRequired = false;
  let blockedExternal = false;
  let rateLimited = false;
  let fatalError: string | null = null;
  let httpStatus: number | null = null;
  let finalUrl: string | null = targetUrl;

  let mTitle: string | null = null;
  let mDesc: string | null = null;
  let mAuthor: string | null = null;
  let mAuthorUrl: string | null = null;
  let mSiteName: string | null = null;
  let mCanonical: string | null = null;
  let mPublished: string | null = null;
  let mLang: string | null = null;
  let mThumb: string | null = null;
  const metaProv: Record<string, string> = {};
  let webPayload: WebExtractionPayload | null = null;

  // Pre-check domain cooldown (especially for Tumblr) so we respect Retry-After across all adapters
  const cooldownKey = platform === 'tumblr' ? 'tumblr' : targetDomain;
  let preCooldownActive = false;
  let preCooldownData: { cooldown_until?: number; remaining_seconds?: number; reason?: string; last_error?: string } | null = null;
  if (GALLERYDL_UNIVERSAL_PLATFORMS.has(platform)) {
    const cdPre = await deps.callBridge<{
      ok?: boolean;
      active?: boolean;
      cooldown?: { cooldown_until?: number; remaining_seconds?: number; reason?: string; last_error?: string };
    }>({ op: 'get_domain_cooldown', domain: cooldownKey }).catch(() => ({ ok: false, data: {} as any }));
    if (cdPre.ok && cdPre.data?.active && cdPre.data?.cooldown) {
      preCooldownActive = true;
      preCooldownData = cdPre.data.cooldown;
    }
  }

  // Step 1: yt-dlp for video/audio platforms or social posts (skip hammering rate-limited Tumblr during cooldown)
  const shouldTryYtDlp =
    YTDLP_UNIVERSAL_PLATFORMS.has(platform) &&
    source.source_type !== 'social_profile' &&
    !(platform === 'tumblr' && preCooldownActive);
  let ytExtractedDesc: string | null = null;

  if (shouldTryYtDlp) {
    diag.yt_dlp_checked = true;
    const wantDownload =
      downloadAssets &&
      (source.source_type === 'video' ||
        source.source_type === 'audio' ||
        platform === 'tiktok' ||
        platform === 'x' ||
        platform === 'facebook' ||
        platform === 'bluesky' ||
        platform === 'reddit' ||
        platform === 'instagram');

    let ytRes = await extractWithYtDlpAdapter(targetUrl, source.id, deps.mediaLabDir, {
      downloadMedia: wantDownload,
      budgets,
      previousAttachments: prevResult?.attachments || [],
    });

    // Vimeo public fallback: if vimeo.com web client requires login, query documented public oEmbed + player embed URL
    if (platform === 'vimeo' && (!ytRes.ok || ytRes.access_status === 'authentication_required')) {
      const vimeoOe = await extractVimeoPublicOEmbed(targetUrl);
      if (vimeoOe.ok) {
        adaptersUsed.push('vimeo_oembed');
        if (vimeoOe.title && !mTitle) { mTitle = vimeoOe.title; metaProv.title = 'vimeo_oembed'; }
        if (vimeoOe.description && !mDesc) { mDesc = cleanText(vimeoOe.description, 500); metaProv.description = 'vimeo_oembed'; }
        if (vimeoOe.author && !mAuthor) { mAuthor = vimeoOe.author; metaProv.author = 'vimeo_oembed'; }
        if (vimeoOe.author_url && !mAuthorUrl) { mAuthorUrl = vimeoOe.author_url; metaProv.author_url = 'vimeo_oembed'; }
        if (vimeoOe.published_at && !mPublished) { mPublished = vimeoOe.published_at; metaProv.published_at = 'vimeo_oembed'; }
        if (vimeoOe.thumbnail_url && !mThumb) { mThumb = vimeoOe.thumbnail_url; metaProv.thumbnail_url = 'vimeo_oembed'; }
        if (vimeoOe.text) ytExtractedDesc = vimeoOe.text;
        if (vimeoOe.player_url) {
          const playerYt = await extractWithYtDlpAdapter(vimeoOe.player_url, source.id, deps.mediaLabDir, {
            downloadMedia: wantDownload,
            budgets,
            previousAttachments: prevResult?.attachments || [],
            refererUrl: targetUrl,
          });
          const hasOpenStream = playerYt.attachments.some(
            (a) => (a.media_type === 'video' || a.media_type === 'audio') && a.download_state !== 'unavailable_stream'
          );
          if (playerYt.ok && playerYt.attachments.some((a) => a.media_type === 'video' || a.media_type === 'audio')) {
            ytRes = playerYt;
            if (hasOpenStream) {
              diag.notes.push(
                `Vimeo web client required login; recovered public playable streams via documented Vimeo oEmbed player (${vimeoOe.player_url}).`
              );
            } else {
              diag.notes.push(
                `Vimeo web client required login; documented oEmbed player (${vimeoOe.player_url}) exposed HLS metadata & thumbnail, but streams are DRM-protected (cbcs) and cannot be persisted.`
              );
            }
          } else {
            diag.notes.push(
              `Vimeo video remains login-restricted even on public embed (${playerYt.error || ytRes.error || 'auth required'}); preserved oEmbed metadata.`
            );
          }
        }
      }
    }

    // YouTube public oEmbed enrichment & clean description preservation
    if (platform === 'youtube') {
      const ytOe = await extractYouTubePublicOEmbed(targetUrl);
      if (ytOe.ok) {
        adaptersUsed.push('youtube_oembed');
        if (ytOe.title && !mTitle) { mTitle = ytOe.title; metaProv.title = 'youtube_oembed'; }
        if (ytOe.author && !mAuthor) { mAuthor = ytOe.author; metaProv.author = 'youtube_oembed'; }
        if (ytOe.author_url && !mAuthorUrl) { mAuthorUrl = ytOe.author_url; metaProv.author_url = 'youtube_oembed'; }
        if (ytOe.thumbnail_url && !mThumb) { mThumb = ytOe.thumbnail_url; metaProv.thumbnail_url = 'youtube_oembed'; }
      }
    }

    diag.video_acquisition = ytRes.video_telemetry;
    if (ytRes.description) ytExtractedDesc = ytExtractedDesc || ytRes.description;

    if (ytRes.ok) {
      adaptersUsed.push(`yt-dlp:${ytRes.extractor || platform}`);
      if (ytRes.title) { mTitle = ytRes.title; metaProv.title = `yt_dlp:${ytRes.extractor || 'meta'}`; }
      if (ytRes.description) { mDesc = cleanText(ytRes.description, 500); metaProv.description = `yt_dlp:${ytRes.extractor || 'meta'}`; }
      if (ytRes.author) { mAuthor = ytRes.author; metaProv.author = `yt_dlp:${ytRes.extractor || 'meta'}`; }
      if (ytRes.author_url) { mAuthorUrl = ytRes.author_url; metaProv.author_url = `yt_dlp:${ytRes.extractor || 'meta'}`; }
      if (ytRes.upload_date) { mPublished = ytRes.upload_date; metaProv.published_at = `yt_dlp:${ytRes.extractor || 'meta'}`; }
      if (ytRes.thumbnail_url) { mThumb = cleanMediaUrlEntities(ytRes.thumbnail_url); metaProv.thumbnail_url = `yt_dlp:${ytRes.extractor || 'meta'}`; }
      for (const att of ytRes.attachments) addAttachment(att);

      if (ytRes.access_status !== 'ok') {
        diag.yt_dlp_outcome = `${ytRes.access_status}:${(ytRes.error || 'thumbnail_only').slice(0, 140)}`;
        diag.access_classification = ytRes.access_status;
        if (ytRes.access_status === 'authentication_required') authRequired = true;
        else if (ytRes.access_status === 'rate_limited') rateLimited = true;
        else blockedExternal = true;
        if (ytRes.error) fatalError = ytRes.error;
      } else {
        diag.yt_dlp_outcome = `ok:${ytRes.attachments.length}_items`;
      }
    } else {
      diag.yt_dlp_outcome = `${ytRes.access_status}:${(ytRes.error || '').slice(0, 140)}`;
      diag.access_classification = ytRes.access_status;
      if (ytRes.access_status === 'authentication_required') authRequired = true;
      else if (ytRes.access_status === 'rate_limited') rateLimited = true;
      else if (ytRes.access_status === 'bot_challenge' || ytRes.access_status === 'blocked_external') blockedExternal = true;
      if (ytRes.error) fatalError = ytRes.error;
    }
  }

  // Step 1b: Bluesky documented public ATProto AppView API
  if (platform === 'bluesky' && source.source_type === 'social_post') {
    const bsky = await extractBlueskyPublicPost(targetUrl);
    if (bsky.ok) {
      adaptersUsed.push('bluesky_public_api');
      if (bsky.title && !mTitle) { mTitle = bsky.title; metaProv.title = 'bluesky_public_api'; }
      if (bsky.text && !mDesc) { mDesc = cleanText(bsky.text, 500); metaProv.description = 'bluesky_public_api'; }
      if (bsky.author && !mAuthor) { mAuthor = bsky.author; metaProv.author = 'bluesky_public_api'; }
      if (bsky.author_url && !mAuthorUrl) { mAuthorUrl = bsky.author_url; metaProv.author_url = 'bluesky_public_api'; }
      if (bsky.published_at && !mPublished) { mPublished = bsky.published_at; metaProv.published_at = 'bluesky_public_api'; }
      for (const att of bsky.attachments) addAttachment(att);
      if (bsky.text) {
        const words = bsky.text.trim().split(/\s+/).filter(Boolean).length;
        webPayload = {
          status: words >= 5 ? 'extracted' : 'partial',
          provider: 'bluesky_public_api',
          title: bsky.title,
          author: bsky.author,
          site_name: 'Bluesky',
          canonical_url: targetUrl,
          published_at: bsky.published_at,
          language: 'en',
          excerpt: cleanText(bsky.text, 280),
          clean_text: bsky.text,
          word_count: words,
          reading_time_min: 1,
          structure_json: {
            headings: [],
            paragraph_count: 1,
            list_item_count: 0,
            code_block_count: 0,
            table_count: 0,
          },
          links_json: [],
          media_refs_json: [],
          social_meta_json: null,
          provenance_json: { clean_text: 'bluesky_public_api', title: 'bluesky_public_api', author: 'bluesky_public_api' },
          http_status: 200,
          final_url: targetUrl,
          cache_ttl_seconds: 86400,
          cached_until: checkedAt + 86400,
          extracted_at: checkedAt,
          last_checked_at: checkedAt,
          last_error: null,
          preserved_previous: false,
        };
      }
      if (bsky.text || bsky.attachments.length > 0) fatalError = null;
    }
  }

  // Step 1c: Tumblr documented public oEmbed + NPF embed endpoint (cache-first & zero-API-hammering)
  let tumblrOEmbedHandled = false;
  if (platform === 'tumblr') {
    const tumblrOe = await extractTumblrPublicOEmbed(targetUrl);
    if (tumblrOe.ok) {
      adaptersUsed.push(tumblrOe.provider);
      if (tumblrOe.title && !mTitle) { mTitle = tumblrOe.title; metaProv.title = tumblrOe.provider; }
      if (tumblrOe.author) { mAuthor = tumblrOe.author; metaProv.author = tumblrOe.provider; }
      if (tumblrOe.author_url) { mAuthorUrl = tumblrOe.author_url; metaProv.author_url = tumblrOe.provider; }
      if (tumblrOe.published_at) { mPublished = tumblrOe.published_at; metaProv.published_at = tumblrOe.provider; }
      if (tumblrOe.description && !mDesc) { mDesc = tumblrOe.description; metaProv.description = tumblrOe.provider; }
      for (const att of tumblrOe.attachments) addAttachment(att);
      if (tumblrOe.text) {
        const words = tumblrOe.text.trim().split(/\s+/).filter(Boolean).length;
        webPayload = {
          status: words >= 10 ? 'extracted' : 'partial',
          provider: tumblrOe.provider,
          title: mTitle || tumblrOe.title,
          author: tumblrOe.author,
          site_name: 'Tumblr',
          canonical_url: targetUrl,
          published_at: tumblrOe.published_at,
          language: 'en',
          excerpt: cleanText(tumblrOe.text, 280),
          clean_text: tumblrOe.text,
          word_count: words,
          reading_time_min: Math.max(1, Math.round(words / 220)),
          structure_json: {
            headings: [],
            paragraph_count: tumblrOe.text.split(/\n\n+/).length,
            list_item_count: 0,
            code_block_count: 0,
            table_count: 0,
          },
          links_json: [],
          media_refs_json: [],
          social_meta_json: null,
          provenance_json: { clean_text: tumblrOe.provider, author: tumblrOe.provider, published_at: tumblrOe.provider },
          http_status: 200,
          final_url: targetUrl,
          cache_ttl_seconds: 86400,
          cached_until: checkedAt + 86400,
          extracted_at: checkedAt,
          last_checked_at: checkedAt,
          last_error: null,
          preserved_previous: false,
        };
        mSiteName = 'Tumblr';
        mCanonical = targetUrl;
        httpStatus = 200;
        tumblrOEmbedHandled = true;
      }
      if (tumblrOe.thumbnail_url && !mThumb && !(prevResult && prevResult.attachments.length > 0)) {
        mThumb = tumblrOe.thumbnail_url;
        metaProv.thumbnail_url = `${tumblrOe.provider}:avatar`;
      }
    }
  }

  // Step 2: gallery-dl with respectful domain cooldown & cache check
  const hasRealVideoOrImage = attachments.some(
    (a) => a.media_type === 'video' || (a.media_type === 'image' && !a.provenance.endsWith(':thumbnail'))
  );
  const shouldTryGalleryDl =
    GALLERYDL_UNIVERSAL_PLATFORMS.has(platform) &&
    (!hasRealVideoOrImage ||
      source.source_type === 'image' ||
      platform === 'flickr' ||
      platform === 'deviantart' ||
      platform === 'pixiv' ||
      platform === 'imgur' ||
      platform === 'tumblr' ||
      platform === 'pinterest' ||
      platform === 'reddit' ||
      platform === 'bluesky' ||
      platform === 'instagram');

  if (shouldTryGalleryDl) {
    diag.gallery_dl_checked = true;
    if (preCooldownActive && preCooldownData) {
      const cd = preCooldownData;
      rateLimited = true;
      diag.access_classification = 'rate_limited';
      diag.cooldown_active = true;
      diag.cooldown_until = cd.cooldown_until ?? null;
      diag.retry_after_seconds = cd.remaining_seconds ?? null;
      diag.gallery_dl_outcome = `cooldown_active:retry_after_${cd.remaining_seconds || 0}s`;
      diag.notes.push(
        `Domain cooldown active for ${cooldownKey} (${cd.remaining_seconds || 0}s remaining); skipped hammering API and using cached/public oEmbed fallback.`
      );
      if (cd.last_error && !fatalError) fatalError = cd.last_error;
      // Preserve any previously extracted attachments & cached text during cooldown
      if (prevResult && prevResult.attachments.length > 0) {
        for (const pa of prevResult.attachments) addAttachment(pa);
        diag.notes.push(`Preserved ${prevResult.attachments.length} cached attachment(s) while cooldown is active.`);
      }
      if (!webPayload && prevResult?.text?.clean_text) {
        webPayload = {
          status: prevResult.text.status === 'extracted' ? 'extracted' : 'partial',
          provider: prevResult.text.provider || 'cached_previous',
          title: prevResult.metadata?.title || mTitle,
          author: prevResult.metadata?.author || mAuthor,
          site_name: prevResult.metadata?.site_name || mSiteName,
          canonical_url: prevResult.metadata?.canonical_url || targetUrl,
          published_at: prevResult.metadata?.published_at || mPublished,
          language: prevResult.metadata?.language || mLang,
          excerpt: prevResult.text.excerpt,
          clean_text: prevResult.text.clean_text,
          word_count: prevResult.text.word_count,
          reading_time_min: Math.max(1, Math.round((prevResult.text.word_count || 0) / 220)),
          structure_json: { headings: [], paragraph_count: 1, list_item_count: 0, code_block_count: 0, table_count: 0 },
          links_json: [],
          media_refs_json: [],
          social_meta_json: null,
          provenance_json: prevResult.text.provenance || {},
          http_status: prevResult.http_status,
          final_url: prevResult.final_url || targetUrl,
          cache_ttl_seconds: 86400,
          cached_until: checkedAt + 86400,
          extracted_at: prevResult.extracted_at,
          last_checked_at: checkedAt,
          last_error: prevResult.last_error,
          preserved_previous: true,
        };
      }
    } else {
      const gdlRes = await extractWithGalleryDlAdapter(deps.callBridge, targetUrl, source.id, {
        download: downloadAssets,
        reuseExisting: true,
        maxItems: Math.min(budgets.max_queue_items, 60),
      });
      if (gdlRes.ok && Array.isArray(gdlRes.attachments) && gdlRes.attachments.length > 0) {
        adaptersUsed.push(`gallery-dl:${gdlRes.extractor || platform}`);
        diag.gallery_dl_outcome = `ok:${gdlRes.attachments.length}_items`;
        // Cooldown expired & gallery-dl succeeded -> clear any prior cooldown record cleanly
        await deps.callBridge({ op: 'clear_domain_cooldown', domain: cooldownKey }).catch(() => {});
        for (const att of gdlRes.attachments) {
          if (!att.source_url || !att.media_type) continue;
          addAttachment({
            ...att,
            source_url: att.source_url,
            media_type: att.media_type,
            provenance: att.provenance || `gallery_dl:${gdlRes.extractor || platform}`,
            download_state: att.local_rel_path ? 'downloaded' : 'queued',
          });
        }
        if (gdlRes.metadata?.title && !mTitle) { mTitle = gdlRes.metadata.title; metaProv.title = `gallery_dl:${gdlRes.extractor || 'meta'}`; }
        if (gdlRes.metadata?.description && !mDesc) { mDesc = gdlRes.metadata.description; metaProv.description = `gallery_dl:${gdlRes.extractor || 'meta'}`; }
        if (gdlRes.metadata?.author && !mAuthor) { mAuthor = gdlRes.metadata.author; metaProv.author = `gallery_dl:${gdlRes.extractor || 'meta'}`; }
        if (gdlRes.metadata?.date && !mPublished) { mPublished = gdlRes.metadata.date; metaProv.published_at = `gallery_dl:${gdlRes.extractor || 'meta'}`; }
      } else {
        const st = gdlRes.access_status || 'failed';
        diag.gallery_dl_outcome = `${st}:${(gdlRes.error || '').slice(0, 120)}`;
        if (st === 'authentication_required') {
          authRequired = true;
          if (diag.access_classification === 'ok') diag.access_classification = 'authentication_required';
        } else if (st === 'rate_limited') {
          rateLimited = true;
          diag.access_classification = 'rate_limited';
          const retryAfter = gdlRes.retry_after_seconds || extractRetryAfterSeconds(gdlRes.error || '');
          const setCd = await deps.callBridge<{ cooldown?: { cooldown_until?: number } }>({
            op: 'set_domain_cooldown',
            domain: cooldownKey,
            retry_after_seconds: retryAfter || 900,
            reason: 'gallery_dl_rate_limited',
            last_error: gdlRes.error || 'Rate limited by external API',
          }).catch(() => ({ ok: false, data: {} as any }));
          diag.cooldown_active = true;
          diag.retry_after_seconds = retryAfter || 900;
          diag.cooldown_until = setCd.data?.cooldown?.cooldown_until ?? checkedAt + (retryAfter || 900);
          diag.notes.push(`Recorded cooldown for ${cooldownKey} (${diag.retry_after_seconds}s) after external rate limit.`);
          if (prevResult && prevResult.attachments.length > 0 && attachments.length === 0) {
            for (const pa of prevResult.attachments) addAttachment(pa);
            diag.notes.push(`Preserved ${prevResult.attachments.length} cached attachment(s) after external rate limit.`);
          }
        } else if (st === 'blocked_external') {
          blockedExternal = true;
          if (diag.access_classification === 'ok') diag.access_classification = 'blocked_external';
        }
        if (gdlRes.error && gdlRes.available !== false && st !== 'unsupported' && !fatalError) fatalError = gdlRes.error;
      }
    }
  }

  // Step 3: Existing Stage 1F Trafilatura + Readability + JSON-LD + HTML extractor
  if (!webPayload) {
    const webSource: SourceForWebLab = {
      id: source.id,
      capture_id: source.capture_id,
      platform,
      source_type: ['website', 'article', 'social_post', 'social_profile'].includes(source.source_type)
        ? source.source_type
        : 'website',
      original_input: source.original_input,
      normalized_url: source.normalized_url,
      linked_shortcode: source.linked_shortcode || null,
      capture_input_kind: 'url',
      capture_title: source.capture_title || null,
      ig_author: null,
      ig_author_name: null,
      ig_caption: null,
      ig_permalink: null,
      ig_published_at: null,
      ig_thumb_path: null,
    };
    const webOutcome = await extractWebOrSocialContent(webSource, {
      previous: null,
      force: true,
      trafilatura: (inp) => runTrafilaturaViaBridge(deps.callBridge, inp),
    });
    webPayload = webOutcome.payload;
    httpStatus = webPayload.http_status ?? httpStatus;
    finalUrl = webPayload.final_url || finalUrl;

    if (webPayload.provider && (webPayload.status === 'extracted' || webPayload.status === 'partial')) {
      adaptersUsed.push(webPayload.provider);
    }
    diag.initial_html_media_urls_found = Array.isArray(webPayload.media_refs_json) ? webPayload.media_refs_json.length : 0;

    if (webPayload.http_status === 401) authRequired = true;
    if (webPayload.http_status === 429) {
      rateLimited = true;
      diag.access_classification = 'rate_limited';
    }
    if (webPayload.http_status === 403) blockedExternal = true;
    if (webPayload.last_error && /login|sign in|authentication/i.test(webPayload.last_error)) authRequired = true;
    if (webPayload.last_error && /bot|challenge|cloudflare|captcha|403/i.test(webPayload.last_error)) blockedExternal = true;

    const lowerWebTitle = (webPayload.title || '').trim().toLowerCase();
    const lowerFinalUrl = (finalUrl || '').toLowerCase();
    const isLoginWallPage =
      lowerFinalUrl.includes('/login') ||
      lowerFinalUrl.includes('/accounts/login') ||
      lowerFinalUrl.includes('/authwall') ||
      /^log\s*in\s+(to|into)\s+(facebook|instagram|x|tiktok|linkedin)/i.test(lowerWebTitle) ||
      /^login\s*[•|\-]\s*instagram$/i.test(lowerWebTitle);

    if (isLoginWallPage) {
      authRequired = true;
      diag.access_classification = 'authentication_required';
      diag.notes.push(`Target redirected to login wall (${finalUrl}); boilerplate login assets excluded.`);
      webPayload = {
        ...webPayload,
        status: 'partial',
        clean_text: '',
        excerpt: null,
        word_count: 0,
        media_refs_json: [],
        last_error: webPayload.last_error || `Target redirected to login wall (${finalUrl}).`,
      };
    } else {
      if (webPayload.title && !mTitle) { mTitle = webPayload.title; metaProv.title = webPayload.provenance_json.title || webPayload.provider || 'html_meta'; }
      if (webPayload.excerpt && !mDesc) { mDesc = webPayload.excerpt; metaProv.description = 'web_extractor.excerpt'; }
      if (webPayload.author && !mAuthor) { mAuthor = webPayload.author; metaProv.author = webPayload.provenance_json.author || 'web_extractor'; }
      if (webPayload.site_name && !mSiteName) { mSiteName = webPayload.site_name; metaProv.site_name = webPayload.provenance_json.site_name || 'web_extractor'; }
      if (webPayload.canonical_url && !/\/undefined$/i.test(webPayload.canonical_url) && !mCanonical) {
        mCanonical = webPayload.canonical_url;
        metaProv.canonical_url = webPayload.provenance_json.canonical_url || 'link:canonical';
      }
      if (webPayload.published_at && !mPublished) { mPublished = webPayload.published_at; metaProv.published_at = webPayload.provenance_json.published_at || 'web_extractor'; }
      if (webPayload.language && !mLang) { mLang = webPayload.language; metaProv.language = webPayload.provenance_json.language || 'web_extractor'; }
    }
  }

  // Prefer real video/embed description over YouTube shell boilerplate or short Vimeo HTML snippets
  if (ytExtractedDesc && webPayload) {
    const cleanW = webPayload.clean_text || '';
    const isYtBoilerplate = platform === 'youtube' && /enjoy the videos and music you love, upload original content/i.test(cleanW);
    const descWords = ytExtractedDesc.trim().split(/\s+/).filter(Boolean).length;
    if (isYtBoilerplate || (descWords > (webPayload.word_count || 0) && (platform === 'vimeo' || platform === 'youtube'))) {
      webPayload = {
        ...webPayload,
        status: descWords >= 15 ? 'extracted' : 'partial',
        provider: platform === 'vimeo' ? 'vimeo_oembed' : 'yt_dlp:Youtube:description',
        clean_text: ytExtractedDesc,
        excerpt: cleanText(ytExtractedDesc, 280),
        word_count: descWords,
        provenance_json: {
          ...webPayload.provenance_json,
          clean_text: platform === 'vimeo' ? 'vimeo_oembed.description' : 'yt_dlp.description',
        },
      };
    }
  }
  if (platform === 'youtube' && (!mCanonical || /\/undefined$/i.test(mCanonical))) {
    mCanonical = targetUrl;
    metaProv.canonical_url = 'normalized_source_url';
  }

  // Enqueue initial HTML/oEmbed discovered media_refs without hardcoded 8-item cap
  const existingNonThumbAttachments = attachments.filter((a) => !a.provenance.endsWith(':thumbnail'));
  if (existingNonThumbAttachments.length === 0 && Array.isArray(webPayload?.media_refs_json) && webPayload.media_refs_json.length > 0) {
    for (const mref of webPayload.media_refs_json) {
      const mUrl = sanitizeAndNormalizeUrl(cleanMediaUrlEntities(mref.url), finalUrl || targetUrl);
      if (!mUrl) continue;
      if (isLikelyUiNoiseImage({ url: mUrl })) continue;
      addAttachment({
        media_type: mref.type,
        mime_type: guessMimeFromUrlOrExt(mUrl, mref.type),
        source_url: mUrl,
        title_or_alt: mref.alt || null,
        provenance: `${webPayload?.provider || 'html_dom'}:media_ref`,
        download_state: 'queued',
      });
    }
  }

  // Step 4: Optional Playwright public JS-rendered fallback ONLY when needed (skip on Tumblr when oEmbed NPF already handled cleanly)
  const nonThumbCountBeforePw = attachments.filter((a) => !a.provenance.endsWith(':thumbnail')).length;
  const needsPlaywright =
    allowPlaywright &&
    !authRequired &&
    !tumblrOEmbedHandled &&
    PLAYWRIGHT_ELIGIBLE_PLATFORMS.has(platform) &&
    httpStatus !== 404 &&
    ((webPayload?.word_count || 0) < 20 || nonThumbCountBeforePw <= 1);

  if (needsPlaywright) {
    diag.playwright_checked = true;
    const pw = await inspectWithPlaywrightFallback(deps.callBridge, targetUrl, 20_000);
    if (pw.ok && pw.html) {
      adaptersUsed.push('playwright_dom');
      httpStatus = pw.http_status ?? httpStatus;
      finalUrl = pw.final_url || finalUrl;

      const pwFinalLow = (pw.final_url || '').toLowerCase();
      const pwTitleLow = (pw.title || '').toLowerCase();
      const pwWall = detectBotChallengeOrLoginWall(pw.html, pw.final_url || targetUrl);
      const pwLoginRedirect =
        pwFinalLow.includes('/login') ||
        pwFinalLow.includes('/accounts/login') ||
        /^log\s*in\s+(to|into)\b/i.test(pwTitleLow);

      if (pwWall.blocked || pwLoginRedirect) {
        const reasonText = pwLoginRedirect
          ? `Playwright redirected to login wall (${pw.final_url})`
          : pwWall.reason || 'Access restricted';
        const isLogin = pwLoginRedirect || /log[\s_-]?in|sign[\s_-]?in|auth/i.test(reasonText);
        if (isLogin) {
          authRequired = true;
          diag.access_classification = 'authentication_required';
        } else {
          blockedExternal = true;
          if (diag.access_classification === 'ok') diag.access_classification = 'blocked_external';
        }
        diag.playwright_outcome = `${isLogin ? 'login_wall' : 'bot_block'}:${reasonText}`;
        diag.notes.push(`Playwright observed ${isLogin ? 'login wall' : 'bot challenge'}: ${reasonText}`);
      } else {
        if ((webPayload?.word_count || 0) < 20) {
          const pwTraf = await runTrafilaturaViaBridge(deps.callBridge, {
            html: pw.html,
            url: pw.final_url || targetUrl,
            favor_precision: true,
            include_tables: true,
          });
          const pwHtmlMeta = extractHtmlMetadata(pw.html, pw.final_url || targetUrl);
          if (pwHtmlMeta.official_title && !mTitle) {
            mTitle = pwHtmlMeta.official_title;
            metaProv.title = 'playwright:html_meta';
          } else if (pw.title && !mTitle) {
            mTitle = cleanText(pw.title, 260);
            metaProv.title = 'playwright:document_title';
          }
          if (pwHtmlMeta.description && !mDesc) {
            mDesc = pwHtmlMeta.description;
            metaProv.description = 'playwright:html_meta';
          }
          if (pwTraf?.ok && pwTraf.text && pwTraf.text.split(/\s+/).length > (webPayload?.word_count || 0)) {
            const pwWords = pwTraf.text.trim().split(/\s+/).filter(Boolean).length;
            webPayload = {
              ...webPayload!,
              status: pwWords >= 15 ? 'extracted' : 'partial',
              provider: 'playwright+trafilatura',
              title: mTitle || pwTraf.title || webPayload!.title,
              author: mAuthor || pwTraf.author || webPayload!.author,
              site_name: mSiteName || pwTraf.sitename || webPayload!.site_name,
              clean_text: pwTraf.text.slice(0, 24_000),
              excerpt: cleanText(pwTraf.description || pwTraf.text, 280),
              word_count: pwWords,
              reading_time_min: Math.max(1, Math.round(pwWords / 220)),
              provenance_json: {
                ...webPayload!.provenance_json,
                clean_text: 'playwright+trafilatura',
              },
            };
            adaptersUsed.push('trafilatura');
          }
        }

        const pwMediaUrlsCount =
          (pw.dom_videos?.length || 0) + (pw.dom_audios?.length || 0) + (pw.dom_images?.length || 0);
        diag.playwright_outcome = `ok:status=${pw.http_status || 200},dom_media=${pwMediaUrlsCount}`;

        if (nonThumbCountBeforePw === 0 || (pwMediaUrlsCount > nonThumbCountBeforePw && nonThumbCountBeforePw <= 2)) {
          for (const v of pw.dom_videos || []) {
            const u = sanitizeAndNormalizeUrl(v.url, finalUrl || targetUrl);
            if (!u) continue;
            addAttachment({
              media_type: 'video',
              mime_type: guessMimeFromUrlOrExt(u, 'video'),
              width: v.width,
              height: v.height,
              duration_seconds: v.duration,
              source_url: u,
              title_or_alt: 'Rendered video element',
              provenance: 'playwright_dom:video',
              download_state: 'queued',
            });
          }
          for (const a of pw.dom_audios || []) {
            const u = sanitizeAndNormalizeUrl(a.url, finalUrl || targetUrl);
            if (!u) continue;
            addAttachment({
              media_type: 'audio',
              mime_type: guessMimeFromUrlOrExt(u, 'audio'),
              duration_seconds: a.duration,
              source_url: u,
              title_or_alt: 'Rendered audio element',
              provenance: 'playwright_dom:audio',
              download_state: 'queued',
            });
          }
          const filteredImgs = (pw.dom_images || []).filter((img) => !isLikelyUiNoiseImage(img));
          const imgsPool = filteredImgs.length > 0 ? filteredImgs : pw.dom_images || [];
          for (const img of imgsPool) {
            const u = sanitizeAndNormalizeUrl(img.url, finalUrl || targetUrl);
            if (!u) continue;
            addAttachment({
              media_type: 'image',
              mime_type: guessMimeFromUrlOrExt(u, 'image'),
              width: img.width,
              height: img.height,
              source_url: u,
              title_or_alt: img.alt || null,
              provenance: 'playwright_dom:img',
              download_state: 'queued',
            });
          }
          for (const mm of pw.dom_meta_media || []) {
            const u = sanitizeAndNormalizeUrl(mm.content, finalUrl || targetUrl);
            if (!u) continue;
            const mType: MediaAttachmentType = mm.prop.includes('video') ? 'video' : 'image';
            addAttachment({
              media_type: mType,
              mime_type: guessMimeFromUrlOrExt(u, mType),
              source_url: u,
              title_or_alt: mTitle || 'OpenGraph media',
              provenance: `playwright_dom:${mm.prop}`,
              download_state: 'queued',
            });
          }
        }
      }
    } else {
      diag.playwright_outcome = `failed:${(pw.error || 'unknown').slice(0, 140)}`;
      if (pw.blocked_ssrf) fatalError = pw.error || 'Blocked SSRF';
    }
  }

  // Step 4.5: Tier 2 free-tier cloud fallback (ONLY when Tier 1 is blocked or empty JS shell)
  let cloudFallbackProvider: string | null = null;
  let cloudFallbackCreditsEstimated = 0;
  let cloudFallbackAttempts: CloudFallbackAttempt[] = [];
  const allowCloudFallback = deps.allowCloudFallback ?? true;
  const hasCloudRunner = Boolean(deps.cloudFallbackRunner) || isCloudFallbackConfigured();
  const preFallbackTextLen = (webPayload?.clean_text || '').trim().length;
  const isTier1BlockedStatus =
    httpStatus === 403 || httpStatus === 412 || httpStatus === 429 || httpStatus === 999;
  const needsCloudFallback =
    authRequired ||
    blockedExternal ||
    rateLimited ||
    isTier1BlockedStatus ||
    (preFallbackTextLen < 80 && attachments.length === 0);

  if (allowCloudFallback && hasCloudRunner && needsCloudFallback) {
    const runner = deps.cloudFallbackRunner || runCloudFallbackChain;
    const tier1Status = authRequired
      ? 'authentication_required'
      : blockedExternal
        ? 'blocked_external'
        : rateLimited
          ? 'rate_limited'
          : isTier1BlockedStatus
            ? `http_${httpStatus}`
            : 'empty_or_js_shell';
    const fb = await runner(targetUrl, {
      platform,
      tier1Status,
      tier1Error: fatalError || webPayload?.last_error || null,
    }).catch((err): CloudFallbackChainResult => ({
      ok: false,
      provider: null,
      title: null,
      description: null,
      author: null,
      siteName: null,
      canonicalUrl: null,
      publishedAt: null,
      language: null,
      text: '',
      wordCount: 0,
      imageUrls: [],
      videoUrls: [],
      product: null,
      rawMetadata: {},
      creditsEstimated: 0,
      attempts: [{ provider: 'cloud_fallback', ok: false, reason: err instanceof Error ? err.message.slice(0, 180) : String(err) }],
    }));

    cloudFallbackProvider = fb.ok ? fb.provider : null;
    cloudFallbackCreditsEstimated = fb.creditsEstimated || 0;
    cloudFallbackAttempts = fb.attempts || [];

    if (fb.ok && fb.provider) {
      const fbLabel = `cloud_fallback:${fb.provider}`;
      adaptersUsed.push(fbLabel);
      if (fb.title && !mTitle) { mTitle = fb.title; metaProv.title = fbLabel; }
      if (fb.description && !mDesc) { mDesc = fb.description; metaProv.description = fbLabel; }
      if (fb.author && !mAuthor) { mAuthor = fb.author; metaProv.author = fbLabel; }
      if (fb.siteName && !mSiteName) { mSiteName = fb.siteName; metaProv.site_name = fbLabel; }
      if (fb.canonicalUrl && !mCanonical) { mCanonical = fb.canonicalUrl; metaProv.canonical_url = fbLabel; }
      if (fb.publishedAt && !mPublished) { mPublished = fb.publishedAt; metaProv.published_at = fbLabel; }
      if (fb.language && !mLang) { mLang = fb.language; metaProv.language = fbLabel; }

      if (fb.text && fb.wordCount > (webPayload?.word_count || 0)) {
        webPayload = {
          ...(webPayload || {
            status: 'partial' as const,
            provider: fbLabel,
            title: mTitle,
            author: mAuthor,
            site_name: mSiteName,
            canonical_url: mCanonical,
            published_at: mPublished,
            language: mLang,
            excerpt: null,
            clean_text: '',
            word_count: 0,
            reading_time_min: 1,
            structure_json: { headings: [], paragraph_count: 1, list_item_count: 0, code_block_count: 0, table_count: 0 },
            links_json: [],
            media_refs_json: [],
            social_meta_json: null,
            provenance_json: {},
            http_status: httpStatus,
            final_url: finalUrl,
            cache_ttl_seconds: 86400,
            cached_until: checkedAt + 86400,
            extracted_at: checkedAt,
            last_checked_at: checkedAt,
            last_error: null,
            preserved_previous: false,
          }),
          status: fb.wordCount >= 15 ? 'extracted' : 'partial',
          provider: fbLabel,
          title: mTitle || fb.title,
          author: mAuthor || fb.author,
          site_name: mSiteName || fb.siteName,
          clean_text: fb.text.slice(0, 24_000),
          excerpt: cleanText(fb.description || fb.text, 280),
          word_count: fb.wordCount,
          reading_time_min: Math.max(1, Math.round(fb.wordCount / 220)),
          structure_json: {
            ...(webPayload?.structure_json || { headings: [], paragraph_count: 1, list_item_count: 0, code_block_count: 0, table_count: 0 }),
            ...(fb.product ? { product: fb.product as any } : {}),
          },
          provenance_json: {
            ...(webPayload?.provenance_json || {}),
            clean_text: fbLabel,
          },
        };
      } else if (fb.product && webPayload) {
        webPayload = {
          ...webPayload,
          structure_json: {
            ...webPayload.structure_json,
            product: fb.product as any,
          },
        };
      }

      // Two-step media rule: queue direct CDN URLs for 0-credit backend download
      for (const vidUrl of fb.videoUrls || []) {
        const u = sanitizeAndNormalizeUrl(vidUrl, finalUrl || targetUrl);
        if (!u) continue;
        addAttachment({
          media_type: 'video',
          mime_type: guessMimeFromUrlOrExt(u, 'video'),
          source_url: u,
          title_or_alt: mTitle || 'Cloud fallback video',
          provenance: `${fbLabel}:video`,
          download_state: 'queued',
        });
      }
      for (const imgUrl of fb.imageUrls || []) {
        const u = sanitizeAndNormalizeUrl(imgUrl, finalUrl || targetUrl);
        if (!u) continue;
        addAttachment({
          media_type: 'image',
          mime_type: guessMimeFromUrlOrExt(u, 'image'),
          source_url: u,
          title_or_alt: mTitle || 'Cloud fallback image',
          provenance: `${fbLabel}:image`,
          download_state: 'queued',
        });
      }

      if (fb.wordCount > 0 || (fb.imageUrls?.length || 0) > 0 || (fb.videoUrls?.length || 0) > 0) {
        authRequired = false;
        blockedExternal = false;
        rateLimited = false;
        fatalError = null;
        diag.access_classification = 'ok';
        diag.notes.push(
          `Recovered via Tier 2 cloud fallback (${fb.provider}, est. ${fb.creditsEstimated} credits); media queued for direct 0-credit CDN download.`
        );
      }
    }
  }

  // Step 5: Resumable queue processing (budgeted, deduplicated, never discards discovered items)
  const queueRes = await processAttachmentQueue(
    attachments,
    source.id,
    deps.mediaLabDir,
    finalUrl || targetUrl,
    budgets,
    {
      downloadAssets,
      previousByUrl,
      retrySkippedPolicy: deps.retrySkippedPolicy,
      callBridge: deps.callBridge,
      domain: platform === 'tumblr' ? 'tumblr' : targetDomain,
      downloader: deps.attachmentDownloader,
    }
  );
  const finalAttachments = queueRes.attachments;
  const persistenceSummary = queueRes.summary;
  if (queueRes.rateLimitedRetryAfter) {
    rateLimited = true;
    diag.access_classification = 'rate_limited';
    diag.retry_after_seconds = queueRes.rateLimitedRetryAfter;
  }

  if (!mSiteName) {
    mSiteName = extractDomain(finalUrl || targetUrl);
    if (mSiteName) metaProv.site_name = 'url_domain';
  }
  if (!mThumb) {
    const firstImg = finalAttachments.find((a) => a.media_type === 'image');
    if (firstImg) {
      mThumb = firstImg.source_url;
      metaProv.thumbnail_url = firstImg.provenance;
    }
  }

  const images = finalAttachments.filter((a) => a.media_type === 'image');
  const video_audio = finalAttachments.filter((a) => a.media_type === 'video' || a.media_type === 'audio');

  if (finalAttachments.length > 0) {
    diag.media_absence_verdict = 'media_extracted';
    if (diag.initial_html_media_urls_found === 0) {
      diag.notes.push(
        `Initial HTML contained 0 media URLs; ${finalAttachments.length} attachment(s) recovered via secondary adapters (${adaptersUsed.join(', ')}).`
      );
    }
    if (persistenceSummary.failed_count > 0) {
      diag.notes.push(`${persistenceSummary.failed_count} attachment(s) failed download and remain queued/retryable with error details.`);
    }
    if (persistenceSummary.skipped_policy_count > 0) {
      diag.notes.push(`${persistenceSummary.skipped_policy_count} attachment(s) skipped by configured size/duration/capture budget.`);
    }
    if (persistenceSummary.queued_count > 0) {
      diag.notes.push(`${persistenceSummary.queued_count} attachment(s) remain queued for next resumable batch.`);
    }
  } else if (authRequired) {
    diag.media_absence_verdict = 'media_likely_js_or_auth_gated';
    diag.notes.push('Authentication required before media/attachments can be read; post cannot be assumed media-free.');
  } else if (blockedExternal) {
    diag.media_absence_verdict = 'media_extraction_blocked';
    diag.notes.push('External bot protection or HTTP 403/429 prevented media listing; post cannot be assumed media-free.');
  } else if (diag.yt_dlp_checked || diag.gallery_dl_checked || diag.playwright_checked) {
    diag.media_absence_verdict = 'confirmed_text_only_after_multi_adapter';
    diag.notes.push('Checked initial HTML plus secondary adapters; no downloadable or DOM media attachments found.');
  } else {
    diag.media_absence_verdict = 'html_only_no_media_detected_unverified';
    diag.notes.push('Initial HTML yielded no media URLs and secondary JS/media adapters were not run; post cannot be declared media-free.');
  }

  const statuses = computeSeparatedStatuses({
    sourceType: source.source_type,
    mTitle,
    mAuthor,
    mDesc,
    mThumb,
    webPayload,
    attachments: finalAttachments,
    summary: persistenceSummary,
    authRequired,
    blockedExternal,
    rateLimited,
    diag,
  });

  const firstFailedAttErr = finalAttachments.find(
    (a) => (a.download_state === 'failed' || a.download_state === 'unavailable_stream') && a.download_error
  )?.download_error;
  const finalError =
    statuses.overall_status === 'fully_extracted'
      ? null
      : fatalError ||
        firstFailedAttErr ||
        webPayload?.last_error ||
        (authRequired
          ? 'Authentication required by target platform.'
          : blockedExternal
            ? 'Access blocked externally (HTTP 403/429 or bot challenge).'
            : null);

  return {
    source_id: source.id,
    capture_id: source.capture_id,
    platform,
    source_type: source.source_type,
    status: statuses.overall_status,
    metadata_status: statuses.metadata_status,
    text_status: statuses.text_status,
    attachment_discovery_status: statuses.attachment_discovery_status,
    media_persistence_status: statuses.media_persistence_status,
    adapter_used: Array.from(new Set(adaptersUsed)).join('+') || 'http_meta',
    metadata: {
      status: statuses.metadata_status,
      title: mTitle,
      description: mDesc,
      author: mAuthor,
      author_url: mAuthorUrl,
      site_name: mSiteName,
      canonical_url: mCanonical,
      published_at: mPublished,
      language: mLang,
      thumbnail_url: mThumb,
      http_status: httpStatus,
      provenance: metaProv,
    },
    text: {
      status: statuses.text_status,
      provider: webPayload?.provider || null,
      clean_text: webPayload?.clean_text || '',
      excerpt: webPayload?.excerpt || null,
      word_count: webPayload?.word_count || 0,
      quality_score: webPayload?.structure_json?.quality?.score ?? null,
      quality_tier: webPayload?.structure_json?.quality?.tier ?? null,
      product: (webPayload?.structure_json?.product as unknown as Record<string, unknown>) || null,
      provenance: webPayload?.provenance_json || {},
    },
    images,
    video_audio,
    attachments: finalAttachments,
    diagnostics: diag,
    budgets,
    persistence_summary: persistenceSummary,
    media_count: finalAttachments.length,
    images_count: images.length,
    video_audio_count: video_audio.length,
    text_word_count: webPayload?.word_count || 0,
    http_status: httpStatus,
    final_url: finalUrl,
    last_error: finalError ? finalError.slice(0, 320) : null,
    extracted_at: statuses.overall_status === 'failed' ? null : checkedAt,
    last_checked_at: checkedAt,
    cloudFallbackProvider,
    cloudFallbackCreditsEstimated,
    cloudFallbackAttempts,
  };
}

export async function retryMissingUniversalAttachments(
  existing: UniversalMediaResult,
  deps: {
    callBridge: BridgeCallFn;
    mediaLabDir: string;
    budgets?: Partial<UniversalExtractionBudgets>;
    retrySkippedPolicy?: boolean;
  }
): Promise<UniversalMediaResult> {
  const checkedAt = Math.floor(Date.now() / 1000);
  const budgets = resolveUniversalBudgets({
    ...existing.budgets,
    ...deps.budgets,
  });
  const targetUrl = existing.final_url || existing.metadata.canonical_url || '';

  // Also attempt yt-dlp video retry if a primary video attachment previously failed/was skipped & retrySkippedPolicy or queued
  let updatedList = existing.attachments.map((a) => ({ ...a }));
  const prevVideoIdx = updatedList.findIndex(
    (a) => (a.media_type === 'video' || a.media_type === 'audio') && a.provenance.startsWith('yt_dlp:') && a.download_state !== 'downloaded'
  );
  let videoTelemetry = existing.diagnostics.video_acquisition;

  if (
    prevVideoIdx >= 0 &&
    targetUrl &&
    (updatedList[prevVideoIdx].download_state === 'failed' ||
      updatedList[prevVideoIdx].download_state === 'queued' ||
      (deps.retrySkippedPolicy && updatedList[prevVideoIdx].download_state === 'skipped_policy'))
  ) {
    const ytRetry = await extractWithYtDlpAdapter(targetUrl, existing.source_id, deps.mediaLabDir, {
      downloadMedia: true,
      budgets,
      previousAttachments: updatedList,
    });
    videoTelemetry = ytRetry.video_telemetry;
    if (ytRetry.ok && ytRetry.attachments.length > 0) {
      const ytByUrl = new Map(ytRetry.attachments.map((a) => [a.source_url, a]));
      updatedList = updatedList.map((a) => ytByUrl.get(a.source_url) || a);
    }
  }

  const queueRes = await processAttachmentQueue(
    updatedList,
    existing.source_id,
    deps.mediaLabDir,
    targetUrl,
    budgets,
    {
      downloadAssets: true,
      previousByUrl: new Map(existing.attachments.map((a) => [a.source_url, a])),
      retrySkippedPolicy: deps.retrySkippedPolicy,
      callBridge: deps.callBridge,
      domain: existing.platform === 'tumblr' ? 'tumblr' : extractDomain(targetUrl || ''),
    }
  );

  const finalAttachments = queueRes.attachments;
  const images = finalAttachments.filter((a) => a.media_type === 'image');
  const video_audio = finalAttachments.filter((a) => a.media_type === 'video' || a.media_type === 'audio');
  const diag: MissingAttachmentDiagnostics = {
    ...existing.diagnostics,
    video_acquisition: videoTelemetry,
  };

  const authRequired = diag.access_classification === 'authentication_required';
  const blockedExternal =
    diag.access_classification === 'blocked_external' || diag.access_classification === 'bot_challenge';
  const rateLimited = diag.access_classification === 'rate_limited';

  const statuses = computeSeparatedStatuses({
    sourceType: existing.source_type,
    mTitle: existing.metadata.title,
    mAuthor: existing.metadata.author,
    mDesc: existing.metadata.description,
    mThumb: existing.metadata.thumbnail_url,
    webPayload: {
      status: existing.text.status === 'extracted' ? 'extracted' : 'partial',
      provider: existing.text.provider,
      title: existing.metadata.title,
      author: existing.metadata.author,
      site_name: existing.metadata.site_name,
      canonical_url: existing.metadata.canonical_url,
      published_at: existing.metadata.published_at,
      language: existing.metadata.language,
      excerpt: existing.text.excerpt,
      clean_text: existing.text.clean_text,
      word_count: existing.text.word_count,
      reading_time_min: 1,
      structure_json: { headings: [], paragraph_count: 1, list_item_count: 0, code_block_count: 0, table_count: 0 },
      links_json: [],
      media_refs_json: [],
      social_meta_json: null,
      provenance_json: existing.text.provenance,
      http_status: existing.http_status,
      final_url: existing.final_url,
      cache_ttl_seconds: 86400,
      cached_until: checkedAt + 86400,
      extracted_at: existing.extracted_at,
      last_checked_at: checkedAt,
      last_error: existing.last_error,
      preserved_previous: true,
    },
    attachments: finalAttachments,
    summary: queueRes.summary,
    authRequired,
    blockedExternal,
    rateLimited,
    diag,
  });

  const firstErr =
    finalAttachments.find(
      (a) => (a.download_state === 'failed' || a.download_state === 'unavailable_stream') && a.download_error
    )?.download_error || null;

  return {
    ...existing,
    status: statuses.overall_status,
    metadata_status: statuses.metadata_status,
    text_status: statuses.text_status,
    attachment_discovery_status: statuses.attachment_discovery_status,
    media_persistence_status: statuses.media_persistence_status,
    images,
    video_audio,
    attachments: finalAttachments,
    diagnostics: diag,
    budgets,
    persistence_summary: queueRes.summary,
    media_count: finalAttachments.length,
    images_count: images.length,
    video_audio_count: video_audio.length,
    last_error: statuses.overall_status === 'fully_extracted' ? null : firstErr || existing.last_error,
    last_checked_at: checkedAt,
  };
}
