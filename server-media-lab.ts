import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { resolveConfinedCapturePath } from './server-capture.ts';
import { runWhisperOnWav } from './server-processors.ts';
import { validatePublicTargetUrl } from './server-resource-enrichment.ts';

const execFileAsync = promisify(execFile);

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname);
const MODELS_DIR = path.resolve(process.env.HIKIDASHI_MODELS?.trim() || path.join(ROOT, 'data', 'models'));
const WHISPER_CACHE_DIR = path.join(MODELS_DIR, 'transformers', 'Xenova', 'whisper-tiny');
const ASR_MODEL = process.env.HIKIDASHI_NODE_ASR_MODEL?.trim() || 'Xenova/whisper-tiny';

export const MAX_MEDIA_DOWNLOAD_BYTES = 100 * 1024 * 1024; // 100 MB cap
const MAX_REDIRECTS = 5;
const DOWNLOAD_TIMEOUT_MS = 30_000;
const YTDLP_TIMEOUT_MS = 60_000;
const FFPROBE_TIMEOUT_MS = 20_000;
const FFMPEG_TIMEOUT_MS = 60_000;
const DIAG_CACHE_MS = 60_000;
const USER_AGENT = 'ReelVault-MediaLab/1.0 (+https://github.com/spanthetree/hikidashi)';

export type MediaAnalysisStatus = 'completed' | 'partial' | 'unavailable' | 'failed';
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
  if (Number.isFinite(contentLength) && contentLength > MAX_MEDIA_DOWNLOAD_BYTES) {
    await res.body?.cancel().catch(() => {});
    return { ok: false, status: 'failed', reason: `Remote file exceeds ${Math.round(MAX_MEDIA_DOWNLOAD_BYTES / (1024 * 1024))} MB limit.` };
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
      if (total > MAX_MEDIA_DOWNLOAD_BYTES) {
        await reader.cancel().catch(() => {});
        throw new Error(`Downloaded stream exceeded ${Math.round(MAX_MEDIA_DOWNLOAD_BYTES / (1024 * 1024))} MB limit.`);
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
  sourceId: number
): Promise<{ ok: true; filePath: string; relPath: string; sizeBytes: number; method: string } | { ok: false; status: 'unavailable' | 'failed'; reason: string }> {
  const ytInv = resolveYtDlpInvocation();
  const check = await validatePublicTargetUrl(rawUrl);
  if (!check.ok) {
    return { ok: false, status: 'failed', reason: check.reason };
  }

  fs.mkdirSync(mediaLabDir, { recursive: true });
  const prefix = `source_${sourceId}_ytdlp`;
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
  const args = [
    ...ytInv.prefixArgs,
    '--no-playlist',
    '--no-warnings',
    '--no-progress',
    '--socket-timeout', '20',
    '--retries', '1',
    '--max-filesize', '100M',
    '-f', 'bestaudio[ext=m4a]/bestaudio/best[height<=480]/best',
    '-o', outTemplate,
    '--',
    check.url.toString(),
  ];

  try {
    await execFileAsync(ytInv.command, args, { timeout: YTDLP_TIMEOUT_MS, maxBuffer: 1024 * 1024 });
  } catch (err: any) {
    const stderr = typeof err?.stderr === 'string' ? err.stderr : '';
    const msg = summarizeYtDlpError(stderr, err?.message || 'yt-dlp execution failed.');
    const isUnavailable = /blocked anonymous|requires login|unavailable|private|not a bot|cookies|403|404|429/i.test(msg);
    return { ok: false, status: isUnavailable ? 'unavailable' : 'failed', reason: msg };
  }

  // Locate downloaded file safely inside mediaLabDir
  let foundRel: string | null = null;
  try {
    for (const entry of fs.readdirSync(mediaLabDir)) {
      if (entry.startsWith(`${prefix}.`) && !entry.endsWith('.part') && !entry.endsWith('.ytdl')) {
        foundRel = entry;
        break;
      }
    }
  } catch {
    foundRel = null;
  }

  if (!foundRel) {
    return { ok: false, status: 'unavailable', reason: 'yt-dlp exited cleanly but produced no media file (format may be blocked or exceed size limit).' };
  }
  const finalPath = resolveConfinedMediaLabPath(mediaLabDir, foundRel);
  if (!finalPath || !fs.existsSync(finalPath)) {
    return { ok: false, status: 'failed', reason: 'Downloaded yt-dlp file path could not be verified.' };
  }
  const stat = fs.statSync(finalPath);
  if (stat.size === 0) {
    return { ok: false, status: 'failed', reason: 'Downloaded media file is empty.' };
  }
  return { ok: true, filePath: finalPath, relPath: foundRel, sizeBytes: stat.size, method: 'yt_dlp' };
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
    previous: PreviousMediaAnalysis | null;
    force?: boolean;
  }
): Promise<MediaAnalysisPayload> {
  const startedAt = Date.now();
  const checkedAt = Math.floor(startedAt / 1000);
  const stageLog: MediaStageLogEntry[] = [];
  const prev = opts.previous;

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

  // Validate eligibility
  if (source.source_type !== 'video' && source.source_type !== 'audio') {
    stageLog.push({
      stage: 'acquire',
      status: 'skipped',
      duration_ms: 0,
      detail: `Source type "${source.source_type}" is not video/audio.`,
    });
    return buildPreservedFailure('unavailable', 'unavailable', null, `Source type "${source.source_type}" is not eligible for media processing.`);
  }

  // Stage 1: Acquire media
  const acqT0 = Date.now();
  let acquiredPath: string | null = null;
  let storedMediaRef: string | null = null;
  let mediaSizeBytes: number | null = null;
  let acqStatus: MediaAcquisitionStatus = 'unavailable';
  let acqMethod: string | null = null;
  let acqError: string | null = null;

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
    if (isDirectMediaUrl(targetUrl)) {
      const dl = await safeDownloadDirectMedia(targetUrl, opts.mediaLabDir, source.id);
      if (dl.ok) {
        acquiredPath = dl.filePath;
        storedMediaRef = dl.relPath;
        mediaSizeBytes = dl.sizeBytes;
        acqStatus = 'acquired';
        acqMethod = dl.method;
      } else {
        acqStatus = dl.status;
        acqMethod = 'direct_http';
        acqError = dl.reason;
      }
    } else if (YTDLP_PLATFORMS.has(source.platform)) {
      const dl = await downloadViaYtDlp(targetUrl, opts.mediaLabDir, source.id);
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
      }
    } else {
      acqStatus = 'unavailable';
      acqError = `No automated media downloader for platform "${source.platform}". Upload the local video/audio file via Stage 1A Capture.`;
    }
  }

  if (!acquiredPath) {
    const reason = acqError || 'No local or publicly accessible media stream was available.';
    stageLog.push({
      stage: 'acquire',
      status: acqStatus === 'failed' ? 'failed' : 'unavailable',
      duration_ms: Date.now() - acqT0,
      detail: reason,
    });
    return buildPreservedFailure(acqStatus === 'failed' ? 'failed' : 'unavailable', acqStatus, acqMethod, reason);
  }

  stageLog.push({
    stage: 'acquire',
    status: 'ok',
    duration_ms: Date.now() - acqT0,
    detail: `Acquired via ${acqMethod} (${Math.round((mediaSizeBytes || 0) / 1024)} KB).`,
  });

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
        asrStatus = 'failed';
        asrModel = ASR_MODEL;
        stageLog.push({
          stage: 'transcribe',
          status: 'failed',
          duration_ms: Date.now() - asrT0,
          detail: partialError,
        });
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
