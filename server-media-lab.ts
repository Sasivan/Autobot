import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { resolveConfinedCapturePath } from './server-capture.ts';
import { runWhisperOnWav } from './server-processors.ts';
import { safeHttpGet, validatePublicTargetUrl } from './server-resource-enrichment.ts';
import { extractViaApify, isCloudFallbackConfigured } from './server-cloud-fallback.ts';
import type { DiscoveredMediaManifest } from './server-media-manifest.ts';

export const YTDLP_SAFE_FORMAT_SELECTOR =
  'best[filesize<95M][ext=mp4]/best[filesize_approx<95M][ext=mp4]/best[height<=480][ext=mp4]/best[height<=360]/worst[ext=mp4]/worst';
export const YTDLP_ASR_AUDIO_FORMAT_SELECTOR = 'bestaudio[filesize<30M]/bestaudio/worstaudio';
export const YTDLP_VISUAL_VIDEO_FORMAT_SELECTOR = 'best[height<=480][ext=mp4]/worst[ext=mp4]/worst';

const execFileAsync = promisify(execFile);

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname);
const MODELS_DIR = path.resolve(process.env.HIKIDASHI_MODELS?.trim() || path.join(ROOT, 'data', 'models'));
const WHISPER_CACHE_DIR = path.join(MODELS_DIR, 'transformers', 'Xenova', 'whisper-tiny');
const ASR_MODEL = process.env.HIKIDASHI_NODE_ASR_MODEL?.trim() || 'Xenova/whisper-tiny';

export const MAX_MEDIA_DOWNLOAD_BYTES = 100 * 1024 * 1024; // 100 MB cap
export const HEAVY_VIDEO_SKIP_BYTES = 25 * 1024 * 1024; // 25 MB cap before skipping full remote video downloads
const MAX_REDIRECTS = 5;
const DOWNLOAD_TIMEOUT_MS = 30_000;
const YTDLP_TIMEOUT_MS = 60_000;
const FFPROBE_TIMEOUT_MS = 20_000;
const FFMPEG_TIMEOUT_MS = 45_000;
const DIAG_CACHE_MS = 60_000;
const USER_AGENT = 'ReelVault-MediaLab/1.0 (+https://github.com/spanthetree/hikidashi)';

export type MediaAnalysisStatus = 'completed' | 'partial' | 'skipped' | 'unavailable' | 'failed';
export type MediaAcquisitionStatus = 'acquired' | 'reused_local' | 'unavailable' | 'failed';
export type MediaAsrStatus = 'transcribed' | 'no_speech_detected' | 'no_audio_track' | 'skipped' | 'failed';

export interface MediaStageLogEntry {
  stage: 'acquire' | 'ffprobe' | 'extract_audio' | 'transcribe';
  status: 'ok' | 'skipped' | 'unavailable' | 'failed';
  duration_ms: number;
  detail: string;
}

export interface MediaProbeInfo {
  format_name: string | null;
  format_long_name: string | null;
  duration_seconds: number | null;
  bit_rate: number | null;
  size_bytes: number | null;
  has_video: boolean;
  has_audio: boolean;
  video_codec: string | null;
  width: number | null;
  height: number | null;
  fps: number | null;
  audio_codec: string | null;
  sample_rate: number | null;
  channels: number | null;
  stream_count: number;
  tags: Record<string, string>;
}

export interface SourceForMediaLab {
  id: number;
  capture_id: number;
  platform: string;
  source_type: string;
  original_input: string;
  normalized_url: string | null;
  linked_shortcode: string | null;
  capture_input_kind: 'url' | 'file';
  capture_stored_filename: string | null;
  capture_original_filename: string | null;
  capture_mime_type: string | null;
  capture_title: string | null;
  item_media_path: string | null;
}

export interface PreviousMediaAnalysis {
  status: MediaAnalysisStatus;
  acquisition_status: MediaAcquisitionStatus;
  acquisition_method: string | null;
  media_rel_path: string | null;
  audio_rel_path: string | null;
  media_size_bytes: number | null;
  audio_size_bytes: number | null;
  probe: MediaProbeInfo | null;
  duration_seconds: number | null;
  has_video: boolean;
  has_audio: boolean;
  width: number | null;
  height: number | null;
  transcript: string | null;
  segments: [number, number, string][];
  language: string | null;
  asr_model: string | null;
  asr_status: MediaAsrStatus | null;
  processed_at: number | null;
  last_error: string | null;
}

export interface MediaAnalysisPayload {
  status: MediaAnalysisStatus;
  acquisition_status: MediaAcquisitionStatus;
  acquisition_method: string | null;
  media_rel_path: string | null;
  audio_rel_path: string | null;
  media_size_bytes: number | null;
  audio_size_bytes: number | null;
  probe_json: MediaProbeInfo | null;
  duration_seconds: number | null;
  has_video: boolean;
  has_audio: boolean;
  width: number | null;
  height: number | null;
  transcript: string | null;
  segments_json: [number, number, string][];
  language: string | null;
  asr_model: string | null;
  asr_status: MediaAsrStatus;
  processing_ms: number;
  stage_log_json: MediaStageLogEntry[];
  last_error: string | null;
  preserved_previous: boolean;
  processed_at: number | null;
  last_checked_at: number;
}

export interface MediaLabDiagnostics {
  ffmpeg: { available: boolean; path: string | null; version: string | null };
  ffprobe: { available: boolean; path: string | null; version: string | null };
  yt_dlp: { available: boolean; path: string | null; version: string | null };
  gallery_dl: { available: boolean; path: string | null; version: string | null };
  playwright: { available: boolean; chromium_path: string | null };
  whisper: { model: string; cached: boolean; cache_dir: string; engine: string };
  media_lab_dir_writable: boolean;
  checked_at: number;
}

const DIRECT_MEDIA_EXTS = new Set([
  '.mp4', '.m4v', '.webm', '.mov', '.mkv', '.avi',
  '.mp3', '.wav', '.m4a', '.aac', '.ogg', '.opus', '.flac',
]);

const CONTENT_TYPE_TO_EXT: Record<string, string> = {
  'video/mp4': '.mp4',
  'video/webm': '.webm',
  'video/quicktime': '.mov',
  'video/x-matroska': '.mkv',
  'audio/mpeg': '.mp3',
  'audio/mp3': '.mp3',
  'audio/wav': '.wav',
  'audio/x-wav': '.wav',
  'audio/wave': '.wav',
  'audio/mp4': '.m4a',
  'audio/x-m4a': '.m4a',
  'audio/aac': '.aac',
  'audio/ogg': '.ogg',
  'audio/opus': '.opus',
  'audio/flac': '.flac',
};

const YTDLP_PLATFORMS = new Set([
  'youtube', 'instagram', 'facebook', 'reddit', 'x', 'threads', 'tiktok',
  'tumblr', 'imgur', 'vimeo', 'dailymotion', 'twitch', 'soundcloud',
  'bilibili', 'rumble', 'peertube', 'bluesky',
]);

export function resolveConfinedMediaLabPath(baseDir: string, filename: string): string | null {
  if (!filename || filename.includes('\0') || filename.includes('/') || filename.includes('\\')) {
    return null;
  }
  const cleanBase = path.resolve(baseDir);
  const candidate = path.resolve(cleanBase, filename);
  if (!candidate.startsWith(cleanBase + path.sep)) return null;
  return candidate;
}

function resolveConfinedSubPath(baseDir: string, relPath: string): string | null {
  if (!relPath || relPath.includes('\0') || path.isAbsolute(relPath)) return null;
  const cleanBase = path.resolve(baseDir);
  const candidate = path.resolve(cleanBase, relPath);
  if (!candidate.startsWith(cleanBase + path.sep)) return null;
  return candidate;
}

