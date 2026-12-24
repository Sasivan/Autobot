import { execFile } from 'node:child_process';
import fs from 'node:fs';
import { promisify } from 'node:util';
import { resolveConfinedCapturePath } from './server-capture.ts';
import {
  cleanText,
  decodeHtmlEntities,
  detectBotChallengeOrLoginWall,
  extractDomain,
  extractHtmlMetadata,
  extractJsonLdStructuredData,
  parseGithubRepoUrl,
  safeHttpGet,
  safeHttpHead,
  sanitizeAndNormalizeUrl,
} from './server-resource-enrichment.ts';
import {
  deriveRedditAudioUrls,
  formatCloudFallbackDiagnostics,
  getConfiguredCloudFallbackProviders,
  isBlockedOrShellContent,
  isCloudFallbackConfigured,
  isRedditShareUrl,
  runCloudFallbackChain,
  type CloudFallbackAttempt,
} from './server-cloud-fallback.ts';
import {
  buildMediaManifestFromUrls,
  extractMediaManifestFromHtml,
  mergeMediaManifests,
  type DiscoveredMediaManifest,
} from './server-media-manifest.ts';

const execFileAsync = promisify(execFile);

export const METADATA_CACHE_TTL_S = 24 * 60 * 60; // 24 hours
const MAX_LOCAL_TEXT_BYTES = 64 * 1024;
const MAX_LOCAL_PDF_BYTES = 128 * 1024;

export type MetadataStatus = 'extracted' | 'partial' | 'unavailable' | 'failed';

export interface MetadataPayload {
  status: MetadataStatus;
  provider: string | null;
  title: string | null;
  description: string | null;
  author: string | null;
  author_url: string | null;
  site_name: string | null;
  canonical_url: string | null;
  published_at: string | null;
  language: string | null;
  thumbnail_url: string | null;
  favicon_url: string | null;
  duration_seconds: number | null;
  width: number | null;
  height: number | null;
  mime_type: string | null;
  file_size_bytes: number | null;
  http_status: number | null;
  final_url: string | null;
  extra: Record<string, unknown>;
  provenance: Record<string, string>;
  cache_key: string;
  cache_ttl_seconds: number;
  cached_until: number | null;
  extracted_at: number | null;
  last_checked_at: number;
  last_success_at: number | null;
  last_error: string | null;
  preserved_previous: boolean;
  mediaManifest?: DiscoveredMediaManifest;
}

export interface SourceForMetadata {
  id: number;
  capture_id: number;
  canonical_key: string;
  original_input: string;
  platform: string;
  source_type: string;
  normalized_url: string | null;
  canonical_url_hint: string | null;
  support_status: string;
  is_supported: boolean;
  source_meta: Record<string, unknown>;
  linked_shortcode: string | null;
  // Capture file metadata
  capture_input_kind: string | null;
  capture_stored_filename: string | null;
  capture_original_filename: string | null;
  capture_file_ext: string | null;
  capture_mime_type: string | null;
  capture_file_size_bytes: number | null;
  // Optional existing Instagram library item fields
  ig_author?: string | null;
  ig_author_name?: string | null;
  ig_caption?: string | null;
  ig_permalink?: string | null;
  ig_published_at?: number | null;
  ig_duration?: number | null;
  ig_width?: number | null;
  ig_height?: number | null;
  ig_bytes?: number | null;
  ig_thumb_path?: string | null;
}

export interface ExtractMetadataOutcome {
  metadata: MetadataPayload;
  cached: boolean;
}

function emptyPayload(cacheKey: string, now: number): MetadataPayload {
  return {
    status: 'unavailable',
    provider: null,
    title: null,
    description: null,
    author: null,
    author_url: null,
    site_name: null,
    canonical_url: null,
    published_at: null,
    language: null,
    thumbnail_url: null,
    favicon_url: null,
    duration_seconds: null,
    width: null,
    height: null,
    mime_type: null,
    file_size_bytes: null,
    http_status: null,
    final_url: null,
    extra: {},
    provenance: {},
    cache_key: cacheKey,
    cache_ttl_seconds: METADATA_CACHE_TTL_S,
    cached_until: null,
    extracted_at: null,
    last_checked_at: now,
    last_success_at: null,
    last_error: null,
    preserved_previous: false,
  };
}

function hasUsableMetadata(prev: Partial<MetadataPayload> | null | undefined): boolean {
  if (!prev) return false;
  return Boolean(
    prev.title ||
      prev.description ||
      prev.author ||
      prev.thumbnail_url ||
      prev.duration_seconds != null ||
      prev.width != null ||
      prev.file_size_bytes != null
  );
}

function preserveOrFail(
  cacheKey: string,
  prev: Partial<MetadataPayload> | null,
  now: number,
  error: string,
  status: 'failed' | 'unavailable' = 'failed',
  httpStatus: number | null = null,
  finalUrl: string | null = null,
  extraMeta?: Record<string, unknown>
): MetadataPayload {
  const keep = hasUsableMetadata(prev);
  return {
    status,
    provider: keep ? (prev!.provider ?? null) : null,
    title: keep ? (prev!.title ?? null) : null,
    description: keep ? (prev!.description ?? null) : null,
    author: keep ? (prev!.author ?? null) : null,
    author_url: keep ? (prev!.author_url ?? null) : null,
    site_name: keep ? (prev!.site_name ?? null) : null,
    canonical_url: keep ? (prev!.canonical_url ?? null) : finalUrl,
    published_at: keep ? (prev!.published_at ?? null) : null,
    language: keep ? (prev!.language ?? null) : null,
    thumbnail_url: keep ? (prev!.thumbnail_url ?? null) : null,
    favicon_url: keep ? (prev!.favicon_url ?? null) : null,
    duration_seconds: keep ? (prev!.duration_seconds ?? null) : null,
    width: keep ? (prev!.width ?? null) : null,
    height: keep ? (prev!.height ?? null) : null,
    mime_type: keep ? (prev!.mime_type ?? null) : null,
    file_size_bytes: keep ? (prev!.file_size_bytes ?? null) : null,
    http_status: httpStatus ?? (keep ? (prev!.http_status ?? null) : null),
    final_url: finalUrl ?? (keep ? (prev!.final_url ?? null) : null),
    extra: { ...(keep ? (prev!.extra ?? {}) : {}), ...(extraMeta || {}) },
    provenance: keep ? (prev!.provenance ?? {}) : {},
    cache_key: cacheKey,
    cache_ttl_seconds: METADATA_CACHE_TTL_S,
    cached_until: keep ? (prev!.cached_until ?? null) : null,
    extracted_at: keep ? (prev!.extracted_at ?? null) : null,
    last_checked_at: now,
    last_success_at: prev?.last_success_at ?? null,
    last_error: error.slice(0, 950),
    preserved_previous: keep,
  };
}

function finalizeSuccess(base: MetadataPayload, now: number, requiredFull: boolean): MetadataPayload {
  const status: MetadataStatus = requiredFull ? 'extracted' : hasUsableMetadata(base) ? 'partial' : 'unavailable';
  return {
    ...base,
    status,
    extracted_at: now,
    last_checked_at: now,
    last_success_at: status === 'unavailable' ? base.last_success_at : now,
    cached_until: status === 'unavailable' ? null : now + METADATA_CACHE_TTL_S,
    last_error: status === 'unavailable' ? base.last_error : null,
    preserved_previous: false,
  };
}