function isExecutableFile(p: string): boolean {
  try {
    fs.accessSync(p, fs.constants.X_OK);
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

export function resolveYtDlpBinary(): string | null {
  const localBin = path.join(ROOT, 'bin', process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp');
  if (isExecutableFile(localBin)) return localBin;
  return null;
}

export function resolveYtDlpInvocation(): { command: string; prefixArgs: string[]; binaryPath: string } {
  const localBin = path.join(ROOT, 'bin', process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp');
  if (isExecutableFile(localBin)) {
    return { command: localBin, prefixArgs: [], binaryPath: localBin };
  }
  try {
    if (fs.statSync(localBin).isFile()) {
      return { command: 'python3', prefixArgs: [localBin], binaryPath: localBin };
    }
  } catch {
    // fallback to system PATH
  }
  return { command: 'yt-dlp', prefixArgs: [], binaryPath: 'yt-dlp' };
}

async function probeBinaryVersion(bin: string, args: string[]): Promise<{ available: boolean; path: string | null; version: string | null }> {
  try {
    const { stdout, stderr } = await execFileAsync(bin, args, { timeout: 6000, maxBuffer: 64 * 1024 });
    const firstLine = `${stdout || ''}\n${stderr || ''}`.split(/\r?\n/).find((l) => l.trim()) || '';
    return {
      available: true,
      path: bin,
      version: firstLine.trim().slice(0, 120) || 'available',
    };
  } catch {
    return { available: false, path: null, version: null };
  }
}

let diagCache: { data: MediaLabDiagnostics; expiresAt: number } | null = null;

export async function getMediaLabDiagnostics(mediaLabDir: string, force = false): Promise<MediaLabDiagnostics> {
  if (!force && diagCache && Date.now() < diagCache.expiresAt) {
    return diagCache.data;
  }

  const ytInv = resolveYtDlpInvocation();
  const [ffmpeg, ffprobe, ytDlp, galleryDl] = await Promise.all([
    probeBinaryVersion('ffmpeg', ['-version']),
    probeBinaryVersion('ffprobe', ['-version']),
    probeBinaryVersion(ytInv.command, [...ytInv.prefixArgs, '--version']),
    probeBinaryVersion('gallery-dl', ['--version']),
  ]);

  let chromiumPath: string | null = null;
  const pwCandidates = [
    process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE?.trim() || '',
    '/ms-playwright/chromium_headless_shell-1247/chrome-headless-shell-linux64/chrome-headless-shell',
  ].filter(Boolean);
  for (const c of pwCandidates) {
    if (isExecutableFile(c)) {
      chromiumPath = c;
      break;
    }
  }
  if (!chromiumPath && fs.existsSync('/ms-playwright')) {
    try {
      for (const dir of fs.readdirSync('/ms-playwright')) {
        if (dir.startsWith('chromium')) {
          const p1 = path.join('/ms-playwright', dir, 'chrome-headless-shell-linux64', 'chrome-headless-shell');
          if (isExecutableFile(p1)) {
            chromiumPath = p1;
            break;
          }
        }
      }
    } catch {
      // ignore
    }
  }

  let writable = false;
  try {
    fs.mkdirSync(mediaLabDir, { recursive: true });
    fs.accessSync(mediaLabDir, fs.constants.R_OK | fs.constants.W_OK);
    writable = true;
  } catch {
    writable = false;
  }

  const whisperCached =
    fs.existsSync(path.join(WHISPER_CACHE_DIR, 'config.json')) &&
    fs.existsSync(path.join(WHISPER_CACHE_DIR, 'onnx'));

  const data: MediaLabDiagnostics = {
    ffmpeg,
    ffprobe,
    yt_dlp: ytDlp,
    gallery_dl: galleryDl,
    playwright: {
      available: Boolean(chromiumPath),
      chromium_path: chromiumPath,
    },
    whisper: {
      model: ASR_MODEL,
      cached: whisperCached,
      cache_dir: 'data/models/transformers/Xenova/whisper-tiny',
      engine: '@huggingface/transformers (q8 local ONNX)',
    },
    media_lab_dir_writable: writable,
    checked_at: Math.floor(Date.now() / 1000),
  };

  diagCache = { data, expiresAt: Date.now() + DIAG_CACHE_MS };
  return data;
}

function parseFrameRate(raw: unknown): number | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const parts = raw.split('/');
  if (parts.length === 2) {
    const num = Number(parts[0]);
    const den = Number(parts[1]);
    if (Number.isFinite(num) && Number.isFinite(den) && den > 0) {
      return Math.round((num / den) * 100) / 100;
    }
  }
  const val = Number(raw);
  return Number.isFinite(val) && val > 0 ? Math.round(val * 100) / 100 : null;
}

export async function probeMediaFile(filePath: string): Promise<MediaProbeInfo> {
  const absPath = path.resolve(filePath);
  const { stdout } = await execFileAsync(
    'ffprobe',
    ['-v', 'quiet', '-print_format', 'json', '-show_format', '-show_streams', absPath],
    { timeout: FFPROBE_TIMEOUT_MS, maxBuffer: 2 * 1024 * 1024 }
  );

  const parsed = JSON.parse(stdout || '{}') as {
    format?: Record<string, unknown>;
    streams?: Record<string, unknown>[];
  };
  const fmt = parsed.format || {};
  const streams = Array.isArray(parsed.streams) ? parsed.streams : [];
  const videoStream = streams.find((s) => s.codec_type === 'video' && (s.disposition as Record<string, unknown> | undefined)?.attached_pic !== 1) || null;
  const audioStream = streams.find((s) => s.codec_type === 'audio') || null;

  const durationRaw = fmt.duration ?? videoStream?.duration ?? audioStream?.duration;
  const durationNum = durationRaw != null ? Number(durationRaw) : NaN;
  const bitRateNum = fmt.bit_rate != null ? Number(fmt.bit_rate) : NaN;
  const sizeNum = fmt.size != null ? Number(fmt.size) : NaN;

  const rawTags = (fmt.tags && typeof fmt.tags === 'object' ? fmt.tags : {}) as Record<string, unknown>;
  const safeTags: Record<string, string> = {};
  for (const [k, v] of Object.entries(rawTags).slice(0, 16)) {
    if (typeof v === 'string' && v.trim()) {
      safeTags[k.slice(0, 40)] = v.trim().slice(0, 160);
    }
  }

  const sampleRateNum = audioStream?.sample_rate != null ? Number(audioStream.sample_rate) : NaN;
  const channelsNum = audioStream?.channels != null ? Number(audioStream.channels) : NaN;
  const widthNum = videoStream?.width != null ? Number(videoStream.width) : NaN;
  const heightNum = videoStream?.height != null ? Number(videoStream.height) : NaN;

  return {
    format_name: typeof fmt.format_name === 'string' ? fmt.format_name : null,
    format_long_name: typeof fmt.format_long_name === 'string' ? fmt.format_long_name : null,
    duration_seconds: Number.isFinite(durationNum) && durationNum >= 0 ? Math.round(durationNum * 1000) / 1000 : null,
    bit_rate: Number.isFinite(bitRateNum) && bitRateNum > 0 ? Math.round(bitRateNum) : null,
    size_bytes: Number.isFinite(sizeNum) && sizeNum >= 0 ? Math.round(sizeNum) : null,
    has_video: Boolean(videoStream),
    has_audio: Boolean(audioStream),
    video_codec: typeof videoStream?.codec_name === 'string' ? videoStream.codec_name : null,
    width: Number.isFinite(widthNum) && widthNum > 0 ? Math.round(widthNum) : null,
    height: Number.isFinite(heightNum) && heightNum > 0 ? Math.round(heightNum) : null,
    fps: parseFrameRate(videoStream?.avg_frame_rate ?? videoStream?.r_frame_rate),
    audio_codec: typeof audioStream?.codec_name === 'string' ? audioStream.codec_name : null,
    sample_rate: Number.isFinite(sampleRateNum) && sampleRateNum > 0 ? Math.round(sampleRateNum) : null,
    channels: Number.isFinite(channelsNum) && channelsNum > 0 ? Math.round(channelsNum) : null,
    stream_count: streams.length,
    tags: safeTags,
  };
}

export async function extractAudioWav(inputPath: string, outWavPath: string): Promise<{ sizeBytes: number }> {
  const absIn = path.resolve(inputPath);
  const absOut = path.resolve(outWavPath);
  const tmpOut = `${absOut}.tmp.wav`;

  try {
    await execFileAsync(
      'ffmpeg',
      ['-y', '-hide_banner', '-loglevel', 'error', '-i', absIn, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', tmpOut],
      { timeout: FFMPEG_TIMEOUT_MS, maxBuffer: 512 * 1024 }
    );
    const stat = fs.statSync(tmpOut);
    if (stat.size <= 44) {
      throw new Error('Extracted WAV contains no audio samples.');
    }
    fs.renameSync(tmpOut, absOut);
    return { sizeBytes: stat.size };
  } catch (err) {
    try {
      if (fs.existsSync(tmpOut)) fs.unlinkSync(tmpOut);
    } catch {
      // ignore cleanup errors
    }
    throw err;
  }
}

function isDirectMediaUrl(urlStr: string): boolean {
  try {
    const parsed = new URL(urlStr);
    const ext = path.extname(parsed.pathname.toLowerCase());
    return DIRECT_MEDIA_EXTS.has(ext);
  } catch {
    return false;
  }
}

async function safeDownloadDirectMedia(
  rawUrl: string,
  mediaLabDir: string,
  sourceId: number
): Promise<{ ok: true; filePath: string; relPath: string; sizeBytes: number; method: string } | { ok: false; status: 'unavailable' | 'failed'; reason: string }> {
  let currentUrl = rawUrl;
  let res: Response | null = null;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const check = await validatePublicTargetUrl(currentUrl);
    if (!check.ok) {
      return { ok: false, status: 'failed', reason: check.reason };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), DOWNLOAD_TIMEOUT_MS);
    try {
      const response = await fetch(check.url.toString(), {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
        headers: { 'User-Agent': USER_AGENT, Accept: 'video/*,audio/*,*/*;q=0.5' },
      });

      if (response.status >= 300 && response.status < 400) {
        const loc = response.headers.get('location');
        await response.body?.cancel().catch(() => {});
        if (!loc) return { ok: false, status: 'failed', reason: `Redirect HTTP ${response.status} missing Location header.` };
        currentUrl = new URL(loc, check.url).toString();
        continue;
      }

      res = response;
      break;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return { ok: false, status: 'failed', reason: `Download failed: ${msg.slice(0, 180)}` };
    } finally {
      clearTimeout(timer);
    }
  }

  if (!res) {
    return { ok: false, status: 'failed', reason: `Too many redirects (max ${MAX_REDIRECTS}).` };
  }
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    return { ok: false, status: res.status === 401 || res.status === 403 || res.status === 404 ? 'unavailable' : 'failed', reason: `Remote server returned HTTP ${res.status}.` };
  }

  const contentType = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  if (contentType.startsWith('text/html') || contentType.startsWith('application/json')) {
    await res.body?.cancel().catch(() => {});
    return { ok: false, status: 'unavailable', reason: `URL returned ${contentType} instead of a media stream.` };
  }

  const contentLength = Number(res.headers.get('content-length') || '0');
  const isVideoStream = contentType.startsWith('video/') || /\.(?:mp4|mov|webm|mkv)(?:[?#]|$)/i.test(currentUrl);
  const sizeCap = isVideoStream ? HEAVY_VIDEO_SKIP_BYTES : MAX_MEDIA_DOWNLOAD_BYTES;
  if (Number.isFinite(contentLength) && contentLength > sizeCap) {
    await res.body?.cancel().catch(() => {});
    return {
      ok: false,
      status: 'unavailable',
      reason: isVideoStream
        ? `Skipped heavy full-resolution video download (${Math.round(contentLength / (1024 * 1024))} MB > ${Math.round(HEAVY_VIDEO_SKIP_BYTES / (1024 * 1024))} MB); external playback link preserved.`
        : `Remote file exceeds ${Math.round(sizeCap / (1024 * 1024))} MB limit.`,
    };
  }

  const urlExt = (() => {
    try {
      const e = path.extname(new URL(currentUrl).pathname.toLowerCase());
      return DIRECT_MEDIA_EXTS.has(e) ? e : null;
    } catch {
      return null;
    }
  })();
  const ext = CONTENT_TYPE_TO_EXT[contentType] || urlExt || '.mp4';
  const relPath = `source_${sourceId}_media${ext}`;
  const finalPath = resolveConfinedMediaLabPath(mediaLabDir, relPath);
  if (!finalPath) {
    return { ok: false, status: 'failed', reason: 'Invalid confined storage path.' };
  }
  const partPath = `${finalPath}.part`;

  fs.mkdirSync(mediaLabDir, { recursive: true });
  const ws = fs.createWriteStream(partPath);
  let total = 0;

  try {
    if (!res.body) throw new Error('Empty response body.');
    const reader = res.body.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > sizeCap) {
        await reader.cancel().catch(() => {});
        throw new Error(
          isVideoStream
            ? `Skipped heavy remote video stream (>${Math.round(HEAVY_VIDEO_SKIP_BYTES / (1024 * 1024))} MB); external playback link preserved.`
            : `Downloaded stream exceeded ${Math.round(sizeCap / (1024 * 1024))} MB limit.`
        );
      }
      ws.write(Buffer.from(value));
    }
    await new Promise<void>((resolve, reject) => {
      ws.on('finish', resolve);
      ws.on('error', reject);
      ws.end();
    });
    if (total === 0) throw new Error('Downloaded media file was empty.');
    fs.renameSync(partPath, finalPath);
    return { ok: true, filePath: finalPath, relPath, sizeBytes: total, method: 'direct_http' };
  } catch (err) {
    ws.destroy();
    try {
      if (fs.existsSync(partPath)) fs.unlinkSync(partPath);
    } catch {
      // ignore
    }
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, status: 'failed', reason: msg.slice(0, 200) };
  }
}

function summarizeYtDlpError(stderr: string, fallback: string): string {
  const clean = stderr
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .filter((l) => !l.startsWith('[download]'))
    .join(' | ');
  const msg = clean || fallback;
  if (/sign in to confirm|not a bot|cookies/i.test(msg)) {
    return `Platform blocked anonymous access (login/bot verification required): ${msg.slice(0, 220)}`;
  }
  if (/private|login required|unavailable|removed|deleted/i.test(msg)) {
    return `Media unavailable or requires login: ${msg.slice(0, 220)}`;
  }
  if (/max-filesize|file is larger/i.test(msg)) {
    return `Media exceeds ${Math.round(MAX_MEDIA_DOWNLOAD_BYTES / (1024 * 1024))} MB size limit.`;
  }
  return msg.slice(0, 260);
}

async function downloadViaYtDlp(
  rawUrl: string,
  mediaLabDir: string,
  sourceId: number,
  options: {
    extraArgs?: string[];
    overrideUrl?: string;
    filePrefix?: string;
    formatSelector?: string;
    maxFilesize?: string;
  } = {}
): Promise<{ ok: true; filePath: string; relPath: string; sizeBytes: number; method: string } | { ok: false; status: 'unavailable' | 'failed'; reason: string }> {
  const ytInv = resolveYtDlpInvocation();
  const targetToFetch = options.overrideUrl || rawUrl;
  const check = await validatePublicTargetUrl(targetToFetch);
  if (!check.ok) {
    return { ok: false, status: 'failed', reason: check.reason };
  }

  // yt-dlp does not support threads.com / threads.net natively; resolve progressive MP4 directly.
  if (isThreadsUrl(check.url.toString())) {
    const resolved = await resolveThreadsDirectVideoUrls(check.url.toString());
    if (resolved.length === 0) {
      return {
        ok: false,
        status: 'unavailable',
        reason: 'No video stream found in this Threads post (it may be text or image-only, or require login).',
      };
    }
    const prefix = options.filePrefix || `source_${sourceId}_ytdlp`;
    fs.mkdirSync(mediaLabDir, { recursive: true });
    const directRes = await downloadDirectToAttachmentDir(resolved[0], mediaLabDir, prefix, 'video');
    if (directRes.ok) {
      return {
        ok: true,
        filePath: directRes.filePath,
        relPath: directRes.filename,
        sizeBytes: directRes.bytes,
        method: 'threads_direct_mp4',
      };
    }
    return { ok: false, status: 'failed', reason: directRes.reason };
  }

  fs.mkdirSync(mediaLabDir, { recursive: true });
  const prefix = options.filePrefix || `source_${sourceId}_ytdlp`;
  // Clean up any stale temp files for this source prefix before running
  try {
    for (const entry of fs.readdirSync(mediaLabDir)) {
      if (entry.startsWith(`${prefix}.`) && !entry.endsWith('.wav')) {
        fs.unlinkSync(path.join(mediaLabDir, entry));
      }
    }
  } catch {
    // ignore cleanup failures
  }

  const outTemplate = path.join(mediaLabDir, `${prefix}.%(ext)s`);
  const findDownloaded = (): string | null => {
    try {
      for (const entry of fs.readdirSync(mediaLabDir)) {
        if (
          entry.startsWith(`${prefix}.`) &&
          !entry.endsWith('.part') &&
          !entry.endsWith('.ytdl') &&
          !entry.endsWith('.vtt') &&
          !entry.endsWith('.srt')
        ) {
          return entry;
        }
      }
    } catch {
      return null;
    }
    return null;
  };

  const formatSelector = options.formatSelector || YTDLP_ASR_AUDIO_FORMAT_SELECTOR;
  const maxFilesize = options.maxFilesize || '25M';
  const baseExtra = options.extraArgs || [];

  const runYtDlp = async (extraArgs: string[] = []): Promise<{ ok: true } | { ok: false; stderr: string; message: string }> => {
    const args = [
      ...ytInv.prefixArgs,
      '--no-playlist',
      '--no-warnings',
      '--no-progress',
      '--socket-timeout', '20',
      '--retries', '1',
      '--max-filesize', maxFilesize,
      '-f', formatSelector,
      ...baseExtra,
      ...extraArgs,
      '-o', outTemplate,
      '--',
      check.url.toString(),
    ];
    try {
      await execFileAsync(ytInv.command, args, { timeout: YTDLP_TIMEOUT_MS, maxBuffer: 1024 * 1024 });
      return { ok: true };
    } catch (err: any) {
      return {
        ok: false,
        stderr: typeof err?.stderr === 'string' ? err.stderr : '',
        message: err?.message || 'yt-dlp execution failed.',
      };
    }
  };

  let attempt = await runYtDlp();
  let foundRel = attempt.ok ? findDownloaded() : null;
  let clipped3m = false;

  // Retry long streams/VODs with first 3 minutes when exceeding the audio budget
  const hitSizeLimit =
    (!attempt.ok && /max-filesize|file is larger|exceeds.*30|exceeds.*95|exceeds.*100/i.test(`${attempt.stderr} ${attempt.message}`)) ||
    (attempt.ok && !foundRel);
  if (hitSizeLimit) {
    attempt = await runYtDlp(['--download-sections', '*0:00-3:00']);
    foundRel = attempt.ok ? findDownloaded() : null;
    clipped3m = Boolean(foundRel);
  }

  if (!attempt.ok && !foundRel) {
    const msg = summarizeYtDlpError(attempt.stderr, attempt.message);
    const isUnavailable = /blocked anonymous|requires login|unavailable|private|not a bot|cookies|403|404|429/i.test(msg);
    return { ok: false, status: isUnavailable ? 'unavailable' : 'failed', reason: msg };
  }

  if (!foundRel) {
    return { ok: false, status: 'unavailable', reason: 'yt-dlp exited cleanly but produced no audio/media file (format may be blocked or exceed size limit).' };
  }
  const finalPath = resolveConfinedMediaLabPath(mediaLabDir, foundRel);
  if (!finalPath || !fs.existsSync(finalPath)) {
    return { ok: false, status: 'failed', reason: 'Downloaded yt-dlp file path could not be verified.' };
  }
  const stat = fs.statSync(finalPath);
  if (stat.size === 0) {
    return { ok: false, status: 'failed', reason: 'Downloaded media file is empty.' };
  }
  return {
    ok: true,
    filePath: finalPath,
    relPath: foundRel,
    sizeBytes: stat.size,
    method: clipped3m ? 'yt_dlp_audio_clip_3m' : 'yt_dlp_audio',
  };
}

async function fetchYouTubeAutoSubtitlesText(
  rawUrl: string,
  mediaLabDir: string,
  sourceId: number
): Promise<string | null> {
  const ytInv = resolveYtDlpInvocation();
  const check = await validatePublicTargetUrl(rawUrl);
  if (!check.ok) return null;
  fs.mkdirSync(mediaLabDir, { recursive: true });
  const prefix = `source_${sourceId}_yt_sub`;
  const outTemplate = path.join(mediaLabDir, `${prefix}.%(ext)s`);
  try {
    await execFileAsync(
      ytInv.command,
      [
        ...ytInv.prefixArgs,
        '--no-playlist',
        '--no-warnings',
        '--no-progress',
        '--socket-timeout', '15',
        '--extractor-args', 'youtube:player_client=tv,mweb,web_embedded',
        '--write-auto-sub',
        '--sub-lang', 'en',
        '--skip-download',
        '-o', outTemplate,
        '--',
        check.url.toString(),
      ],
      { timeout: 30_000, maxBuffer: 512 * 1024 }
    );
    const subFile = fs
      .readdirSync(mediaLabDir)
      .find((entry) => entry.startsWith(`${prefix}.`) && (entry.endsWith('.vtt') || entry.endsWith('.srt')));
    if (!subFile) return null;
    const full = resolveConfinedMediaLabPath(mediaLabDir, subFile);
    if (!full || !fs.existsSync(full)) return null;
    const raw = fs.readFileSync(full, 'utf8');
    const lines = raw
      .split(/\r?\n/)
      .map((l) => l.replace(/<[^>]+>/g, '').trim())
      .filter((l) => l && !/^WEBVTT|^Kind:|^Language:|-->/i.test(l) && !/^\d+$/.test(l));
    const deduped: string[] = [];
    for (const line of lines) {
      if (deduped[deduped.length - 1] !== line) deduped.push(line);
    }
    const text = deduped.join(' ').replace(/\s+/g, ' ').trim();
    return text ? text.slice(0, 12_000) : null;
  } catch {
    return null;
  }
}