function readHtmlExtraMeta(html: string): {
  author: string | null;
  published_at: string | null;
  language: string | null;
} {
  const langMatch = /<html\b[^>]*\blang\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/i.exec(html.slice(0, 4096));
  const language = cleanText(langMatch ? langMatch[1] || langMatch[2] || langMatch[3] : null, 24);

  const headMatch = /<head[^>]*>([\s\S]*?)<\/head>/i.exec(html);
  const head = headMatch ? headMatch[1] : html.slice(0, 64 * 1024);

  const metaVal = (keys: string[]): string | null => {
    const re = /<meta\b[^>]*>/gi;
    let m: RegExpExecArray | null;
    while ((m = re.exec(head)) !== null) {
      const tag = m[0];
      const nameM = /(?:property|name)\s*=\s*(?:"([^"]+)"|'([^']+)')/i.exec(tag);
      const key = (nameM ? nameM[1] || nameM[2] : '').toLowerCase();
      if (!keys.includes(key)) continue;
      const cM = /content\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(tag);
      const val = cleanText(cM ? cM[1] || cM[2] : null, 180);
      if (val) return val;
    }
    return null;
  };

  return {
    author: metaVal(['author', 'article:author', 'twitter:creator']),
    published_at: metaVal(['article:published_time', 'og:updated_time', 'date', 'pubdate', 'dc.date']),
    language,
  };
}

async function runFfprobe(filePath: string): Promise<Record<string, any> | null> {
  try {
    const { stdout } = await execFileAsync(
      'ffprobe',
      ['-v', 'quiet', '-print_format', 'json', '-show_format', '-show_streams', filePath],
      { timeout: 10000, maxBuffer: 1024 * 1024 }
    );
    const parsed = JSON.parse(stdout);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

async function extractLocalFileMetadata(
  source: SourceForMetadata,
  capturesDir: string,
  cacheKey: string,
  prev: Partial<MetadataPayload> | null,
  now: number
): Promise<MetadataPayload> {
  const stored = source.capture_stored_filename;
  if (!stored) {
    return preserveOrFail(cacheKey, prev, now, 'Stored capture filename is missing.', 'unavailable');
  }
  const safePath = resolveConfinedCapturePath(capturesDir, stored);
  if (!safePath || !fs.existsSync(safePath)) {
    return preserveOrFail(cacheKey, prev, now, 'Captured file could not be found in storage.', 'failed');
  }

  let stat: fs.Stats;
  try {
    stat = fs.statSync(safePath);
  } catch (err) {
    return preserveOrFail(cacheKey, prev, now, `Could not stat file: ${err instanceof Error ? err.message : String(err)}`);
  }

  const ext = (source.capture_file_ext || '').toLowerCase();
  const payload = emptyPayload(cacheKey, now);
  payload.provider = 'local_file_stat';
  payload.title = source.capture_original_filename || stored;
  payload.mime_type = source.capture_mime_type || null;
  payload.file_size_bytes = stat.size;
  payload.published_at = stat.mtime.toISOString();
  payload.provenance = {
    title: 'capture.original_filename',
    file_size_bytes: 'local_file_stat:size',
    published_at: 'local_file_stat:mtime',
    ...(payload.mime_type ? { mime_type: 'capture.mime_type' } : {}),
  };
  payload.extra = {
    file_ext: ext || null,
    stored_filename: stored,
    sha256: source.source_meta?.file_sha256 || null,
  };

  // Text / Markdown / CSV / JSON lightweight inspection
  if (['.txt', '.md', '.markdown', '.csv', '.json'].includes(ext)) {
    try {
      const fd = fs.openSync(safePath, 'r');
      const buf = Buffer.alloc(Math.min(stat.size, MAX_LOCAL_TEXT_BYTES));
      const readBytes = fs.readSync(fd, buf, 0, buf.length, 0);
      fs.closeSync(fd);
      const sample = buf.subarray(0, readBytes).toString('utf8');
      const lines = sample.split(/\r?\n/);
      const words = sample.trim() ? sample.trim().split(/\s+/).length : 0;
      payload.extra.line_count_sample = lines.length;
      payload.extra.word_count_sample = words;
      payload.extra.truncated_sample = stat.size > MAX_LOCAL_TEXT_BYTES;
      payload.provenance['extra.line_count_sample'] = 'local_file_header:text_scan';

      if (ext === '.md' || ext === '.markdown') {
        const h1 = lines.find((l) => /^#\s+\S/.test(l));
        if (h1) {
          payload.title = cleanText(h1.replace(/^#\s+/, ''), 200) || payload.title;
          payload.provenance.title = 'local_markdown:first_h1';
        }
        const firstPara = lines.find((l) => l.trim() && !l.trim().startsWith('#') && !l.trim().startsWith('---'));
        if (firstPara) {
          payload.description = cleanText(firstPara, 300);
          payload.provenance.description = 'local_markdown:first_line';
        }
      } else if (ext === '.json') {
        try {
          const parsed = JSON.parse(sample);
          if (parsed && typeof parsed === 'object') {
            payload.extra.json_kind = Array.isArray(parsed) ? 'array' : 'object';
            payload.extra.json_keys = Array.isArray(parsed) ? [] : Object.keys(parsed).slice(0, 20);
            if (!Array.isArray(parsed) && typeof parsed.title === 'string') {
              payload.title = cleanText(parsed.title, 200) || payload.title;
              payload.provenance.title = 'local_json:title';
            }
          }
        } catch {
          // Sample may be truncated or malformed JSON
        }
      } else if (ext === '.csv') {
        payload.extra.csv_header = lines[0]?.slice(0, 300) || null;
      } else if (ext === '.txt') {
        const firstLine = lines.find((l) => l.trim());
        if (firstLine) {
          payload.description = cleanText(firstLine, 260);
          payload.provenance.description = 'local_text:first_line';
        }
      }
    } catch {
      // Keep basic file stat metadata
    }
    return finalizeSuccess(payload, now, true);
  }

  // PDF lightweight header metadata (no full text extraction)
  if (ext === '.pdf') {
    try {
      const fd = fs.openSync(safePath, 'r');
      const buf = Buffer.alloc(Math.min(stat.size, MAX_LOCAL_PDF_BYTES));
      const readBytes = fs.readSync(fd, buf, 0, buf.length, 0);
      fs.closeSync(fd);
      const header = buf.subarray(0, readBytes).toString('latin1');
      const verMatch = /^%PDF-(\d+\.\d+)/.exec(header);
      if (verMatch) {
        payload.extra.pdf_version = verMatch[1];
        payload.provenance['extra.pdf_version'] = 'local_pdf_header:magic';
      }
      const titleMatch = /\/Title\s*\(([^()\\]{1,200})\)/.exec(header);
      if (titleMatch) {
        const t = cleanText(titleMatch[1], 200);
        if (t) {
          payload.title = t;
          payload.provenance.title = 'local_pdf_header:/Title';
        }
      }
      const authorMatch = /\/Author\s*\(([^()\\]{1,120})\)/.exec(header);
      if (authorMatch) {
        const a = cleanText(authorMatch[1], 120);
        if (a) {
          payload.author = a;
          payload.provenance.author = 'local_pdf_header:/Author';
        }
      }
      const pageHits = header.match(/\/Type\s*\/Page\b(?!s)/g);
      if (pageHits && pageHits.length > 0 && stat.size <= MAX_LOCAL_PDF_BYTES) {
        payload.extra.pdf_page_estimate = pageHits.length;
      }
      payload.extra.encrypted_hint = /\/Encrypt\b/.test(header);
    } catch {
      // Keep basic stat metadata
    }
    return finalizeSuccess(payload, now, Boolean(payload.extra.pdf_version));
  }

  // Audio / Video / Image via local ffprobe
  if (['.mp4', '.mov', '.webm', '.mkv', '.mp3', '.wav', '.m4a', '.ogg', '.flac', '.aac', '.png', '.jpg', '.jpeg', '.webp', '.gif'].includes(ext)) {
    const probe = await runFfprobe(safePath);
    if (probe) {
      payload.provider = 'local_ffprobe';
      const fmt = (probe.format && typeof probe.format === 'object' ? probe.format : {}) as Record<string, any>;
      const streams = Array.isArray(probe.streams) ? probe.streams : [];
      const videoStream = streams.find((s: any) => s.codec_type === 'video');
      const audioStream = streams.find((s: any) => s.codec_type === 'audio');
      const tags = (fmt.tags && typeof fmt.tags === 'object' ? fmt.tags : {}) as Record<string, any>;

      const dur = Number(fmt.duration);
      if (Number.isFinite(dur) && dur >= 0) {
        payload.duration_seconds = Math.round(dur * 100) / 100;
        payload.provenance.duration_seconds = 'local_ffprobe:format.duration';
      }
      if (videoStream) {
        if (Number.isFinite(Number(videoStream.width))) {
          payload.width = Number(videoStream.width);
          payload.provenance.width = 'local_ffprobe:stream.width';
        }
        if (Number.isFinite(Number(videoStream.height))) {
          payload.height = Number(videoStream.height);
          payload.provenance.height = 'local_ffprobe:stream.height';
        }
      }
      if (typeof tags.title === 'string' && tags.title.trim()) {
        payload.title = cleanText(tags.title, 200) || payload.title;
        payload.provenance.title = 'local_ffprobe:format.tags.title';
      }
      if (typeof tags.artist === 'string' && tags.artist.trim()) {
        payload.author = cleanText(tags.artist, 120);
        payload.provenance.author = 'local_ffprobe:format.tags.artist';
      }
      if (typeof tags.creation_time === 'string' && tags.creation_time.trim()) {
        payload.published_at = tags.creation_time.trim();
        payload.provenance.published_at = 'local_ffprobe:format.tags.creation_time';
      }
      payload.extra = {
        ...payload.extra,
        format_name: fmt.format_name || null,
        video_codec: videoStream?.codec_name || null,
        audio_codec: audioStream?.codec_name || null,
        sample_rate: audioStream?.sample_rate ? Number(audioStream.sample_rate) : null,
        bit_rate: fmt.bit_rate ? Number(fmt.bit_rate) : null,
      };
      return finalizeSuccess(payload, now, true);
    }
  }

  return finalizeSuccess(payload, now, false);
}

function extractAmazonPublicDomMeta(html: string): {
  title: string | null;
  author: string | null;
  description: string | null;
} {
  const titleM = /<span[^>]*id=["']productTitle["'][^>]*>([\s\S]*?)<\/span>/i.exec(html);
  const bylineM = /<a[^>]*id=["']bylineInfo["'][^>]*>([\s\S]*?)<\/a>/i.exec(html);
  const bulletsBlock = /<div[^>]*id=["']feature-bullets["'][^>]*>([\s\S]*?)<\/div>/i.exec(html);
  let desc: string | null = null;
  if (bulletsBlock) {
    const items = [...bulletsBlock[1].matchAll(/<li[^>]*>([\s\S]*?)<\/li>/gi)]
      .map((m) => cleanText(m[1], 180))
      .filter((t): t is string => Boolean(t && t.length >= 6))
      .slice(0, 4);
    if (items.length > 0) desc = items.join(' • ').slice(0, 500);
  }
  return {
    title: titleM ? cleanText(titleM[1], 240) : null,
    author: bylineM ? cleanText(bylineM[1], 120) : null,
    description: desc,
  };
}

function parseInstagramAuthorFromTitle(title: string | null | undefined, description?: string | null): string | null {
  if (title) {
    const handleMatch = /\(@([A-Za-z0-9_.]{1,40})\)/.exec(title);
    if (handleMatch) return `@${handleMatch[1]}`;
    const onIgMatch = /^([A-Za-z0-9_.]{1,40})\s+on\s+Instagram/i.exec(title.trim());
    if (onIgMatch) return `@${onIgMatch[1]}`;
  }
  if (description) {
    const descMatch = /-\s+([A-Za-z0-9_.]{1,40})\s+on\s+[A-Z][a-z]+\s+\d{1,2},\s+\d{4}:/.exec(description);
    if (descMatch) return `@${descMatch[1]}`;
  }
  return null;
}

function isCloudFallbackBlockStatus(status: number | null | undefined): boolean {
  return status === 403 || status === 412 || status === 429 || status === 999;
}

async function tryCloudFallbackMetadata(
  url: string,
  cacheKey: string,
  now: number,
  platform: string | undefined,
  tier1Status: string,
  tier1Error: string | null
): Promise<{
  payload: MetadataPayload | null;
  diagnostics: string;
  attempts: CloudFallbackAttempt[];
  configuredProviders: string[];
}> {
  const configuredProviders = getConfiguredCloudFallbackProviders();
  if (!isCloudFallbackConfigured()) {
    return {
      payload: null,
      diagnostics: formatCloudFallbackDiagnostics([]),
      attempts: [],
      configuredProviders,
    };
  }
  try {
    const fb = await runCloudFallbackChain(url, { platform, tier1Status, tier1Error });
    const diagnostics = formatCloudFallbackDiagnostics(fb.attempts);
    if (!fb.ok || !fb.provider) {
      return { payload: null, diagnostics, attempts: fb.attempts, configuredProviders };
    }
    if (
      !fb.title &&
      !fb.description &&
      !fb.author &&
      fb.imageUrls.length === 0 &&
      fb.videoUrls.length === 0 &&
      !(fb.audioUrls && fb.audioUrls.length > 0) &&
      !fb.text
    ) {
      return {
        payload: null,
        diagnostics: `${diagnostics} | fallback returned empty metadata`,
        attempts: fb.attempts,
        configuredProviders,
      };
    }
    const provider = `cloud_fallback:${fb.provider}`;
    const payload = emptyPayload(cacheKey, now);
    payload.provider = provider;
    payload.title = fb.title || fb.product?.name || null;
    payload.description = fb.description || fb.product?.description || (fb.text ? cleanText(fb.text, 500) : null);
    payload.author = fb.author || fb.product?.brand || null;
    payload.site_name = fb.siteName || extractDomain(fb.canonicalUrl || url);
    payload.canonical_url = fb.canonicalUrl || url;
    payload.published_at = fb.publishedAt || null;
    payload.language = fb.language || null;
    payload.thumbnail_url = fb.thumbnailUrl || fb.imageUrls[0] || fb.product?.images?.[0] || null;
    payload.duration_seconds = fb.durationSeconds ?? null;
    payload.mime_type = 'text/html';
    payload.http_status = 200;
    payload.final_url = fb.canonicalUrl || url;
    const allVideoUrls = [...fb.videoUrls, ...(fb.hlsUrl ? [fb.hlsUrl] : [])].filter(Boolean);
    const fbManifest = buildMediaManifestFromUrls({
      baseUrl: fb.canonicalUrl || url,
      contentType: 'text/html',
      hasVideoHint: allVideoUrls.length > 0,
      videoUrls: allVideoUrls,
      audioUrls: fb.audioUrls || [],
      imageUrls: [...(fb.product?.images || []), ...fb.imageUrls, ...(payload.thumbnail_url ? [payload.thumbnail_url] : [])],
    });
    payload.mediaManifest = fbManifest;
    payload.extra = {
      fallback_used: fb.provider,
      fallback_status: fb.status || 'extracted',
      fallback_credits_estimated: fb.creditsEstimated,
      fallback_keys_loaded: configuredProviders,
      cloud_fallback_attempts: fb.attempts,
      tier1_status: tier1Status,
      media_manifest: fbManifest,
      ...(fb.videoUrls[0] ? { video_url: fb.videoUrls[0], video_urls: allVideoUrls } : {}),
      ...(fb.hlsUrl ? { hls_url: fb.hlsUrl } : {}),
      ...(fb.dashUrl ? { dash_url: fb.dashUrl } : {}),
      ...(fb.audioUrls && fb.audioUrls.length > 0 ? { audio_url: fb.audioUrls[0], audio_urls: fb.audioUrls } : {}),
      ...(fb.imageUrls.length > 0 ? { images: fb.imageUrls } : {}),
      ...(payload.thumbnail_url ? { thumbnail_url: payload.thumbnail_url } : {}),
      ...(payload.duration_seconds != null ? { duration_seconds: payload.duration_seconds } : {}),
      ...(fb.product ? { schema_type: 'Product', price: fb.product.price, currency: fb.product.currency, brand: fb.product.brand } : {}),
    };
    const prov: Record<string, string> = { fallback_used: fb.provider };
    if (payload.title) prov.title = provider;
    if (payload.description) prov.description = provider;
    if (payload.author) prov.author = provider;
    if (payload.site_name) prov.site_name = provider;
    if (payload.canonical_url) prov.canonical_url = provider;
    if (payload.published_at) prov.published_at = provider;
    if (payload.language) prov.language = provider;
    if (payload.thumbnail_url) prov.thumbnail_url = provider;
    payload.provenance = prov;
    const isPartialFallback = fb.status === 'partial' || fb.provider === 'web_index_fallback';
    return {
      payload: finalizeSuccess(
        payload,
        now,
        !isPartialFallback &&
          Boolean(payload.title && (payload.description || payload.author || payload.thumbnail_url || fbManifest.hasVideo || fbManifest.hasAudio))
      ),
      diagnostics,
      attempts: fb.attempts,
      configuredProviders,
    };
  } catch (err) {
    const attempts: CloudFallbackAttempt[] = [
      {
        provider: 'cloud_fallback_chain',
        ok: false,
        reason: err instanceof Error ? err.message : String(err),
      },
    ];
    return {
      payload: null,
      diagnostics: formatCloudFallbackDiagnostics(attempts),
      attempts,
      configuredProviders,
    };
  }
}

async function extractHtmlFallback(
  url: string,
  cacheKey: string,
  prev: Partial<MetadataPayload> | null,
  now: number,
  signal?: AbortSignal,
  platform?: string
): Promise<MetadataPayload> {
  const res = await safeHttpGet(url, 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5', signal);
  if (!res.ok) {
    let baseErr = res.error || (res.status ? `HTTP ${res.status}` : 'Could not fetch page metadata.');
    let extraMeta: Record<string, unknown> | undefined;
    if (isCloudFallbackBlockStatus(res.status)) {
      const fb = await tryCloudFallbackMetadata(
        url,
        cacheKey,
        now,
        platform,
        `http_${res.status}`,
        res.error || `HTTP ${res.status}`
      );
      if (fb.payload) return fb.payload;
      baseErr = `${baseErr} | ${fb.diagnostics}`;
      extraMeta = { fallback_keys_loaded: fb.configuredProviders, cloud_fallback_attempts: fb.attempts };
    }
    return preserveOrFail(cacheKey, prev, now, baseErr, 'failed', res.status, res.finalUrl, extraMeta);
  }

  const ct = (res.contentType || '').split(';')[0].trim().toLowerCase();
  if (ct && !ct.includes('text/html') && !ct.includes('application/xhtml')) {
    const payload = emptyPayload(cacheKey, now);
    payload.provider = 'http_head';
    payload.canonical_url = res.finalUrl;
    payload.final_url = res.finalUrl;
    payload.http_status = res.status;
    payload.mime_type = ct;
    payload.provenance = { mime_type: 'http:content-type', final_url: 'http:final_url' };
    return finalizeSuccess(payload, now, false);
  }

  const challenge = detectBotChallengeOrLoginWall(res.body, res.finalUrl);
  const shellCheck = !challenge.blocked ? isBlockedOrShellContent(res.body, undefined, res.finalUrl) : null;
  if (challenge.blocked || shellCheck?.blocked) {
    const reason = challenge.reason || shellCheck?.reason || 'Bot challenge or empty shell detected';
    const fb = await tryCloudFallbackMetadata(
      url,
      cacheKey,
      now,
      platform,
      challenge.blocked ? 'bot_challenge' : 'shell_blocked',
      reason
    );
    if (fb.payload) return fb.payload;
    const baseErr = challenge.reason || shellCheck?.reason || 'Site returned a bot-protection / CAPTCHA / login shell page.';
    return preserveOrFail(
      cacheKey,
      prev,
      now,
      `${baseErr} | ${fb.diagnostics}`,
      'unavailable',
      res.status,
      res.finalUrl,
      { fallback_keys_loaded: fb.configuredProviders, cloud_fallback_attempts: fb.attempts }
    );
  }

  const meta = extractHtmlMetadata(res.body, res.finalUrl);
  const extraMeta = readHtmlExtraMeta(res.body);
  const ld = extractJsonLdStructuredData(res.body, res.finalUrl);
  const domain = extractDomain(meta.canonical_url || res.finalUrl);
  const amazonDom = domain && domain.includes('amazon.') ? extractAmazonPublicDomMeta(res.body) : null;

  const payload = emptyPayload(cacheKey, now);
  payload.provider = amazonDom && (amazonDom.title || amazonDom.description)
    ? 'amazon_public_html'
    : ld.title || ld.description
      ? 'html_meta+json_ld'
      : 'html_meta';
  payload.title = meta.official_title || ld.title || amazonDom?.title || null;
  payload.description = meta.description || ld.description || amazonDom?.description || null;
  payload.author = extraMeta.author || ld.author || ld.brand || amazonDom?.author || null;
  payload.site_name = meta.site_name || (ld.brand && domain?.includes('amazon.') ? 'Amazon' : domain);
  payload.canonical_url = meta.canonical_url || res.finalUrl;
  payload.published_at = extraMeta.published_at || ld.published_at || null;
  payload.language = extraMeta.language;
  payload.thumbnail_url = meta.preview_image || ld.image || null;
  payload.favicon_url = meta.favicon_url;
  payload.mime_type = ct || 'text/html';
  payload.http_status = res.status;
  payload.final_url = res.finalUrl;

  const prov: Record<string, string> = {};
  if (payload.title) {
    prov.title = meta.official_title ? 'html_meta:og:title|title' : ld.title ? (ld.source_key || 'json_ld:title') : 'html_dom:#productTitle';
  }
  if (payload.description) {
    prov.description = meta.description ? 'html_meta:og:description|description' : ld.description ? 'json_ld:description' : 'html_dom:#feature-bullets';
  }
  if (payload.author) {
    prov.author = extraMeta.author ? 'html_meta:author' : ld.author ? 'json_ld:author' : ld.brand ? 'json_ld:brand' : 'html_dom:#bylineInfo';
  }
  if (meta.site_name) prov.site_name = 'html_meta:og:site_name';
  else if (domain) prov.site_name = 'url:hostname';
  if (meta.canonical_url) prov.canonical_url = 'html_meta:link[rel=canonical]|og:url';
  if (payload.published_at) prov.published_at = extraMeta.published_at ? 'html_meta:article:published_time' : 'json_ld:datePublished';
  if (payload.language) prov.language = 'html:lang';
  if (payload.thumbnail_url) prov.thumbnail_url = meta.preview_image ? 'html_meta:og:image' : 'json_ld:image';
  if (payload.favicon_url) prov.favicon_url = 'html_meta:link[rel=icon]';
  payload.provenance = prov;
  const htmlManifest = mergeMediaManifests(
    extractMediaManifestFromHtml(res.body, res.finalUrl, {
      contentType: ct,
      extraImageUrls: payload.thumbnail_url ? [payload.thumbnail_url] : [],
    })
  );
  payload.mediaManifest = htmlManifest;
  payload.extra = {
    domain,
    media_manifest: htmlManifest,
    ...(ld.type ? { schema_type: ld.type } : {}),
    ...(ld.price ? { price: ld.price, currency: ld.currency } : {}),
    ...(ld.brand ? { brand: ld.brand } : {}),
  };

  if (!payload.title && !payload.description && !payload.thumbnail_url) {
    const fb = await tryCloudFallbackMetadata(
      url,
      cacheKey,
      now,
      platform,
      'empty_js_shell',
      'No public title, description, or preview metadata found'
    );
    if (fb.payload) return fb.payload;
    return preserveOrFail(
      cacheKey,
      prev,
      now,
      `Page loaded, but no public title, description, or preview metadata was found (page may be JS-rendered or login-walled). | ${fb.diagnostics}`,
      'unavailable',
      res.status,
      res.finalUrl,
      { fallback_keys_loaded: fb.configuredProviders, cloud_fallback_attempts: fb.attempts }
    );
  }
  return finalizeSuccess(payload, now, Boolean(payload.title && (payload.description || payload.author)));
}

export async function extractSourceMetadata(
  source: SourceForMetadata,
  opts: { capturesDir: string; previous: Partial<MetadataPayload> | null; force?: boolean; signal?: AbortSignal }
): Promise<ExtractMetadataOutcome> {
  const now = Math.floor(Date.now() / 1000);
  const cacheKey = `meta:${source.canonical_key}`;
  const prev = opts.previous;

  // Preserve manually imported metadata unless explicitly forced
  if (!opts.force && prev && prev.provider === 'manual_import' && hasUsableMetadata(prev)) {
    return {
      cached: true,
      metadata: {
        ...emptyPayload(cacheKey, now),
        ...prev,
        cache_key: cacheKey,
        last_checked_at: prev.last_checked_at ?? now,
        preserved_previous: false,
      } as MetadataPayload,
    };
  }

  // Return cached metadata if within 24h TTL unless explicitly forced
  if (
    !opts.force &&
    prev &&
    (prev.status === 'extracted' || prev.status === 'partial') &&
    prev.cached_until &&
    prev.cached_until > now
  ) {
    return {
      cached: true,
      metadata: {
        ...emptyPayload(cacheKey, now),
        ...prev,
        cache_key: cacheKey,
        last_checked_at: prev.last_checked_at ?? now,
        preserved_previous: false,
      } as MetadataPayload,
    };
  }

  // Unsupported source types are recorded honestly without making network calls
  if (source.support_status === 'unsupported' || !source.is_supported) {
    const metadata = preserveOrFail(
      cacheKey,
      prev,
      now,
      'Source type is marked unsupported for metadata extraction.',
      'unavailable'
    );
    return { cached: false, metadata };
  }

  // 1. Local file capture
  if (source.platform === 'local_file' || source.capture_input_kind === 'file') {
    const metadata = await extractLocalFileMetadata(source, opts.capturesDir, cacheKey, prev, now);
    return { cached: false, metadata };
  }

  const targetUrl = sanitizeAndNormalizeUrl(source.normalized_url || source.original_input);
  if (!targetUrl) {
    return {
      cached: false,
      metadata: preserveOrFail(cacheKey, prev, now, 'No valid public HTTP/HTTPS URL available for metadata extraction.', 'unavailable'),
    };
  }

  // 2. Instagram — prefer local Hikidashi library metadata, enriching missing fields
  // from legitimate unauthenticated public OpenGraph/Twitter <head> meta tags (no login bypass).
  if (source.platform === 'instagram' && source.linked_shortcode && (source.ig_author || source.ig_caption || source.ig_duration != null)) {
    const payload = emptyPayload(cacheKey, now);
    payload.provider = 'instagram_library';
    const hasLocalCaption = Boolean(source.ig_caption && source.ig_caption.trim());
    payload.title = hasLocalCaption ? cleanText(source.ig_caption!.split('\n')[0], 140) : `Instagram Reel ${source.linked_shortcode}`;
    payload.description = cleanText(source.ig_caption, 500);
    payload.author = source.ig_author ? `@${source.ig_author.replace(/^@/, '')}` : source.ig_author_name || null;
    payload.author_url = source.ig_author ? `https://instagram.com/${encodeURIComponent(source.ig_author.replace(/^@/, ''))}` : null;
    payload.site_name = 'Instagram';
    payload.canonical_url = source.ig_permalink || targetUrl;
    payload.published_at = source.ig_published_at ? new Date(source.ig_published_at * 1000).toISOString() : null;
    payload.thumbnail_url = source.ig_thumb_path ? `/media/${source.ig_thumb_path.replace(/^\/+/, '')}` : null;
    payload.duration_seconds = source.ig_duration ?? null;
    payload.width = source.ig_width ?? null;
    payload.height = source.ig_height ?? null;
    payload.file_size_bytes = source.ig_bytes ?? null;
    payload.extra = {
      shortcode: source.linked_shortcode,
      source: 'local_hikidashi_item',
    };
    payload.provenance = {
      title: hasLocalCaption ? 'instagram_library:caption' : 'instagram_library:shortcode_fallback',
      ...(payload.description ? { description: 'instagram_library:caption' } : {}),
      ...(payload.author ? { author: 'instagram_library:author' } : {}),
      ...(payload.published_at ? { published_at: 'instagram_library:published_at' } : {}),
      ...(payload.duration_seconds != null ? { duration_seconds: 'instagram_library:duration' } : {}),
      ...(payload.width != null ? { width: 'instagram_library:width' } : {}),
      ...(payload.thumbnail_url ? { thumbnail_url: 'instagram_library:thumb_path' } : {}),
      canonical_url: 'instagram_library:permalink',
    };

    // Enrich missing public fields via unauthenticated public HTML meta tags
    if (!payload.author || !payload.description || !hasLocalCaption) {
      const pubUrl = source.ig_permalink || targetUrl;
      const pubRes = await safeHttpGet(pubUrl, 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5', opts.signal);
      if (pubRes.ok && pubRes.body && !detectBotChallengeOrLoginWall(pubRes.body, pubRes.finalUrl).blocked) {
        const meta = extractHtmlMetadata(pubRes.body, pubRes.finalUrl);
        let enrichedPublic = false;
        payload.http_status = pubRes.status;
        payload.final_url = pubRes.finalUrl;

        const isGenericIgTitle = (t: string | null) => !t || /^instagram$/i.test(t.trim());
        if (!hasLocalCaption && !isGenericIgTitle(meta.official_title)) {
          payload.title = meta.official_title;
          payload.provenance.title = 'html_meta:og:title|twitter:title';
          enrichedPublic = true;
        }
        if (!payload.description && meta.description) {
          payload.description = meta.description;
          payload.provenance.description = 'html_meta:og:description|description';
          enrichedPublic = true;
        }
        if (!payload.author) {
          const parsedAuthor = parseInstagramAuthorFromTitle(meta.official_title, meta.description);
          if (parsedAuthor) {
            payload.author = parsedAuthor;
            payload.author_url = `https://www.instagram.com/${encodeURIComponent(parsedAuthor.replace(/^@/, ''))}/`;
            const fromTitle = Boolean(
              meta.official_title &&
              /\(@[A-Za-z0-9_.]{1,40}\)|^[A-Za-z0-9_.]{1,40}\s+on\s+Instagram/i.test(meta.official_title.trim())
            );
            payload.provenance.author = fromTitle ? 'html_meta:og:title_handle' : 'html_meta:og:description_handle';
            enrichedPublic = true;
          }
        }
        if (meta.canonical_url && (!source.ig_permalink || meta.canonical_url.length > source.ig_permalink.length)) {
          payload.canonical_url = meta.canonical_url;
          payload.provenance.canonical_url = 'html_meta:og:url';
          enrichedPublic = true;
        }
        if (!payload.thumbnail_url && meta.preview_image) {
          payload.thumbnail_url = meta.preview_image;
          payload.provenance.thumbnail_url = 'html_meta:og:image';
          enrichedPublic = true;
        }
        if (enrichedPublic) {
          payload.provider = 'instagram_library+public_meta';
          payload.extra = {
            ...payload.extra,
            public_meta_http_status: pubRes.status,
          };
        }
      }
    }

    const hasRealTitle = Boolean(payload.title && payload.title !== `Instagram Reel ${source.linked_shortcode}`);
    return {
      cached: false,
      metadata: finalizeSuccess(payload, now, Boolean(payload.author || payload.description || hasRealTitle)),
    };
  }

  // 3. GitHub Repository (unauthenticated public API, HTML fallback on rate limit)
  if (source.platform === 'github' && source.source_type === 'repository') {
    const repo = parseGithubRepoUrl(source.canonical_url_hint || targetUrl);
    if (repo) {
      const apiUrl = `https://api.github.com/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.repo)}`;
      const ghRes = await safeHttpGet(apiUrl, 'application/vnd.github+json', opts.signal);
      if (ghRes.ok) {
        try {
          const data = JSON.parse(ghRes.body) as Record<string, any>;
          const owner = (data.owner && typeof data.owner === 'object' ? data.owner : {}) as Record<string, any>;
          const payload = emptyPayload(cacheKey, now);
          payload.provider = 'github_api';
          payload.title = cleanText(data.full_name || `${repo.owner}/${repo.repo}`, 200);
          payload.description = cleanText(data.description, 500);
          payload.author = cleanText(owner.login || repo.owner, 120);
          payload.author_url = sanitizeAndNormalizeUrl(owner.html_url);
          payload.site_name = 'GitHub';
          payload.canonical_url = sanitizeAndNormalizeUrl(data.html_url) || targetUrl;
          payload.published_at = typeof data.created_at === 'string' ? data.created_at : null;
          payload.language = cleanText(data.language, 60);
          payload.thumbnail_url = sanitizeAndNormalizeUrl(owner.avatar_url);
          payload.favicon_url = 'https://github.com/favicon.ico';
          payload.http_status = ghRes.status;
          payload.final_url = payload.canonical_url;
          payload.extra = {
            stars: Number.isFinite(Number(data.stargazers_count)) ? Number(data.stargazers_count) : null,
            forks: Number.isFinite(Number(data.forks_count)) ? Number(data.forks_count) : null,
            open_issues: Number.isFinite(Number(data.open_issues_count)) ? Number(data.open_issues_count) : null,
            default_branch: data.default_branch || null,
            license: data.license?.spdx_id || data.license?.name || null,
            topics: Array.isArray(data.topics) ? data.topics.slice(0, 12) : [],
            archived: Boolean(data.archived),
            pushed_at: typeof data.pushed_at === 'string' ? data.pushed_at : null,
          };
          payload.provenance = {
            title: 'github_api:full_name',
            ...(payload.description ? { description: 'github_api:description' } : {}),
            ...(payload.author ? { author: 'github_api:owner.login' } : {}),
            ...(payload.published_at ? { published_at: 'github_api:created_at' } : {}),
            ...(payload.language ? { language: 'github_api:language' } : {}),
            ...(payload.thumbnail_url ? { thumbnail_url: 'github_api:owner.avatar_url' } : {}),
            'extra.stars': 'github_api:stargazers_count',
            'extra.forks': 'github_api:forks_count',
            canonical_url: 'github_api:html_url',
          };
          return { cached: false, metadata: finalizeSuccess(payload, now, Boolean(payload.title)) };
        } catch {
          // Fall through to failure handler
        }
      }
      if (ghRes.status !== 403 && ghRes.status !== 429) {
        return {
          cached: false,
          metadata: preserveOrFail(cacheKey, prev, now, ghRes.error || 'GitHub API response could not be parsed.', 'failed', ghRes.status, ghRes.finalUrl),
        };
      }
    }
  }

  // 4. YouTube Video (public unauthenticated oEmbed)
  if (source.platform === 'youtube' && source.source_type === 'video') {
    const videoUrl = source.canonical_url_hint || targetUrl;
    const oembedUrl = `https://www.youtube.com/oembed?url=${encodeURIComponent(videoUrl)}&format=json`;
    const ytRes = await safeHttpGet(oembedUrl, 'application/json', opts.signal);
    if (ytRes.ok) {
      try {
        const data = JSON.parse(ytRes.body) as Record<string, any>;
        const payload = emptyPayload(cacheKey, now);
        payload.provider = 'youtube_oembed';
        payload.title = cleanText(data.title, 240);
        payload.author = cleanText(data.author_name, 120);
        payload.author_url = sanitizeAndNormalizeUrl(data.author_url);
        payload.site_name = cleanText(data.provider_name, 80) || 'YouTube';
        payload.canonical_url = videoUrl;
        payload.thumbnail_url = sanitizeAndNormalizeUrl(data.thumbnail_url);
        payload.width = Number.isFinite(Number(data.thumbnail_width)) ? Number(data.thumbnail_width) : null;
        payload.height = Number.isFinite(Number(data.thumbnail_height)) ? Number(data.thumbnail_height) : null;
        payload.http_status = ytRes.status;
        payload.final_url = videoUrl;
        payload.extra = {
          video_id: source.source_meta?.video_id || null,
          embed_type: data.type || null,
          timestamp: source.source_meta?.timestamp || null,
        };
        payload.provenance = {
          ...(payload.title ? { title: 'youtube_oembed:title' } : {}),
          ...(payload.author ? { author: 'youtube_oembed:author_name' } : {}),
          ...(payload.thumbnail_url ? { thumbnail_url: 'youtube_oembed:thumbnail_url' } : {}),
          site_name: 'youtube_oembed:provider_name',
        };
        return { cached: false, metadata: finalizeSuccess(payload, now, Boolean(payload.title && payload.author)) };
      } catch {
        // Fall through
      }
    }
    return {
      cached: false,
      metadata: preserveOrFail(cacheKey, prev, now, ytRes.error || 'Could not fetch YouTube oEmbed metadata.', 'failed', ytRes.status, ytRes.finalUrl),
    };
  }

  // 5. X / Twitter post (public unauthenticated oEmbed, text-only snippet)
  if (source.platform === 'x' && source.source_type === 'social_post') {
    const oembedUrl = `https://publish.twitter.com/oembed?url=${encodeURIComponent(targetUrl)}&omit_script=1`;
    const xRes = await safeHttpGet(oembedUrl, 'application/json', opts.signal);
    if (xRes.ok) {
      try {
        const data = JSON.parse(xRes.body) as Record<string, any>;
        const payload = emptyPayload(cacheKey, now);
        payload.provider = 'x_oembed';
        payload.author = cleanText(data.author_name, 120);
        payload.author_url = sanitizeAndNormalizeUrl(data.author_url);
        payload.site_name = 'X';
        payload.canonical_url = sanitizeAndNormalizeUrl(data.url) || targetUrl;
        payload.title = payload.author ? `Post by ${payload.author}` : 'X Post';
        payload.description = cleanText(typeof data.html === 'string' ? data.html : null, 400);
        payload.http_status = xRes.status;
        payload.final_url = payload.canonical_url;
        payload.extra = {
          post_id: source.source_meta?.post_id || null,
          handle: source.source_meta?.handle || null,
        };
        payload.provenance = {
          ...(payload.author ? { author: 'x_oembed:author_name' } : {}),
          ...(payload.description ? { description: 'x_oembed:html_text_stripped' } : {}),
          canonical_url: 'x_oembed:url',
        };
        return { cached: false, metadata: finalizeSuccess(payload, now, Boolean(payload.author || payload.description)) };
      } catch {
        // Fall through
      }
    }
    let xErr = xRes.error || 'Could not retrieve X post metadata (post may be unavailable, deleted, or protected).';
    let xExtra: Record<string, unknown> | undefined;
    if (isCloudFallbackBlockStatus(xRes.status)) {
      const fb = await tryCloudFallbackMetadata(
        targetUrl,
        cacheKey,
        now,
        'x',
        `http_${xRes.status}`,
        xRes.error || `X oEmbed HTTP ${xRes.status}`
      );
      if (fb.payload) return { cached: false, metadata: fb.payload };
      xErr = `${xErr} | ${fb.diagnostics}`;
      xExtra = { fallback_keys_loaded: fb.configuredProviders, cloud_fallback_attempts: fb.attempts };
    }
    return {
      cached: false,
      metadata: preserveOrFail(
        cacheKey,
        prev,
        now,
        xErr,
        xRes.status === 404 ? 'unavailable' : 'failed',
        xRes.status,
        xRes.finalUrl,
        xExtra
      ),
    };
  }

  // 6. Reddit post (handle /s/ share links immediately via cloud/resolution; otherwise JSON + cloud fallback)
  if (source.platform === 'reddit' && source.source_type === 'social_post') {
    if (isRedditShareUrl(targetUrl)) {
      const fb = await tryCloudFallbackMetadata(
        targetUrl,
        cacheKey,
        now,
        'reddit',
        'reddit_share_url',
        'Reddit /s/ mobile share link requires redirect resolution and cloud extraction'
      );
      if (fb.payload) return { cached: false, metadata: fb.payload };
      return {
        cached: false,
        metadata: preserveOrFail(
          cacheKey,
          prev,
          now,
          `Could not resolve Reddit /s/ share link cleanly. | ${fb.diagnostics}`,
          'unavailable',
          null,
          targetUrl,
          { fallback_keys_loaded: fb.configuredProviders, cloud_fallback_attempts: fb.attempts }
        ),
      };
    }

    const cleanPathUrl = targetUrl.split(/[?#]/)[0].replace(/\/+$/, '');
    const jsonUrl = `${cleanPathUrl}.json?raw_json=1&limit=1`;
    const rRes = await safeHttpGet(jsonUrl, 'application/json', opts.signal);
    if (rRes.ok) {
      try {
        const parsed = JSON.parse(rRes.body);
        const post = parsed?.[0]?.data?.children?.[0]?.data;
        if (post && typeof post === 'object') {
          const payload = emptyPayload(cacheKey, now);
          payload.provider = 'reddit_json';
          payload.title = cleanText(post.title, 240);
          payload.description = cleanText(post.selftext, 400);
          payload.author = post.author ? `u/${post.author}` : null;
          payload.site_name = post.subreddit_name_prefixed || (post.subreddit ? `r/${post.subreddit}` : 'Reddit');
          payload.canonical_url = post.permalink ? `https://www.reddit.com${post.permalink}` : targetUrl;
          payload.published_at = Number.isFinite(Number(post.created_utc))
            ? new Date(Number(post.created_utc) * 1000).toISOString()
            : null;
          payload.http_status = rRes.status;
          payload.final_url = payload.canonical_url;

          const videoUrls: string[] = [];
          const audioUrls: string[] = [];
          const imageUrls: string[] = [];
          let hlsUrl: string | null = null;
          let dashUrl: string | null = null;
          let durationSeconds: number | null = null;

          const addRedditMediaFromObj = (obj: any) => {
            if (!obj || typeof obj !== 'object') return;
            const rv = obj.secure_media?.reddit_video || obj.media?.reddit_video || obj.preview?.reddit_video_preview;
            if (rv && typeof rv === 'object') {
              if (typeof rv.fallback_url === 'string') {
                const u = sanitizeAndNormalizeUrl(rv.fallback_url);
                if (u) {
                  videoUrls.push(u);
                  audioUrls.push(...deriveRedditAudioUrls(u, rv.has_audio !== false));
                }
              }
              if (typeof rv.hls_url === 'string') {
                const u = sanitizeAndNormalizeUrl(rv.hls_url);
                if (u) {
                  hlsUrl = hlsUrl || u;
                  videoUrls.push(u);
                }
              }
              if (typeof rv.dash_url === 'string') {
                const u = sanitizeAndNormalizeUrl(rv.dash_url);
                if (u) dashUrl = dashUrl || u;
              }
              if (Number.isFinite(Number(rv.duration)) && durationSeconds === null) {
                durationSeconds = Number(rv.duration);
              }
            }
            if (typeof obj.url_overridden_by_dest === 'string') {
              const dest = sanitizeAndNormalizeUrl(obj.url_overridden_by_dest);
              if (dest && /\.(?:jpg|jpeg|png|webp|gif)(?:[?#]|$)|i\.redd\.it|i\.imgur\.com/i.test(dest)) {
                imageUrls.push(dest);
              } else if (dest && /\.(?:mp4|mov|webm)(?:[?#]|$)|v\.redd\.it/i.test(dest)) {
                videoUrls.push(dest);
                audioUrls.push(...deriveRedditAudioUrls(dest, true));
              }
            }
            if (obj.media_metadata && typeof obj.media_metadata === 'object') {
              const galleryIds = Array.isArray(obj.gallery_data?.items)
                ? obj.gallery_data.items.map((it: any) => String(it?.media_id || ''))
                : Object.keys(obj.media_metadata);
              for (const gid of galleryIds) {
                const item = obj.media_metadata[gid];
                const rawImg = item?.s?.u || item?.s?.gif || item?.s?.mp4;
                if (typeof rawImg === 'string') {
                  const u = sanitizeAndNormalizeUrl(decodeHtmlEntities(rawImg));
                  if (u) {
                    if (/\.mp4(?:[?#]|$)/i.test(u)) videoUrls.push(u);
                    else imageUrls.push(u);
                  }
                }
              }
            }
            const prevSrc = obj.preview?.images?.[0]?.source?.url;
            if (typeof prevSrc === 'string') {
              const u = sanitizeAndNormalizeUrl(decodeHtmlEntities(prevSrc));
              if (u) imageUrls.push(u);
            }
          };

          addRedditMediaFromObj(post);
          if (Array.isArray(post.crosspost_parent_list)) {
            for (const cp of post.crosspost_parent_list) addRedditMediaFromObj(cp);
          }
          const thumbNorm = typeof post.thumbnail === 'string' && /^https?:\/\//i.test(post.thumbnail)
            ? sanitizeAndNormalizeUrl(post.thumbnail)
            : null;
          if (thumbNorm) imageUrls.push(thumbNorm);

          payload.thumbnail_url = imageUrls[0] || thumbNorm || null;
          payload.duration_seconds = durationSeconds;
          const redditManifest = buildMediaManifestFromUrls({
            baseUrl: payload.canonical_url,
            hasVideoHint: Boolean(post.is_video || videoUrls.length > 0),
            videoUrls,
            audioUrls,
            imageUrls,
          });
          payload.mediaManifest = redditManifest;
          payload.extra = {
            subreddit: post.subreddit || null,
            score: Number.isFinite(Number(post.score)) ? Number(post.score) : null,
            num_comments: Number.isFinite(Number(post.num_comments)) ? Number(post.num_comments) : null,
            is_self: Boolean(post.is_self),
            domain: post.domain || null,
            media_manifest: redditManifest,
            ...(videoUrls[0] ? { video_url: videoUrls[0], video_urls: redditManifest.videoUrls } : {}),
            ...(hlsUrl ? { hls_url: hlsUrl } : {}),
            ...(dashUrl ? { dash_url: dashUrl } : {}),
            ...(redditManifest.audioUrls[0] ? { audio_url: redditManifest.audioUrls[0], audio_urls: redditManifest.audioUrls } : {}),
            ...(redditManifest.imageUrls.length > 0 ? { images: redditManifest.imageUrls } : {}),
            ...(payload.thumbnail_url ? { thumbnail_url: payload.thumbnail_url } : {}),
            ...(durationSeconds != null ? { duration_seconds: durationSeconds } : {}),
          };
          payload.provenance = {
            ...(payload.title ? { title: 'reddit_json:data.title' } : {}),
            ...(payload.author ? { author: 'reddit_json:data.author' } : {}),
            ...(payload.published_at ? { published_at: 'reddit_json:data.created_utc' } : {}),
            site_name: 'reddit_json:data.subreddit_name_prefixed',
          };
          return { cached: false, metadata: finalizeSuccess(payload, now, Boolean(payload.title)) };
        }
      } catch {
        // Fall through to cloud fallback when direct JSON is malformed or missing
      }
    }

    const fb = await tryCloudFallbackMetadata(
      targetUrl,
      cacheKey,
      now,
      'reddit',
      rRes.status ? `http_${rRes.status}` : 'reddit_direct_failed',
      rRes.error || `Reddit JSON HTTP ${rRes.status || 'error'}`
    );
    if (fb.payload) return { cached: false, metadata: fb.payload };
    return {
      cached: false,
      metadata: preserveOrFail(
        cacheKey,
        prev,
        now,
        `Reddit extraction unavailable (HTTP ${rRes.status || 'err'}). Use manual content import linked to this capture if needed. | ${fb.diagnostics}`,
        'unavailable',
        rRes.status,
        rRes.finalUrl,
        { fallback_keys_loaded: fb.configuredProviders, cloud_fallback_attempts: fb.attempts }
      ),
    };
  }

  // 7. arXiv paper (public Atom API)
  if (source.platform === 'arxiv' && typeof source.source_meta?.paper_id === 'string') {
    const paperId = source.source_meta.paper_id;
    const atomUrl = `https://export.arxiv.org/api/query?id_list=${encodeURIComponent(paperId)}`;
    const aRes = await safeHttpGet(atomUrl, 'application/atom+xml,application/xml;q=0.9');
    if (aRes.ok && aRes.body.includes('<entry>')) {
      const entry = /<entry>([\s\S]*?)<\/entry>/i.exec(aRes.body)?.[1] || '';
      const title = cleanText(/<title>([\s\S]*?)<\/title>/i.exec(entry)?.[1], 240);
      const summary = cleanText(/<summary>([\s\S]*?)<\/summary>/i.exec(entry)?.[1], 500);
      const published = cleanText(/<published>([\s\S]*?)<\/published>/i.exec(entry)?.[1], 60);
      const authors = [...entry.matchAll(/<name>([\s\S]*?)<\/name>/gi)]
        .map((m) => cleanText(m[1], 80))
        .filter(Boolean) as string[];
      if (title) {
        const payload = emptyPayload(cacheKey, now);
        payload.provider = 'arxiv_atom';
        payload.title = title;
        payload.description = summary;
        payload.author = authors.length ? authors.slice(0, 5).join(', ') + (authors.length > 5 ? ` (+${authors.length - 5})` : '') : null;
        payload.site_name = 'arXiv';
        payload.canonical_url = `https://arxiv.org/abs/${paperId}`;
        payload.published_at = published;
        payload.http_status = aRes.status;
        payload.final_url = payload.canonical_url;
        payload.extra = { paper_id: paperId, author_count: authors.length };
        payload.provenance = {
          title: 'arxiv_atom:entry.title',
          ...(summary ? { description: 'arxiv_atom:entry.summary' } : {}),
          ...(authors.length ? { author: 'arxiv_atom:entry.author' } : {}),
          ...(published ? { published_at: 'arxiv_atom:entry.published' } : {}),
        };
        return { cached: false, metadata: finalizeSuccess(payload, now, Boolean(title && summary)) };
      }
    }
  }

  // 8. Direct remote media / document URLs (use HEAD to avoid downloading large binaries)
  if (['image', 'audio', 'video', 'document'].includes(source.source_type) && source.platform === 'web') {
    const headRes = await safeHttpHead(targetUrl, opts.signal);
    if (!headRes.ok) {
      return {
        cached: false,
        metadata: preserveOrFail(cacheKey, prev, now, headRes.error || 'Could not inspect remote file headers.', 'failed', headRes.status, headRes.finalUrl),
      };
    }
    const payload = emptyPayload(cacheKey, now);
    payload.provider = 'http_head';
    payload.title = decodeURIComponent(targetUrl.split('/').pop()?.split('?')[0] || targetUrl);
    payload.site_name = extractDomain(headRes.finalUrl);
    payload.canonical_url = headRes.finalUrl;
    payload.final_url = headRes.finalUrl;
    payload.http_status = headRes.status;
    payload.mime_type = headRes.contentType || null;
    payload.file_size_bytes = headRes.contentLength;
    payload.published_at = headRes.lastModified;
    const headManifest = buildMediaManifestFromUrls({
      baseUrl: headRes.finalUrl,
      contentType: headRes.contentType || null,
      videoUrls: source.source_type === 'video' ? [headRes.finalUrl] : [],
      audioUrls: source.source_type === 'audio' ? [headRes.finalUrl] : [],
      imageUrls: source.source_type === 'image' ? [headRes.finalUrl] : [],
      documentUrls: source.source_type === 'document' ? [headRes.finalUrl] : [],
    });
    payload.mediaManifest = headManifest;
    payload.extra = { ...(payload.extra || {}), media_manifest: headManifest };
    payload.provenance = {
      title: 'url:filename',
      ...(payload.mime_type ? { mime_type: 'http_head:content-type' } : {}),
      ...(payload.file_size_bytes != null ? { file_size_bytes: 'http_head:content-length' } : {}),
      ...(payload.published_at ? { published_at: 'http_head:last-modified' } : {}),
    };
    return { cached: false, metadata: finalizeSuccess(payload, now, Boolean(payload.mime_type || payload.file_size_bytes != null)) };
  }

  // 9. Standard HTML metadata fetch for websites, articles, docs, profiles, etc.
  return { cached: false, metadata: await extractHtmlFallback(targetUrl, cacheKey, prev, now, opts.signal, source.platform) };
}