export async function persistHlsStreamWithFfmpeg(
  hlsUrl: string,
  mediaLabDir: string,
  sourceId: number
): Promise<{ ok: true; filePath: string; relPath: string; sizeBytes: number; method: string } | { ok: false; status: 'unavailable' | 'failed'; reason: string }> {
  const check = await validatePublicTargetUrl(hlsUrl);
  if (!check.ok) return { ok: false, status: 'failed', reason: check.reason };
  fs.mkdirSync(mediaLabDir, { recursive: true });
  const relPath = `source_${sourceId}_hls.mp4`;
  const finalPath = resolveConfinedMediaLabPath(mediaLabDir, relPath);
  if (!finalPath) return { ok: false, status: 'failed', reason: 'Invalid confined HLS output path.' };
  const tmpPath = `${finalPath}.part.mp4`;

  const runFfmpeg = async (clip60: boolean): Promise<boolean> => {
    removeIfExists(tmpPath);
    const args = [
      '-y', '-hide_banner', '-loglevel', 'error',
      '-i', check.url.toString(),
      ...(clip60 ? ['-t', '60'] : ['-t', '120']),
      '-c', 'copy',
      '-bsf:a', 'aac_adtstoasc',
      '-fs', '24M',
      tmpPath,
    ];
    try {
      await execFileAsync('ffmpeg', args, { timeout: FFMPEG_TIMEOUT_MS, maxBuffer: 512 * 1024 });
      return fs.existsSync(tmpPath) && fs.statSync(tmpPath).size > 1024;
    } catch {
      return false;
    }
  };

  let ok = await runFfmpeg(false);
  let method = 'ffmpeg_hls';
  if (!ok) {
    ok = await runFfmpeg(true);
    method = 'ffmpeg_hls_clip_60s';
  }
  if (!ok) {
    removeIfExists(tmpPath);
    return { ok: false, status: 'unavailable', reason: 'HLS stream could not be persisted via ffmpeg.' };
  }
  fs.renameSync(tmpPath, finalPath);
  return { ok: true, filePath: finalPath, relPath, sizeBytes: fs.statSync(finalPath).size, method };
}

async function fetchVimeoPublicOEmbedLite(targetUrl: string): Promise<{ ok: boolean; title: string | null; author: string | null; hlsUrl: string | null; playerUrl: string | null }> {
  try {
    const res = await safeHttpGet(`https://vimeo.com/api/oembed.json?url=${encodeURIComponent(targetUrl)}`, 'application/json');
    if (!res.ok || !res.body) return { ok: false, title: null, author: null, hlsUrl: null, playerUrl: null };
    const j = JSON.parse(res.body) as Record<string, any>;
    const htmlStr = typeof j.html === 'string' ? j.html : '';
    const srcMatch = /src=["'](https:\/\/player\.vimeo\.com\/video\/(\d+)[^"']*)["']/i.exec(htmlStr);
    const playerUrl = srcMatch ? `https://player.vimeo.com/video/${srcMatch[2]}` : null;
    let hlsUrl: string | null = null;
    if (srcMatch) {
      const cfgRes = await safeHttpGet(`https://player.vimeo.com/video/${srcMatch[2]}/config`, 'application/json');
      if (cfgRes.ok && cfgRes.body) {
        try {
          const cfg = JSON.parse(cfgRes.body) as Record<string, any>;
          const cdns = cfg?.request?.files?.hls?.cdns || {};
          for (const entry of Object.values(cdns) as Array<Record<string, any>>) {
            if (typeof entry?.url === 'string' && /^https:\/\//i.test(entry.url) && /\.m3u8/i.test(entry.url)) {
              hlsUrl = entry.url;
              break;
            }
          }
        } catch {
          hlsUrl = null;
        }
      }
    }
    return {
      ok: true,
      title: typeof j.title === 'string' ? j.title.trim().slice(0, 220) : null,
      author: typeof j.author_name === 'string' ? j.author_name.trim().slice(0, 120) : null,
      hlsUrl,
      playerUrl,
    };
  } catch {
    return { ok: false, title: null, author: null, hlsUrl: null, playerUrl: null };
  }
}

async function fetchYouTubePublicOEmbedLite(targetUrl: string): Promise<{ ok: boolean; title: string | null; author: string | null; thumbnailUrl: string | null }> {
  try {
    const res = await safeHttpGet(`https://www.youtube.com/oembed?url=${encodeURIComponent(targetUrl)}&format=json`, 'application/json');
    if (!res.ok || !res.body) return { ok: false, title: null, author: null, thumbnailUrl: null };
    const j = JSON.parse(res.body) as Record<string, any>;
    return {
      ok: true,
      title: typeof j.title === 'string' ? j.title.trim().slice(0, 220) : null,
      author: typeof j.author_name === 'string' ? j.author_name.trim().slice(0, 120) : null,
      thumbnailUrl: typeof j.thumbnail_url === 'string' ? j.thumbnail_url : null,
    };
  } catch {
    return { ok: false, title: null, author: null, thumbnailUrl: null };
  }
}

function removeIfExists(filePath: string | null): void {
  if (!filePath) return;
  try {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  } catch {
    // ignore cleanup errors
  }
}

export async function processMediaIntelligence(
  source: SourceForMediaLab,
  opts: {
    capturesDir: string;
    mediaDir: string;
    mediaLabDir: string;
    manifest?: DiscoveredMediaManifest | null;
    previous: PreviousMediaAnalysis | null;
    force?: boolean;
  }
): Promise<MediaAnalysisPayload> {
  const startedAt = Date.now();
  const checkedAt = Math.floor(startedAt / 1000);
  const stageLog: MediaStageLogEntry[] = [];
  const prev = opts.previous;
  const manifest = opts.manifest || null;

  const buildPreservedFailure = (
    status: MediaAnalysisStatus,
    acqStatus: MediaAcquisitionStatus,
    acqMethod: string | null,
    errorMsg: string
  ): MediaAnalysisPayload => {
    const hasPrevSuccess = Boolean(prev && (prev.status === 'completed' || prev.status === 'partial') && (prev.probe || prev.transcript));
    return {
      status: hasPrevSuccess ? prev!.status : status,
      acquisition_status: acqStatus,
      acquisition_method: hasPrevSuccess ? prev!.acquisition_method : acqMethod,
      media_rel_path: hasPrevSuccess ? prev!.media_rel_path : null,
      audio_rel_path: hasPrevSuccess ? prev!.audio_rel_path : null,
      media_size_bytes: hasPrevSuccess ? prev!.media_size_bytes : null,
      audio_size_bytes: hasPrevSuccess ? prev!.audio_size_bytes : null,
      probe_json: hasPrevSuccess ? prev!.probe : null,
      duration_seconds: hasPrevSuccess ? prev!.duration_seconds : null,
      has_video: hasPrevSuccess ? prev!.has_video : false,
      has_audio: hasPrevSuccess ? prev!.has_audio : false,
      width: hasPrevSuccess ? prev!.width : null,
      height: hasPrevSuccess ? prev!.height : null,
      transcript: hasPrevSuccess ? prev!.transcript : null,
      segments_json: hasPrevSuccess ? prev!.segments : [],
      language: hasPrevSuccess ? prev!.language : null,
      asr_model: hasPrevSuccess ? prev!.asr_model : null,
      asr_status: hasPrevSuccess ? (prev!.asr_status || 'skipped') : 'skipped',
      processing_ms: Date.now() - startedAt,
      stage_log_json: stageLog,
      last_error: errorMsg,
      preserved_previous: hasPrevSuccess,
      processed_at: hasPrevSuccess ? prev!.processed_at : null,
      last_checked_at: checkedAt,
    };
  };

  const platLower = (source.platform || '').toLowerCase();
  const MIXED_SOCIAL_PLATFORMS = new Set(['threads', 'x', 'bluesky', 'reddit', 'facebook', 'linkedin', 'instagram']);
  const isMixedSocial = MIXED_SOCIAL_PLATFORMS.has(platLower) || source.source_type === 'social_post';
  const hasManifestMedia = Boolean(manifest && (manifest.hasVideo || manifest.hasAudio));
  const isEligible =
    source.source_type === 'video' ||
    source.source_type === 'audio' ||
    hasManifestMedia ||
    YTDLP_PLATFORMS.has(platLower) ||
    isMixedSocial;

  if (!isEligible) {
    stageLog.push({
      stage: 'acquire',
      status: 'skipped',
      duration_ms: 0,
      detail: `No video/audio track discovered for ${platLower || 'source'}/${source.source_type}.`,
    });
    return buildPreservedFailure('skipped', 'unavailable', null, 'No audio/video stream discovered (skipped).');
  }

  // Stage 1: Acquire media
  const acqT0 = Date.now();
  let acquiredPath: string | null = null;
  let storedMediaRef: string | null = null;
  let mediaSizeBytes: number | null = null;
  let acqStatus: MediaAcquisitionStatus = 'unavailable';
  let acqMethod: string | null = null;
  let acqError: string | null = null;
  let fallbackLogged = false;

  if (source.capture_input_kind === 'file' && source.capture_stored_filename) {
    const capturePath = resolveConfinedCapturePath(opts.capturesDir, source.capture_stored_filename);
    if (capturePath && fs.existsSync(capturePath)) {
      acquiredPath = capturePath;
      storedMediaRef = `capture:${source.capture_stored_filename}`;
      mediaSizeBytes = fs.statSync(capturePath).size;
      acqStatus = 'reused_local';
      acqMethod = 'local_capture_file';
    } else {
      acqStatus = 'unavailable';
      acqError = 'Uploaded capture file is missing from data/captures/.';
    }
  } else if (source.linked_shortcode && source.item_media_path) {
    const existingMediaPath = resolveConfinedSubPath(opts.mediaDir, source.item_media_path);
    if (existingMediaPath && fs.existsSync(existingMediaPath)) {
      acquiredPath = existingMediaPath;
      storedMediaRef = `media:${source.item_media_path}`;
      mediaSizeBytes = fs.statSync(existingMediaPath).size;
      acqStatus = 'reused_local';
      acqMethod = 'existing_reel_media';
    }
  }

  const targetUrl = source.normalized_url || source.original_input;
  if (!acquiredPath && !acqError && source.capture_input_kind === 'url' && targetUrl) {
    // 1) Prioritize lightweight audio tracks first, then short/capped HLS/video streams (heavy >25MB video streams skipped automatically)
    const hlsUrls = (manifest?.videoUrls || []).filter((u) => /\.m3u8(?:[?#]|$)/i.test(u));
    const nonHlsVideoUrls = (manifest?.videoUrls || []).filter((u) => !/\.m3u8(?:[?#]|$)/i.test(u));
    const manifestDirectCandidates = [
      ...(manifest?.audioUrls || []),
      ...(isDirectMediaUrl(targetUrl) ? [targetUrl] : []),
      ...hlsUrls,
      ...nonHlsVideoUrls,
    ];
    for (const candidateUrl of manifestDirectCandidates) {
      if (isDirectMediaUrl(candidateUrl) || /\.(?:m3u8|mpd)(?:[?#]|$)/i.test(candidateUrl)) {
        const dl = /\.m3u8(?:[?#]|$)/i.test(candidateUrl)
          ? await persistHlsStreamWithFfmpeg(candidateUrl, opts.mediaLabDir, source.id)
          : await safeDownloadDirectMedia(candidateUrl, opts.mediaLabDir, source.id);
        if (dl.ok) {
          acquiredPath = dl.filePath;
          storedMediaRef = dl.relPath;
          mediaSizeBytes = dl.sizeBytes;
          acqStatus = 'acquired';
          acqMethod = dl.method;
          break;
        }
        if (!acqError) acqError = dl.reason;
      }
    }

    // 2) Try yt-dlp on targetUrl (if supported) or any embedded video iframe URL from manifest
    const embedYtDlpUrl = manifest?.videoUrls.find((u) => !isDirectMediaUrl(u) && /youtube|youtu\.be|vimeo|loom\.com|streamable\.com/i.test(u)) || null;
    const ytDlpTarget = YTDLP_PLATFORMS.has(platLower) ? targetUrl : embedYtDlpUrl;
    if (!acquiredPath && ytDlpTarget) {
      const dl = await downloadViaYtDlp(ytDlpTarget, opts.mediaLabDir, source.id);
      if (dl.ok) {
        acquiredPath = dl.filePath;
        storedMediaRef = dl.relPath;
        mediaSizeBytes = dl.sizeBytes;
        acqStatus = 'acquired';
        acqMethod = dl.method;
      } else {
        acqStatus = dl.status;
        acqMethod = 'yt_dlp';
        acqError = dl.reason;

        // 3) Platform-specific zero-login fallbacks
        const plat = platLower;
        const isAuthOrBot = /blocked anonymous|requires login|not a bot|cookies|401|403|429|login|sign in|redirect|checkpoint/i.test(dl.reason);
        if (
          isAuthOrBot &&
          (plat === 'instagram' || plat === 'tiktok' || plat === 'facebook' || plat === 'threads' || plat === 'linkedin') &&
          isCloudFallbackConfigured()
        ) {
          const apifyRes = await extractViaApify(targetUrl, plat);
          const directVideoUrl = apifyRes.ok ? apifyRes.videoUrls[0] : null;
          if (directVideoUrl) {
            const directDl = await safeDownloadDirectMedia(directVideoUrl, opts.mediaLabDir, source.id);
            if (directDl.ok) {
              acquiredPath = directDl.filePath;
              storedMediaRef = directDl.relPath;
              mediaSizeBytes = directDl.sizeBytes;
              acqStatus = 'acquired';
              acqMethod = 'apify_direct_cdn';
              acqError = null;
              fallbackLogged = true;
              stageLog.push({
                stage: 'acquire',
                status: 'ok',
                duration_ms: Date.now() - acqT0,
                detail: `fallback_used=apify: direct CDN download succeeded (${Math.round(directDl.sizeBytes / 1024)} KB).`,
              });
            }
          }
        } else if (plat === 'vimeo') {
          let vTitle: string | null = null;
          let vAuthor: string | null = null;
          let vPlayerUrl: string | null = null;
          try {
            const adapters = await import('./server-media-adapters.ts');
            const vOeAdapter = await adapters.extractVimeoPublicOEmbed(targetUrl);
            if (vOeAdapter.ok) {
              vTitle = vOeAdapter.title;
              vAuthor = vOeAdapter.author;
              vPlayerUrl = vOeAdapter.player_url;
            }
          } catch {
            // fall through to lite oEmbed
          }
          const vOe = await fetchVimeoPublicOEmbedLite(targetUrl);
          vTitle = vTitle || vOe.title;
          vAuthor = vAuthor || vOe.author;
          vPlayerUrl = vPlayerUrl || vOe.playerUrl;

          if (vOe.ok && vOe.hlsUrl) {
            const hlsDl = await persistHlsStreamWithFfmpeg(vOe.hlsUrl, opts.mediaLabDir, source.id);
            if (hlsDl.ok) {
              acquiredPath = hlsDl.filePath;
              storedMediaRef = hlsDl.relPath;
              mediaSizeBytes = hlsDl.sizeBytes;
              acqStatus = 'acquired';
              acqMethod = hlsDl.method;
              acqError = null;
              fallbackLogged = true;
              stageLog.push({
                stage: 'acquire',
                status: 'ok',
                duration_ms: Date.now() - acqT0,
                detail: `fallback_used=vimeo_oembed+ffmpeg_hls (${Math.round(hlsDl.sizeBytes / 1024)} KB).`,
              });
            }
          }

          if (!acquiredPath && vPlayerUrl) {
            const playerDl = await downloadViaYtDlp(targetUrl, opts.mediaLabDir, source.id, {
              overrideUrl: vPlayerUrl,
              extraArgs: ['--referer', 'https://vimeo.com/'],
            });
            if (playerDl.ok) {
              acquiredPath = playerDl.filePath;
              storedMediaRef = playerDl.relPath;
              mediaSizeBytes = playerDl.sizeBytes;
              acqStatus = 'acquired';
              acqMethod = 'vimeo_player_ytdlp';
              acqError = null;
              fallbackLogged = true;
              stageLog.push({
                stage: 'acquire',
                status: 'ok',
                duration_ms: Date.now() - acqT0,
                detail: `fallback_used=vimeo_player_referer (${Math.round(playerDl.sizeBytes / 1024)} KB).`,
              });
            }
          }

          if (!acquiredPath && (vTitle || vAuthor || vOe.ok)) {
            acqStatus = 'unavailable';
            acqMethod = 'vimeo_oembed';
            acqError = `Vimeo stream unavailable anonymously; preserved oEmbed metadata ("${vTitle || 'Untitled'}" by ${vAuthor || 'unknown'}).`;
            fallbackLogged = true;
            stageLog.push({
              stage: 'acquire',
              status: 'unavailable',
              duration_ms: Date.now() - acqT0,
              detail: `fallback_used=vimeo_oembed: ${acqError}`,
            });
          }
        } else if (plat === 'youtube' && isAuthOrBot) {
          // Retry with alternate public YouTube player clients before degrading to captions/oEmbed
          const retryDl = await downloadViaYtDlp(targetUrl, opts.mediaLabDir, source.id, {
            extraArgs: ['--extractor-args', 'youtube:player_client=tv,mweb,web_embedded'],
          });
          if (retryDl.ok) {
            acquiredPath = retryDl.filePath;
            storedMediaRef = retryDl.relPath;
            mediaSizeBytes = retryDl.sizeBytes;
            acqStatus = 'acquired';
            acqMethod = 'yt_dlp_alt_client';
            acqError = null;
            fallbackLogged = true;
            stageLog.push({
              stage: 'acquire',
              status: 'ok',
              duration_ms: Date.now() - acqT0,
              detail: `fallback_used=youtube_alt_client (${Math.round(retryDl.sizeBytes / 1024)} KB).`,
            });
          } else {
            const subText = await fetchYouTubeAutoSubtitlesText(targetUrl, opts.mediaLabDir, source.id);
            const ytOe = await fetchYouTubePublicOEmbedLite(targetUrl);
            if (subText || ytOe.ok) {
              acqStatus = 'unavailable';
              acqMethod = subText ? 'youtube_captions_oembed' : 'youtube_oembed';
              acqError = subText
                ? `YouTube bot challenge blocked audio stream; preserved auto-captions (${subText.length} chars) and oEmbed metadata ("${ytOe.title || 'Untitled'}" by ${ytOe.author || 'unknown'}).`
                : `YouTube bot challenge blocked anonymous stream download; preserved oEmbed metadata ("${ytOe.title || 'Untitled'}" by ${ytOe.author || 'unknown'}).`;
              fallbackLogged = true;
              stageLog.push({
                stage: 'acquire',
                status: 'unavailable',
                duration_ms: Date.now() - acqT0,
                detail: `fallback_used=${acqMethod}: ${acqError}`,
              });
              if (subText) {
                return {
                  status: 'partial',
                  acquisition_status: 'unavailable',
                  acquisition_method: acqMethod,
                  media_rel_path: null,
                  audio_rel_path: null,
                  media_size_bytes: null,
                  audio_size_bytes: null,
                  probe_json: null,
                  duration_seconds: null,
                  has_video: false,
                  has_audio: false,
                  width: null,
                  height: null,
                  transcript: subText,
                  segments_json: [[0, 0, subText]],
                  language: 'en',
                  asr_model: 'youtube_auto_sub',
                  asr_status: 'transcribed',
                  processing_ms: Date.now() - startedAt,
                  stage_log_json: stageLog,
                  last_error: acqError,
                  preserved_previous: false,
                  processed_at: checkedAt,
                  last_checked_at: checkedAt,
                };
              }
            }
          }
        }
      }
    } else {
      acqStatus = 'unavailable';
      acqError = `No automated media downloader for platform "${source.platform}". Upload the local video/audio file via Stage 1A Capture.`;
    }
  }

  if (!acquiredPath) {
    // 4) Clean exit: mixed social posts or non-AV URLs with genuinely no video/audio track return 'skipped'
    const noAvTrack =
      isMixedSocial &&
      !hasManifestMedia &&
      (!acqError || /no audio|no video|unsupported|no media|not eligible|no automated media downloader/i.test(acqError));
    if (noAvTrack || (!YTDLP_PLATFORMS.has(platLower) && !hasManifestMedia && source.source_type !== 'video' && source.source_type !== 'audio')) {
      stageLog.push({
        stage: 'acquire',
        status: 'skipped',
        duration_ms: Date.now() - acqT0,
        detail: 'No audio/video track discovered on source (skipped cleanly).',
      });
      return buildPreservedFailure('skipped', 'unavailable', acqMethod, 'No audio/video stream present on source (skipped).');
    }
    const reason = acqError || 'No local or publicly accessible media stream was available.';
    if (!fallbackLogged) {
      stageLog.push({
        stage: 'acquire',
        status: acqStatus === 'failed' ? 'failed' : 'unavailable',
        duration_ms: Date.now() - acqT0,
        detail: reason,
      });
    }
    return buildPreservedFailure(acqStatus === 'failed' ? 'failed' : 'unavailable', acqStatus, acqMethod, reason);
  }

  if (!fallbackLogged) {
    stageLog.push({
      stage: 'acquire',
      status: 'ok',
      duration_ms: Date.now() - acqT0,
      detail: `Acquired via ${acqMethod} (${Math.round((mediaSizeBytes || 0) / 1024)} KB).`,
    });
  }

  // Stage 2: FFprobe inspection
  const probeT0 = Date.now();
  let probe: MediaProbeInfo;
  try {
    probe = await probeMediaFile(acquiredPath);
    if (!probe.has_video && !probe.has_audio) {
      throw new Error('File contains neither video nor audio streams.');
    }
    stageLog.push({
      stage: 'ffprobe',
      status: 'ok',
      duration_ms: Date.now() - probeT0,
      detail: [
        probe.format_name || 'unknown',
        probe.duration_seconds != null ? `${probe.duration_seconds.toFixed(2)}s` : null,
        probe.has_video ? `${probe.video_codec || 'video'}${probe.width && probe.height ? ` ${probe.width}x${probe.height}` : ''}` : null,
        probe.has_audio ? `${probe.audio_codec || 'audio'}${probe.sample_rate ? ` ${probe.sample_rate}Hz` : ''}` : 'no audio',
      ]
        .filter(Boolean)
        .join(' · '),
    });
  } catch (err) {
    const msg = `FFprobe inspection failed: ${(err instanceof Error ? err.message : String(err)).slice(0, 220)}`;
    stageLog.push({ stage: 'ffprobe', status: 'failed', duration_ms: Date.now() - probeT0, detail: msg });
    return buildPreservedFailure('failed', acqStatus, acqMethod, msg);
  }

  // Stage 3: FFmpeg audio extraction (16 kHz mono WAV in data/media_lab/)
  let audioRelPath: string | null = null;
  let audioSizeBytes: number | null = null;
  let audioAbsPath: string | null = null;
  let transcript: string | null = null;
  let segments: [number, number, string][] = [];
  let language: string | null = null;
  let asrModel: string | null = null;
  let asrStatus: MediaAsrStatus = 'skipped';
  let partialError: string | null = null;

  if (!probe.has_audio) {
    asrStatus = 'no_audio_track';
    stageLog.push({
      stage: 'extract_audio',
      status: 'skipped',
      duration_ms: 0,
      detail: 'Media has no audio track.',
    });
    stageLog.push({
      stage: 'transcribe',
      status: 'skipped',
      duration_ms: 0,
      detail: 'Skipped because media has no audio track.',
    });
  } else {
    fs.mkdirSync(opts.mediaLabDir, { recursive: true });
    const wavRel = `source_${source.id}_audio.wav`;
    const wavAbs = resolveConfinedMediaLabPath(opts.mediaLabDir, wavRel);
    const wavTmpTest = wavAbs;
    const extT0 = Date.now();
    try {
      if (!wavTmpTest) throw new Error('Invalid confined WAV output path.');
      const res = await extractAudioWav(acquiredPath, wavTmpTest);
      audioRelPath = wavRel;
      audioSizeBytes = res.sizeBytes;
      audioAbsPath = wavTmpTest;
      stageLog.push({
        stage: 'extract_audio',
        status: 'ok',
        duration_ms: Date.now() - extT0,
        detail: `Extracted 16kHz mono WAV (${(res.sizeBytes / 1024).toFixed(1)} KB).`,
      });
    } catch (err) {
      partialError = `FFmpeg audio extraction failed: ${(err instanceof Error ? err.message : String(err)).slice(0, 220)}`;
      asrStatus = 'failed';
      stageLog.push({
        stage: 'extract_audio',
        status: 'failed',
        duration_ms: Date.now() - extT0,
        detail: partialError,
      });
      stageLog.push({
        stage: 'transcribe',
        status: 'skipped',
        duration_ms: 0,
        detail: 'Skipped due to audio extraction failure.',
      });
    }

    // Stage 4: Local Whisper transcription (Xenova/whisper-tiny q8)
    if (audioAbsPath) {
      const asrT0 = Date.now();
      try {
        const asr = await runWhisperOnWav(audioAbsPath);
        asrModel = asr.model;
        language = asr.language;
        if (asr.transcript.trim()) {
          transcript = asr.transcript.trim();
          segments = asr.segments;
          asrStatus = 'transcribed';
          stageLog.push({
            stage: 'transcribe',
            status: 'ok',
            duration_ms: Date.now() - asrT0,
            detail: `${asr.model}: ${segments.length} timestamped segment(s), ${transcript.length} chars.`,
          });
        } else {
          transcript = '';
          segments = [];
          asrStatus = 'no_speech_detected';
          stageLog.push({
            stage: 'transcribe',
            status: 'ok',
            duration_ms: Date.now() - asrT0,
            detail: `${asr.model}: no audible speech detected (silence or tone-only audio).`,
          });
        }
      } catch (err) {
        partialError = `Whisper transcription failed: ${(err instanceof Error ? err.message : String(err)).slice(0, 220)}`;
        if (targetUrl) {
          try {
            const sub = await fetchYouTubeAutoSubtitlesText(targetUrl, opts.mediaLabDir, source.id);
            if (sub && sub.trim()) {
              transcript = sub.trim();
              segments = [[0, 0, transcript]];
              asrStatus = 'transcribed';
              asrModel = 'subtitles_fallback';
              partialError = null;
              stageLog.push({
                stage: 'transcribe',
                status: 'ok',
                duration_ms: Date.now() - asrT0,
                detail: `Extracted subtitles (${transcript.length} chars) as fallback.`,
              });
            }
          } catch {
            // ignore subtitle extraction fallback error
          }
        }
        if (!transcript) {
          asrStatus = 'failed';
          asrModel = ASR_MODEL;
          stageLog.push({
            stage: 'transcribe',
            status: 'failed',
            duration_ms: Date.now() - asrT0,
            detail: partialError || 'Whisper transcription failed.',
          });
        }
      }
    }
  }

  const finalStatus: MediaAnalysisStatus = partialError ? 'partial' : 'completed';

  // If this succeeded cleanly with a different audio file? We always overwrite source_{id}_audio.wav atomically.
  // Keep downloaded media file inside mediaLabDir when acquired via HTTP/yt-dlp so re-runs or inspection work cleanly.
  if (finalStatus === 'completed' && !audioAbsPath) {
    removeIfExists(null);
  }

  return {
    status: finalStatus,
    acquisition_status: acqStatus,
    acquisition_method: acqMethod,
    media_rel_path: storedMediaRef,
    audio_rel_path: audioRelPath,
    media_size_bytes: mediaSizeBytes,
    audio_size_bytes: audioSizeBytes,
    probe_json: probe,
    duration_seconds: probe.duration_seconds,
    has_video: probe.has_video,
    has_audio: probe.has_audio,
    width: probe.width,
    height: probe.height,
    transcript,
    segments_json: segments,
    language,
    asr_model: asrModel,
    asr_status: asrStatus,
    processing_ms: Date.now() - startedAt,
    stage_log_json: stageLog,
    last_error: partialError,
    preserved_previous: false,
    processed_at: checkedAt,
    last_checked_at: checkedAt,
  };
}

// ============================================================================
// Manual Per-Item Media Download, Persistence & Delete Helpers
// ============================================================================

export type ManualMediaType = 'video' | 'audio' | 'image';

export interface SavedMediaItem {
  id: string;
  source_id: number;
  url: string;
  media_type: ManualMediaType;
  filename: string;
  local_url: string;
  label: string;
  mime_type: string;
  bytes: number;
  width: number | null;
  height: number | null;
  duration_seconds: number | null;
  method: string;
  downloaded_at: number;
}

export interface SavedMediaManifest {
  items: SavedMediaItem[];
  deleted_filenames: string[];
  deleted_audio_wav?: boolean;
}

const MANUAL_IMAGE_EXT_BY_CT: Record<string, string> = {
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'image/avif': '.avif',
  'image/bmp': '.bmp',
};

const MANUAL_ALLOWED_EXTS = new Set([
  '.mp4', '.m4v', '.webm', '.mov', '.mkv', '.avi',
  '.mp3', '.wav', '.m4a', '.aac', '.ogg', '.opus', '.flac',
  '.jpg', '.jpeg', '.png', '.webp', '.gif', '.avif', '.bmp',
]);

const EXT_TO_MIME: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.mkv': 'video/x-matroska',
  '.avi': 'video/x-msvideo',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/opus',
  '.flac': 'audio/flac',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.avif': 'image/avif',
  '.bmp': 'image/bmp',
};

function manualManifestPath(mediaLabDir: string, sourceId: number): string {
  return path.resolve(mediaLabDir, 'manual_manifests', `source_${sourceId}.json`);
}

function sourceAttachmentsDir(mediaLabDir: string, sourceId: number): string {
  return path.resolve(mediaLabDir, 'attachments', `source_${sourceId}`);
}

function resolveConfinedAttachmentFile(mediaLabDir: string, sourceId: number, filename: string): string | null {
  if (!filename || filename.includes('\0') || filename.includes('/') || filename.includes('\\') || filename.includes('..')) {
    return null;
  }
  const baseDir = sourceAttachmentsDir(mediaLabDir, sourceId);
  const abs = path.resolve(baseDir, filename);
  if (!abs.startsWith(baseDir + path.sep)) return null;
  return abs;
}

export function readSavedMediaManifest(mediaLabDir: string, sourceId: number): SavedMediaManifest {
  const mPath = manualManifestPath(mediaLabDir, sourceId);
  try {
    if (!fs.existsSync(mPath)) {
      return { items: [], deleted_filenames: [] };
    }
    const raw = JSON.parse(fs.readFileSync(mPath, 'utf8'));
    return {
      items: Array.isArray(raw?.items) ? raw.items : [],
      deleted_filenames: Array.isArray(raw?.deleted_filenames)
        ? raw.deleted_filenames.map((f: unknown) => String(f || '')).filter(Boolean)
        : [],
      deleted_audio_wav: Boolean(raw?.deleted_audio_wav),
    };
  } catch {
    return { items: [], deleted_filenames: [] };
  }
}

export function writeSavedMediaManifest(mediaLabDir: string, sourceId: number, manifest: SavedMediaManifest): void {
  const mPath = manualManifestPath(mediaLabDir, sourceId);
  fs.mkdirSync(path.dirname(mPath), { recursive: true });
  const tmpPath = `${mPath}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(manifest, null, 2), 'utf8');
  fs.renameSync(tmpPath, mPath);
}

export function getSavedMediaItems(
  mediaLabDir: string,
  sourceId: number
): { items: SavedMediaItem[]; deleted_filenames: string[]; deleted_audio_wav: boolean } {
  const manifest = readSavedMediaManifest(mediaLabDir, sourceId);
  const aliveItems = manifest.items.filter((item) => {
    const abs = resolveConfinedAttachmentFile(mediaLabDir, sourceId, item.filename);
    return Boolean(abs && fs.existsSync(abs));
  });
  return {
    items: aliveItems,
    deleted_filenames: manifest.deleted_filenames,
    deleted_audio_wav: Boolean(manifest.deleted_audio_wav),
  };
}

function makeManualItemId(mediaType: ManualMediaType, url: string): string {
  return crypto.createHash('sha256').update(`${mediaType}:${url.trim()}`).digest('hex').slice(0, 16);
}

function defaultExtForType(mediaType: ManualMediaType): string {
  if (mediaType === 'image') return '.jpg';
  if (mediaType === 'audio') return '.m4a';
  return '.mp4';
}

function isProbablyHlsUrl(rawUrl: string): boolean {
  return /\.m3u8(?:[?#]|$)/i.test(rawUrl);
}

export function isThreadsUrl(rawUrl: string): boolean {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase().replace(/^www\./, '');
    return host === 'threads.com' || host === 'threads.net' || host.endsWith('.threads.com') || host.endsWith('.threads.net');
  } catch {
    return false;
  }
}

function unescapeEmbeddedMediaUrl(raw: string): string {
  return raw
    .replace(/\\\//g, '/')
    .replace(/\\u0026/gi, '&')
    .replace(/\\u003d/gi, '=')
    .replace(/&amp;/gi, '&')
    .trim();
}

export async function resolveThreadsDirectVideoUrls(rawUrl: string): Promise<string[]> {
  let currentUrl = rawUrl;
  let html = '';

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const check = await validatePublicTargetUrl(currentUrl);
    if (!check.ok) return [];
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20_000);
    try {
      const response = await fetch(check.url.toString(), {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
        headers: {
          // Threads serves full server-rendered post JSON (including progressive video_versions) to link-preview crawlers.
          'User-Agent': 'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)',
          Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8',
        },
      });
      if (response.status >= 300 && response.status < 400) {
        const loc = response.headers.get('location');
        await response.body?.cancel().catch(() => {});
        if (!loc) return [];
        currentUrl = new URL(loc, check.url).toString();
        continue;
      }
      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        return [];
      }
      html = await response.text();
      break;
    } catch {
      return [];
    } finally {
      clearTimeout(timer);
    }
  }

  if (!html) return [];

  const urls: string[] = [];
  const seen = new Set<string>();
  const pushUrl = (candidate: string | null | undefined) => {
    if (!candidate) return;
    const cleaned = unescapeEmbeddedMediaUrl(candidate);
    if (!/^https?:\/\//i.test(cleaned) || seen.has(cleaned)) return;
    seen.add(cleaned);
    urls.push(cleaned);
  };

  // 1. Parse embedded Threads JSON video_versions arrays (progressive MP4 URLs on cdninstagram.com)
  const vvRegex = /"video_versions"\s*:\s*\[(\{[^\]]*\})\]/gi;
  let match: RegExpExecArray | null;
  while ((match = vvRegex.exec(html)) !== null) {
    const rawArr = `[${match[1]}]`;
    try {
      const parsed = JSON.parse(rawArr) as Array<{ type?: number; url?: string }>;
      if (Array.isArray(parsed) && parsed.length > 0) {
        // Prefer type 101 (standard progressive MP4)
        const preferred = parsed.find((v) => v?.type === 101 && typeof v.url === 'string') || parsed[0];
        if (preferred?.url) pushUrl(preferred.url);
      }
    } catch {
      // Fallback regex if JSON chunk has escaped quotes or extra fields
      const urlHit = match[1].match(/"url"\s*:\s*"(https?:\\?\/\\?\/[^"]+)"/i);
      if (urlHit?.[1]) pushUrl(urlHit[1]);
    }
  }

  // 2. Fallback OpenGraph video meta tags
  const ogRegex = /<meta[^>]+(?:property|name)=["']og:video(?::secure_url|:url)?["'][^>]+content=["'](https?:\/\/[^"']+)["']/gi;
  while ((match = ogRegex.exec(html)) !== null) {
    pushUrl(match[1]);
  }
  const ogRevRegex = /<meta[^>]+content=["'](https?:\/\/[^"']+)["'][^>]+(?:property|name)=["']og:video(?::secure_url|:url)?["']/gi;
  while ((match = ogRevRegex.exec(html)) !== null) {
    pushUrl(match[1]);
  }

  return urls;
}

function isProbablyPlatformPageUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl);
    const host = u.hostname.toLowerCase().replace(/^www\./, '');
    const ext = path.extname(u.pathname.toLowerCase());
    if (MANUAL_ALLOWED_EXTS.has(ext)) return false;
    return (
      host.includes('youtube.com') ||
      host === 'youtu.be' ||
      host.includes('instagram.com') ||
      host.includes('tiktok.com') ||
      host.includes('vimeo.com') ||
      host.includes('reddit.com') ||
      host === 'redd.it' ||
      host.includes('threads.net') ||
      host.includes('threads.com') ||
      host === 'x.com' ||
      host.includes('twitter.com') ||
      host.includes('facebook.com') ||
      host.includes('fb.watch') ||
      host.includes('dailymotion.com') ||
      host.includes('twitch.tv') ||
      host.includes('soundcloud.com')
    );
  } catch {
    return false;
  }
}

async function downloadDirectToAttachmentDir(
  rawUrl: string,
  attachDir: string,
  baseName: string,
  mediaType: ManualMediaType
): Promise<
  | { ok: true; filePath: string; filename: string; bytes: number; mimeType: string; method: string }
  | { ok: false; shouldTryYtDlp: boolean; reason: string }
> {
  let currentUrl = rawUrl;
  let res: Response | null = null;
  let originReferer = '';
  try {
    originReferer = `${new URL(rawUrl).origin}/`;
  } catch {
    originReferer = '';
  }

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const check = await validatePublicTargetUrl(currentUrl);
    if (!check.ok) {
      return { ok: false, shouldTryYtDlp: false, reason: check.reason };
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 45_000);
    try {
      const acceptHeader =
        mediaType === 'image'
          ? 'image/*,*/*;q=0.8'
          : mediaType === 'audio'
            ? 'audio/*,video/*,*/*;q=0.5'
            : 'video/*,audio/*,*/*;q=0.5';
      const headers: Record<string, string> = {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        Accept: acceptHeader,
      };
      if (originReferer) headers.Referer = originReferer;
      const response = await fetch(check.url.toString(), {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
        headers,
      });
      if (response.status >= 300 && response.status < 400) {
        const loc = response.headers.get('location');
        await response.body?.cancel().catch(() => {});
        if (!loc) return { ok: false, shouldTryYtDlp: false, reason: `Redirect HTTP ${response.status} missing Location.` };
        currentUrl = new URL(loc, check.url).toString();
        continue;
      }
      res = response;
      break;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return { ok: false, shouldTryYtDlp: mediaType !== 'image', reason: `Download failed: ${msg.slice(0, 180)}` };
    } finally {
      clearTimeout(timer);
    }
  }

  if (!res) return { ok: false, shouldTryYtDlp: false, reason: `Too many redirects (max ${MAX_REDIRECTS}).` };
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    return {
      ok: false,
      shouldTryYtDlp: mediaType !== 'image' && (res.status === 401 || res.status === 403 || res.status === 404),
      reason: `Remote server returned HTTP ${res.status}.`,
    };
  }

  const contentType = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  if (contentType.startsWith('text/html') || contentType.startsWith('application/json') || contentType.startsWith('text/plain')) {
    await res.body?.cancel().catch(() => {});
    return {
      ok: false,
      shouldTryYtDlp: mediaType !== 'image',
      reason: `URL returned ${contentType} instead of a media file.`,
    };
  }

  const contentLength = Number(res.headers.get('content-length') || '0');
  if (Number.isFinite(contentLength) && contentLength > MAX_MEDIA_DOWNLOAD_BYTES) {
    await res.body?.cancel().catch(() => {});
    return {
      ok: false,
      shouldTryYtDlp: false,
      reason: `File exceeds ${Math.round(MAX_MEDIA_DOWNLOAD_BYTES / (1024 * 1024))} MB download limit.`,
    };
  }

  const urlExt = (() => {
    try {
      const e = path.extname(new URL(currentUrl).pathname.toLowerCase());
      return MANUAL_ALLOWED_EXTS.has(e) ? e : null;
    } catch {
      return null;
    }
  })();

  const ext =
    CONTENT_TYPE_TO_EXT[contentType] ||
    MANUAL_IMAGE_EXT_BY_CT[contentType] ||
    urlExt ||
    defaultExtForType(mediaType);

  const filename = `${baseName}${ext}`;
  const finalPath = path.resolve(attachDir, filename);
  if (!finalPath.startsWith(path.resolve(attachDir) + path.sep)) {
    await res.body?.cancel().catch(() => {});
    return { ok: false, shouldTryYtDlp: false, reason: 'Invalid storage path.' };
  }
  const partPath = `${finalPath}.part`;

  fs.mkdirSync(attachDir, { recursive: true });
  const ws = fs.createWriteStream(partPath);
  let total = 0;

  try {
    if (!res.body) throw new Error('Empty response body.');
    const reader = res.body.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > MAX_MEDIA_DOWNLOAD_BYTES) {
        await reader.cancel().catch(() => {});
        throw new Error(`File exceeded ${Math.round(MAX_MEDIA_DOWNLOAD_BYTES / (1024 * 1024))} MB download limit.`);
      }
      ws.write(Buffer.from(value));
    }
    await new Promise<void>((resolve, reject) => {
      ws.on('finish', resolve);
      ws.on('error', reject);
      ws.end();
    });
    if (total === 0) throw new Error('Downloaded file was empty.');
    fs.renameSync(partPath, finalPath);
    const mimeType =
      (contentType && contentType !== 'application/octet-stream' ? contentType : '') ||
      EXT_TO_MIME[ext] ||
      (mediaType === 'image' ? 'image/jpeg' : mediaType === 'audio' ? 'audio/mp4' : 'video/mp4');
    return { ok: true, filePath: finalPath, filename, bytes: total, mimeType, method: 'direct_http' };
  } catch (err) {
    ws.destroy();
    try {
      if (fs.existsSync(partPath)) fs.unlinkSync(partPath);
    } catch {
      // ignore
    }
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, shouldTryYtDlp: false, reason: msg.slice(0, 220) };
  }
}

export async function downloadManualMediaItem(opts: {
  sourceId: number;
  url: string;
  mediaType: ManualMediaType;
  label?: string;
  mediaLabDir: string;
}): Promise<
  | { ok: true; item: SavedMediaItem; reused: boolean }
  | { ok: false; status: number; reason: string }
> {
  const { sourceId, mediaType, mediaLabDir } = opts;
  const cleanUrl = String(opts.url || '').trim();
  const check = await validatePublicTargetUrl(cleanUrl);
  if (!check.ok) {
    return { ok: false, status: 400, reason: check.reason };
  }

  const id = makeManualItemId(mediaType, check.url.toString());
  const manifest = readSavedMediaManifest(mediaLabDir, sourceId);
  const existing = manifest.items.find((it) => it.id === id);
  if (existing) {
    const abs = resolveConfinedAttachmentFile(mediaLabDir, sourceId, existing.filename);
    if (abs && fs.existsSync(abs)) {
      return { ok: true, item: existing, reused: true };
    }
  }

  const attachDir = sourceAttachmentsDir(mediaLabDir, sourceId);
  fs.mkdirSync(attachDir, { recursive: true });
  const baseName = `manual_${id}`;

  let result:
    | { ok: true; filePath: string; filename: string; bytes: number; mimeType: string; method: string }
    | { ok: false; reason: string } = { ok: false, reason: 'Download failed.' };

  if (mediaType !== 'image' && isProbablyHlsUrl(check.url.toString())) {
    const hlsRes = await persistHlsStreamWithFfmpeg(check.url.toString(), attachDir, sourceId);
    if (hlsRes.ok) {
      const targetName = `${baseName}.mp4`;
      const targetPath = path.resolve(attachDir, targetName);
      if (hlsRes.filePath !== targetPath && fs.existsSync(hlsRes.filePath)) {
        fs.renameSync(hlsRes.filePath, targetPath);
      }
      result = {
        ok: true,
        filePath: targetPath,
        filename: targetName,
        bytes: hlsRes.sizeBytes,
        mimeType: mediaType === 'audio' ? 'audio/mp4' : 'video/mp4',
        method: 'ffmpeg_hls',
      };
    } else {
      result = { ok: false, reason: hlsRes.reason };
    }
  } else if (mediaType !== 'image' && isThreadsUrl(check.url.toString())) {
    const resolved = await resolveThreadsDirectVideoUrls(check.url.toString());
    if (resolved.length === 0) {
      return {
        ok: false,
        status: 422,
        reason: 'No video stream found in this Threads post (it may be text or image-only, or require login).',
      };
    }
    const directRes = await downloadDirectToAttachmentDir(resolved[0], attachDir, baseName, mediaType);
    if (directRes.ok) {
      result = { ...directRes, method: 'threads_direct_mp4' };
    } else {
      result = { ok: false, reason: directRes.reason };
    }
  } else if (mediaType !== 'image' && isProbablyPlatformPageUrl(check.url.toString())) {
    const ytRes = await downloadViaYtDlp(check.url.toString(), attachDir, sourceId, {
      filePrefix: baseName,
      formatSelector: mediaType === 'audio' ? YTDLP_ASR_AUDIO_FORMAT_SELECTOR : YTDLP_SAFE_FORMAT_SELECTOR,
      maxFilesize: '95M',
    });
    if (ytRes.ok) {
      const ext = path.extname(ytRes.relPath).toLowerCase();
      result = {
        ok: true,
        filePath: ytRes.filePath,
        filename: ytRes.relPath,
        bytes: ytRes.sizeBytes,
        mimeType: EXT_TO_MIME[ext] || (mediaType === 'audio' ? 'audio/mp4' : 'video/mp4'),
        method: ytRes.method,
      };
    } else {
      result = { ok: false, reason: ytRes.reason };
    }
  } else {
    const directRes = await downloadDirectToAttachmentDir(check.url.toString(), attachDir, baseName, mediaType);
    if (directRes.ok) {
      result = directRes;
    } else if (directRes.shouldTryYtDlp && mediaType !== 'image') {
      const ytRes = await downloadViaYtDlp(check.url.toString(), attachDir, sourceId, {
        filePrefix: baseName,
        formatSelector: mediaType === 'audio' ? YTDLP_ASR_AUDIO_FORMAT_SELECTOR : YTDLP_SAFE_FORMAT_SELECTOR,
        maxFilesize: '95M',
      });
      if (ytRes.ok) {
        const ext = path.extname(ytRes.relPath).toLowerCase();
        result = {
          ok: true,
          filePath: ytRes.filePath,
          filename: ytRes.relPath,
          bytes: ytRes.sizeBytes,
          mimeType: EXT_TO_MIME[ext] || (mediaType === 'audio' ? 'audio/mp4' : 'video/mp4'),
          method: ytRes.method,
        };
      } else {
        result = { ok: false, reason: ytRes.reason || directRes.reason };
      }
    } else {
      result = { ok: false, reason: directRes.reason };
    }
  }

  if (!result.ok) {
    return { ok: false, status: 502, reason: result.reason };
  }

  let width: number | null = null;
  let height: number | null = null;
  let durationSeconds: number | null = null;
  if (mediaType !== 'image') {
    try {
      const probe = await probeMediaFile(result.filePath);
      width = probe.width;
      height = probe.height;
      durationSeconds = probe.duration_seconds;
    } catch {
      // non-fatal metadata probe
    }
  }

  const label = (opts.label || '').trim().slice(0, 120) || (mediaType === 'image' ? 'Saved Image' : mediaType === 'audio' ? 'Saved Audio' : 'Saved Video');
  const item: SavedMediaItem = {
    id,
    source_id: sourceId,
    url: check.url.toString(),
    media_type: mediaType,
    filename: result.filename,
    local_url: `/api/media-lab/${sourceId}/attachment/${encodeURIComponent(result.filename)}`,
    label,
    mime_type: result.mimeType,
    bytes: result.bytes,
    width,
    height,
    duration_seconds: durationSeconds,
    method: result.method,
    downloaded_at: Date.now(),
  };

  manifest.items = [item, ...manifest.items.filter((it) => it.id !== id)];
  manifest.deleted_filenames = manifest.deleted_filenames.filter((f) => f !== result.filename);
  writeSavedMediaManifest(mediaLabDir, sourceId, manifest);

  return { ok: true, item, reused: false };
}

export function deleteSavedMediaItem(
  mediaLabDir: string,
  sourceId: number,
  itemId: string
): { ok: true; deleted_id: string } | { ok: false; status: number; reason: string } {
  const cleanId = String(itemId || '').trim();
  if (!cleanId || !/^[a-zA-Z0-9_-]{4,64}$/.test(cleanId)) {
    return { ok: false, status: 400, reason: 'Invalid saved item id.' };
  }
  const manifest = readSavedMediaManifest(mediaLabDir, sourceId);
  const idx = manifest.items.findIndex((it) => it.id === cleanId);
  if (idx === -1) {
    return { ok: false, status: 404, reason: 'Saved media item not found.' };
  }
  const [removed] = manifest.items.splice(idx, 1);
  const abs = resolveConfinedAttachmentFile(mediaLabDir, sourceId, removed.filename);
  if (abs && fs.existsSync(abs)) {
    try {
      fs.unlinkSync(abs);
    } catch {
      // ignore if already gone
    }
  }
  manifest.deleted_filenames = manifest.deleted_filenames.filter((f) => f !== removed.filename);
  writeSavedMediaManifest(mediaLabDir, sourceId, manifest);
  return { ok: true, deleted_id: cleanId };
}

export function deleteAttachmentFile(
  mediaLabDir: string,
  sourceId: number,
  filename: string
): { ok: true; deleted_filename: string } | { ok: false; status: number; reason: string } {
  const abs = resolveConfinedAttachmentFile(mediaLabDir, sourceId, filename);
  if (!abs) {
    return { ok: false, status: 400, reason: 'Invalid attachment filename.' };
  }
  if (fs.existsSync(abs)) {
    try {
      fs.unlinkSync(abs);
    } catch (err) {
      return {
        ok: false,
        status: 500,
        reason: `Could not delete file: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }
  const manifest = readSavedMediaManifest(mediaLabDir, sourceId);
  manifest.items = manifest.items.filter((it) => it.filename !== filename);
  if (!manifest.deleted_filenames.includes(filename)) {
    manifest.deleted_filenames.push(filename);
  }
  writeSavedMediaManifest(mediaLabDir, sourceId, manifest);
  return { ok: true, deleted_filename: filename };
}

