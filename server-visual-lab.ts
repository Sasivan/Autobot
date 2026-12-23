import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { resolveConfinedCapturePath } from './server-capture.ts';
import { probeMediaFile, resolveYtDlpBinary, type MediaProbeInfo } from './server-media-lab.ts';
import { runOcrOnFile } from './server-processors.ts';
import { validatePublicTargetUrl } from './server-resource-enrichment.ts';

const execFileAsync = promisify(execFile);

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname);
const MODELS_DIR = path.resolve(process.env.HIKIDASHI_MODELS?.trim() || path.join(ROOT, 'data', 'models'));
const TESS_CACHE_DIR = path.join(MODELS_DIR, 'tesseract');

export const MAX_VIDEO_DOWNLOAD_BYTES = 100 * 1024 * 1024; // 100 MB
export const MAX_IMAGE_DOWNLOAD_BYTES = 20 * 1024 * 1024; // 20 MB
const MAX_REDIRECTS = 5;
const DOWNLOAD_TIMEOUT_MS = 30_000;
const YTDLP_TIMEOUT_MS = 60_000;
const FFMPEG_TIMEOUT_MS = 45_000;
const MAX_SCENE_CANDIDATES = 14;
const MAX_UNIFORM_CANDIDATES = 8;
const MAX_KEPT_FRAMES = 10;
const SCENE_THRESHOLD = 0.22;
const DEDUP_MAE_THRESHOLD = 0.035;
const MIN_TIMESTAMP_GAP_MS = 400;
const DIAG_CACHE_MS = 60_000;
const USER_AGENT = 'ReelVault-VisualLab/1.0 (+https://github.com/spanthetree/hikidashi)';

export type VisualAnalysisStatus = 'completed' | 'partial' | 'unavailable' | 'failed';
export type VisualAcquisitionStatus = 'acquired' | 'reused_local' | 'unavailable' | 'failed';
export type FrameSampleReason = 'scene_change' | 'uniform' | 'image_source';
export type FrameKind = 'blank_or_solid' | 'text_heavy' | 'text_overlay' | 'visual_scene';

export interface VisualStageLogEntry {
  stage: 'acquire' | 'sample_frames' | 'analyze_frames' | 'ocr';
  status: 'ok' | 'skipped' | 'unavailable' | 'failed';
  duration_ms: number;
  detail: string;
}

export interface VisualFrameRecord {
  index: number;
  frame_filename: string;
  at_ms: number;
  sample_reason: FrameSampleReason;
  width: number | null;
  height: number | null;
  brightness: number;
  brightness_label: 'dark' | 'balanced' | 'bright';
  contrast: number;
  sharpness: number;
  sharpness_label: 'soft' | 'moderate' | 'sharp';
  is_blank: boolean;
  diff_from_prev: number | null;
  dominant_colors: string[];
  frame_kind: FrameKind;
  ocr_text: string;
  ocr_confidence: number | null;
  word_count: number;
  detected_urls: string[];
}

export interface VisualAnalysisSummaryMeta {
  avg_brightness: number | null;
  avg_sharpness: number | null;
  frames_with_text: number;
  total_words: number;
  blank_frames: number;
  dominant_palette: string[];
  text_density: 'none' | 'sparse' | 'moderate' | 'dense';
}

export interface SourceForVisualLab {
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

export interface PreviousVisualAnalysis {
  status: VisualAnalysisStatus;
  acquisition_status: VisualAcquisitionStatus;
  acquisition_method: string | null;
  media_rel_path: string | null;
  sampling_strategy: string | null;
  duration_seconds: number | null;
  width: number | null;
  height: number | null;
  candidate_frames_count: number;
  kept_frames_count: number;
  dedup_dropped_count: number;
  scene_changes_detected: number;
  combined_ocr_text: string | null;
  detected_urls: string[];
  frames: VisualFrameRecord[];
  analysis_summary: VisualAnalysisSummaryMeta | null;
  ocr_engine: string | null;
  processed_at: number | null;
  last_error: string | null;
}

export interface VisualAnalysisPayload {
  status: VisualAnalysisStatus;
  acquisition_status: VisualAcquisitionStatus;
  acquisition_method: string | null;
  media_rel_path: string | null;
  sampling_strategy: string;
  duration_seconds: number | null;
  width: number | null;
  height: number | null;
  candidate_frames_count: number;
  kept_frames_count: number;
  dedup_dropped_count: number;
  scene_changes_detected: number;
  combined_ocr_text: string;
  detected_urls_json: string[];
  frames_json: VisualFrameRecord[];
  analysis_summary_json: VisualAnalysisSummaryMeta;
  ocr_engine: string | null;
  processing_ms: number;
  stage_log_json: VisualStageLogEntry[];
  last_error: string | null;
  preserved_previous: boolean;
  processed_at: number | null;
  last_checked_at: number;
}

export interface VisualLabDiagnostics {
  ffmpeg: { available: boolean; version: string | null };
  ffprobe: { available: boolean; version: string | null };
  yt_dlp: { available: boolean; path: string | null; version: string | null };
  tesseract: { available: boolean; version: string | null; lang_cached: boolean; cache_dir: string };
  visual_lab_dir_writable: boolean;
  checked_at: number;
}

const DIRECT_VIDEO_EXTS = new Set(['.mp4', '.m4v', '.webm', '.mov', '.mkv', '.avi']);
const DIRECT_IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif', '.bmp']);
const YTDLP_PLATFORMS = new Set([
  'youtube', 'instagram', 'facebook', 'reddit', 'x', 'threads', 'tiktok',
  'tumblr', 'imgur', 'vimeo', 'dailymotion', 'twitch', 'bilibili',
  'rumble', 'peertube', 'bluesky',
]);

const CONTENT_TYPE_TO_EXT: Record<string, string> = {
  'video/mp4': '.mp4',
  'video/webm': '.webm',
  'video/quicktime': '.mov',
  'video/x-matroska': '.mkv',
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'image/bmp': '.bmp',
};

const BARE_URL_RE = /\b(?:https?:\/\/[^\s<>'"()\[\]]+|(?:github\.com|gitlab\.com|youtube\.com|youtu\.be|docs\.[a-z0-9.-]+|www\.[a-z0-9.-]+\.[a-z]{2,})\/[^\s<>'"()\[\]]+)/gi;

export function resolveConfinedVisualLabPath(baseDir: string, filename: string): string | null {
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

function readTesseractPkgVersion(): string | null {
  try {
    const p = path.join(ROOT, 'node_modules', 'tesseract.js', 'package.json');
    const parsed = JSON.parse(fs.readFileSync(p, 'utf-8')) as { version?: string };
    return parsed.version || null;
  } catch {
    return null;
  }
}

async function probeBinary(bin: string, args: string[]): Promise<{ available: boolean; path: string | null; version: string | null }> {
  try {
    const { stdout, stderr } = await execFileAsync(bin, args, { timeout: 6000, maxBuffer: 64 * 1024 });
    const first = `${stdout || ''}\n${stderr || ''}`.split(/\r?\n/).find((l) => l.trim()) || '';
    return { available: true, path: bin, version: first.trim().slice(0, 120) || 'available' };
  } catch {
    return { available: false, path: null, version: null };
  }
}

let diagCache: { data: VisualLabDiagnostics; expiresAt: number } | null = null;

export async function getVisualLabDiagnostics(visualLabDir: string, force = false): Promise<VisualLabDiagnostics> {
  if (!force && diagCache && Date.now() < diagCache.expiresAt) return diagCache.data;
  const localYtDlp = resolveYtDlpBinary();
  const [ffmpeg, ffprobe, ytDlp] = await Promise.all([
    probeBinary('ffmpeg', ['-version']),
    probeBinary('ffprobe', ['-version']),
    localYtDlp ? probeBinary(localYtDlp, ['--version']) : probeBinary('yt-dlp', ['--version']),
  ]);
  const tessVersion = readTesseractPkgVersion();
  const langCached = fs.existsSync(path.join(TESS_CACHE_DIR, 'eng.traineddata'));
  let writable = false;
  try {
    fs.mkdirSync(visualLabDir, { recursive: true });
    fs.accessSync(visualLabDir, fs.constants.R_OK | fs.constants.W_OK);
    writable = true;
  } catch {
    writable = false;
  }
  const data: VisualLabDiagnostics = {
    ffmpeg: { available: ffmpeg.available, version: ffmpeg.version },
    ffprobe: { available: ffprobe.available, version: ffprobe.version },
    yt_dlp: ytDlp,
    tesseract: {
      available: Boolean(tessVersion),
      version: tessVersion,
      lang_cached: langCached,
      cache_dir: 'data/models/tesseract',
    },
    visual_lab_dir_writable: writable,
    checked_at: Math.floor(Date.now() / 1000),
  };
  diagCache = { data, expiresAt: Date.now() + DIAG_CACHE_MS };
  return data;
}

function getUrlExt(urlStr: string): string {
  try {
    return path.extname(new URL(urlStr).pathname.toLowerCase());
  } catch {
    return '';
  }
}

async function safeDownloadDirectVisual(
  rawUrl: string,
  visualLabDir: string,
  sourceId: number,
  kind: 'video' | 'image'
): Promise<{ ok: true; filePath: string; relPath: string; method: string } | { ok: false; status: 'unavailable' | 'failed'; reason: string }> {
  const maxBytes = kind === 'video' ? MAX_VIDEO_DOWNLOAD_BYTES : MAX_IMAGE_DOWNLOAD_BYTES;
  let currentUrl = rawUrl;
  let res: Response | null = null;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const check = await validatePublicTargetUrl(currentUrl);
    if (!check.ok) return { ok: false, status: 'failed', reason: check.reason };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), DOWNLOAD_TIMEOUT_MS);
    try {
      const response = await fetch(check.url.toString(), {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
        headers: { 'User-Agent': USER_AGENT, Accept: kind === 'video' ? 'video/*,*/*;q=0.5' : 'image/*,*/*;q=0.5' },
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
      return { ok: false, status: 'failed', reason: `Download failed: ${(err instanceof Error ? err.message : String(err)).slice(0, 180)}` };
    } finally {
      clearTimeout(timer);
    }
  }

  if (!res) return { ok: false, status: 'failed', reason: `Too many redirects (max ${MAX_REDIRECTS}).` };
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    return {
      ok: false,
      status: res.status === 401 || res.status === 403 || res.status === 404 ? 'unavailable' : 'failed',
      reason: `Remote server returned HTTP ${res.status}.`,
    };
  }
  const ct = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  if (ct.startsWith('text/html') || ct.startsWith('application/json')) {
    await res.body?.cancel().catch(() => {});
    return { ok: false, status: 'unavailable', reason: `URL returned ${ct} instead of a ${kind} stream.` };
  }
  const cl = Number(res.headers.get('content-length') || '0');
  if (Number.isFinite(cl) && cl > maxBytes) {
    await res.body?.cancel().catch(() => {});
    return { ok: false, status: 'failed', reason: `Remote file exceeds ${Math.round(maxBytes / (1024 * 1024))} MB limit.` };
  }

  const ext = CONTENT_TYPE_TO_EXT[ct] || (kind === 'video' ? '.mp4' : '.jpg');
  const relPath = `source_${sourceId}_${kind}${ext}`;
  const finalPath = resolveConfinedVisualLabPath(visualLabDir, relPath);
  if (!finalPath) return { ok: false, status: 'failed', reason: 'Invalid confined storage path.' };
  const partPath = `${finalPath}.part`;

  fs.mkdirSync(visualLabDir, { recursive: true });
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
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new Error(`Downloaded ${kind} exceeded ${Math.round(maxBytes / (1024 * 1024))} MB limit.`);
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
    return { ok: true, filePath: finalPath, relPath, method: 'direct_http' };
  } catch (err) {
    ws.destroy();
    try { if (fs.existsSync(partPath)) fs.unlinkSync(partPath); } catch {}
    return { ok: false, status: 'failed', reason: (err instanceof Error ? err.message : String(err)).slice(0, 200) };
  }
}

function summarizeYtDlpError(stderr: string, fallback: string): string {
  const clean = stderr
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('[download]'))
    .join(' | ');
  const msg = clean || fallback;
  if (/sign in to confirm|not a bot|cookies/i.test(msg)) {
    return `Platform blocked anonymous video access (login/bot verification required): ${msg.slice(0, 220)}`;
  }
  if (/private|login required|unavailable|removed|deleted/i.test(msg)) {
    return `Video unavailable or requires login: ${msg.slice(0, 220)}`;
  }
  if (/max-filesize|file is larger/i.test(msg)) {
    return `Video exceeds ${Math.round(MAX_VIDEO_DOWNLOAD_BYTES / (1024 * 1024))} MB size limit.`;
  }
  return msg.slice(0, 260);
}

async function downloadVideoViaYtDlp(
  rawUrl: string,
  visualLabDir: string,
  sourceId: number
): Promise<{ ok: true; filePath: string; relPath: string; method: string } | { ok: false; status: 'unavailable' | 'failed'; reason: string }> {
  const bin = resolveYtDlpBinary() || 'yt-dlp';
  const check = await validatePublicTargetUrl(rawUrl);
  if (!check.ok) return { ok: false, status: 'failed', reason: check.reason };

  fs.mkdirSync(visualLabDir, { recursive: true });
  const prefix = `source_${sourceId}_video`;
  // Reuse already-downloaded video inside visual_lab if non-empty
  for (const entry of fs.readdirSync(visualLabDir)) {
    if (entry.startsWith(`${prefix}.`) && !entry.endsWith('.part') && !entry.endsWith('.ytdl')) {
      const existing = resolveConfinedVisualLabPath(visualLabDir, entry);
      if (existing && fs.existsSync(existing) && fs.statSync(existing).size > 1024) {
        return { ok: true, filePath: existing, relPath: entry, method: 'yt_dlp_cached' };
      }
    }
  }

  const outTemplate = path.join(visualLabDir, `${prefix}.%(ext)s`);
  const args = [
    '--no-playlist',
    '--no-warnings',
    '--no-progress',
    '--socket-timeout', '20',
    '--retries', '1',
    '--max-filesize', '100M',
    // Video-only mp4 <=720p is smallest & fastest for frame sampling + OCR
    '-f', 'best[height<=720][ext=mp4]/bestvideo[height<=720][ext=mp4]/bestvideo[height<=480]/best[height<=720]/best',
    '-o', outTemplate,
    '--',
    check.url.toString(),
  ];

  try {
    await execFileAsync(bin, args, { timeout: YTDLP_TIMEOUT_MS, maxBuffer: 1024 * 1024 });
  } catch (err: any) {
    const stderr = typeof err?.stderr === 'string' ? err.stderr : '';
    const msg = summarizeYtDlpError(stderr, err?.message || 'yt-dlp video fetch failed.');
    const isUnavail = /blocked anonymous|requires login|unavailable|private|not a bot|cookies|403|404|429/i.test(msg);
    return { ok: false, status: isUnavail ? 'unavailable' : 'failed', reason: msg };
  }

  let foundRel: string | null = null;
  for (const entry of fs.readdirSync(visualLabDir)) {
    if (entry.startsWith(`${prefix}.`) && !entry.endsWith('.part') && !entry.endsWith('.ytdl')) {
      foundRel = entry;
      break;
    }
  }
  if (!foundRel) {
    return { ok: false, status: 'unavailable', reason: 'yt-dlp produced no video file (format may be blocked or exceed size limit).' };
  }
  const finalPath = resolveConfinedVisualLabPath(visualLabDir, foundRel);
  if (!finalPath || !fs.existsSync(finalPath) || fs.statSync(finalPath).size === 0) {
    return { ok: false, status: 'failed', reason: 'Downloaded video file is missing or empty.' };
  }
  return { ok: true, filePath: finalPath, relPath: foundRel, method: 'yt_dlp_video' };
}

async function readRawPipe(framePath: string, filter: string, expectedBytes: number): Promise<Buffer | null> {
  try {
    const { stdout } = await execFileAsync(
      'ffmpeg',
      ['-v', 'error', '-i', path.resolve(framePath), '-vf', filter, '-f', 'rawvideo', 'pipe:1'],
      { encoding: 'buffer', timeout: 10_000, maxBuffer: expectedBytes + 4096 } as any
    );
    const buf = Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout as unknown as string, 'binary');
    return buf.length >= expectedBytes ? buf.subarray(0, expectedBytes) : null;
  } catch {
    return null;
  }
}

function rgbToHex(r: number, g: number, b: number): string {
  const c = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
  return `#${c(r)}${c(g)}${c(b)}`;
}

async function analyzeFrameImage(framePath: string): Promise<{
  gray: Buffer | null;
  brightness: number;
  brightness_label: 'dark' | 'balanced' | 'bright';
  contrast: number;
  sharpness: number;
  sharpness_label: 'soft' | 'moderate' | 'sharp';
  is_blank: boolean;
  dominant_colors: string[];
}> {
  const [gray, rgb] = await Promise.all([
    readRawPipe(framePath, 'scale=16:16,format=gray', 256),
    readRawPipe(framePath, 'scale=8:8,format=rgb24', 192),
  ]);

  let brightness = 128;
  let contrast = 0;
  let sharpness = 0;

  if (gray && gray.length === 256) {
    let sum = 0;
    for (let i = 0; i < 256; i++) sum += gray[i];
    brightness = sum / 256;

    let varSum = 0;
    for (let i = 0; i < 256; i++) {
      const d = gray[i] - brightness;
      varSum += d * d;
    }
    contrast = Math.sqrt(varSum / 256);

    let gradSum = 0;
    let gradCount = 0;
    for (let y = 0; y < 16; y++) {
      for (let x = 0; x < 16; x++) {
        const cur = gray[y * 16 + x];
        if (x + 1 < 16) {
          gradSum += Math.abs(cur - gray[y * 16 + (x + 1)]);
          gradCount++;
        }
        if (y + 1 < 16) {
          gradSum += Math.abs(cur - gray[(y + 1) * 16 + x]);
          gradCount++;
        }
      }
    }
    sharpness = gradCount > 0 ? gradSum / gradCount : 0;
  }

  const dominant_colors: string[] = [];
  if (rgb && rgb.length === 192) {
    const buckets = new Map<string, { count: number; r: number; g: number; b: number }>();
    for (let i = 0; i < 192; i += 3) {
      const r = rgb[i];
      const g = rgb[i + 1];
      const b = rgb[i + 2];
      const qr = Math.floor(r / 48);
      const qg = Math.floor(g / 48);
      const qb = Math.floor(b / 48);
      const key = `${qr}:${qg}:${qb}`;
      const existing = buckets.get(key);
      if (existing) {
        existing.count += 1;
        existing.r += r;
        existing.g += g;
        existing.b += b;
      } else {
        buckets.set(key, { count: 1, r, g, b });
      }
    }
    const top = Array.from(buckets.values())
      .sort((a, b) => b.count - a.count)
      .slice(0, 3);
    for (const b of top) {
      dominant_colors.push(rgbToHex(b.r / b.count, b.g / b.count, b.b / b.count));
    }
  }

  const bRound = Math.round(brightness * 10) / 10;
  const cRound = Math.round(contrast * 10) / 10;
  const sRound = Math.round(sharpness * 10) / 10;
  return {
    gray,
    brightness: bRound,
    brightness_label: bRound < 75 ? 'dark' : bRound > 185 ? 'bright' : 'balanced',
    contrast: cRound,
    sharpness: sRound,
    sharpness_label: sRound >= 18 ? 'sharp' : sRound >= 8 ? 'moderate' : 'soft',
    is_blank: cRound < 6,
    dominant_colors,
  };
}

function computeGrayMae(a: Buffer | null, b: Buffer | null): number {
  if (!a || !b || a.length !== 256 || b.length !== 256) return 1;
  let sum = 0;
  for (let i = 0; i < 256; i++) sum += Math.abs(a[i] - b[i]);
  return sum / (256 * 255);
}

function extractAdditionalUrls(text: string): string[] {
  const matches = text.match(BARE_URL_RE) || [];
  const cleaned: string[] = [];
  const seen = new Set<string>();
  for (const raw of matches) {
    const trimmed = raw.replace(/[.,;:!?)]+$/, '');
    const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    try {
      const parsed = new URL(withScheme);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        const key = parsed.toString().toLowerCase();
        if (!seen.has(key)) {
          seen.add(key);
          cleaned.push(parsed.toString());
        }
      }
    } catch {
      // skip invalid match
    }
  }
  return cleaned;
}

function cleanupPrefixFiles(dir: string, prefix: string, excludeExact?: Set<string>): void {
  try {
    for (const entry of fs.readdirSync(dir)) {
      if (entry.startsWith(prefix) && (!excludeExact || !excludeExact.has(entry))) {
        fs.unlinkSync(path.join(dir, entry));
      }
    }
  } catch {
    // ignore cleanup failures
  }
}

interface CandidateFrame {
  tempPath: string;
  at_ms: number;
  sample_reason: FrameSampleReason;
}

async function extractVideoCandidates(
  videoPath: string,
  durationS: number,
  visualLabDir: string,
  sourceId: number
): Promise<{ candidates: CandidateFrame[]; sceneChanges: number }> {
  const tmpPrefix = `tmp_s${sourceId}_`;
  cleanupPrefixFiles(visualLabDir, tmpPrefix);

  const candidates: CandidateFrame[] = [];
  let sceneChanges = 0;

  // Pass 1: Scene-change detection using FFmpeg select=gt(scene,0.22) + showinfo
  const scenePattern = path.join(visualLabDir, `${tmpPrefix}sc_%03d.jpg`);
  try {
    const { stderr } = await execFileAsync(
      'ffmpeg',
      [
        '-y',
        '-hide_banner',
        '-i', path.resolve(videoPath),
        '-vf', `select='gt(scene,${SCENE_THRESHOLD})',scale='min(960,iw)':-2,showinfo`,
        '-vsync', 'vfr',
        '-frames:v', String(MAX_SCENE_CANDIDATES),
        '-q:v', '3',
        scenePattern,
      ],
      { timeout: FFMPEG_TIMEOUT_MS, maxBuffer: 2 * 1024 * 1024 }
    );
    const times: number[] = [];
    const re = /pts_time:([0-9.]+)/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(stderr || '')) !== null) {
      const t = Number(m[1]);
      if (Number.isFinite(t) && t >= 0) times.push(t);
    }
    const scFiles = fs
      .readdirSync(visualLabDir)
      .filter((f) => f.startsWith(`${tmpPrefix}sc_`) && f.endsWith('.jpg'))
      .sort();
    sceneChanges = scFiles.length;
    for (let i = 0; i < scFiles.length; i++) {
      const full = path.join(visualLabDir, scFiles[i]);
      const atMs = Math.round((times[i] ?? 0) * 1000);
      candidates.push({ tempPath: full, at_ms: atMs, sample_reason: 'scene_change' });
    }
  } catch {
    // Scene-change extraction is best-effort; uniform pass below guarantees coverage.
  }

  // Pass 2: Uniform interval sampling across video duration
  const uniformTimes: number[] = [];
  if (durationS > 0) {
    const count = durationS <= 2.5 ? 2 : durationS <= 8 ? 4 : durationS <= 25 ? 6 : MAX_UNIFORM_CANDIDATES;
    for (let i = 0; i < count; i++) {
      const frac = 0.06 + (0.86 * i) / (count - 1);
      uniformTimes.push(Math.round(durationS * frac * 100) / 100);
    }
  } else {
    uniformTimes.push(0);
  }

  for (let i = 0; i < uniformTimes.length; i++) {
    const t = uniformTimes[i];
    const atMs = Math.round(t * 1000);
    const tooClose = candidates.some((c) => Math.abs(c.at_ms - atMs) < MIN_TIMESTAMP_GAP_MS);
    if (tooClose) continue;
    const outPath = path.join(visualLabDir, `${tmpPrefix}uni_${String(i).padStart(2, '0')}.jpg`);
    try {
      await execFileAsync(
        'ffmpeg',
        [
          '-y',
          '-hide_banner',
          '-loglevel', 'error',
          '-ss', String(t),
          '-i', path.resolve(videoPath),
          '-frames:v', '1',
          '-vf', "scale='min(960,iw)':-2",
          '-q:v', '3',
          outPath,
        ],
        { timeout: 15_000, maxBuffer: 256 * 1024 }
      );
      if (fs.existsSync(outPath) && fs.statSync(outPath).size > 256) {
        candidates.push({ tempPath: outPath, at_ms: atMs, sample_reason: 'uniform' });
      }
    } catch {
      // skip single seek failure
    }
  }

  candidates.sort((a, b) => a.at_ms - b.at_ms);
  return { candidates, sceneChanges };
}

export async function processVisualIntelligence(
  source: SourceForVisualLab,
  opts: {
    capturesDir: string;
    mediaDir: string;
    visualLabDir: string;
    previous: PreviousVisualAnalysis | null;
    force?: boolean;
  }
): Promise<VisualAnalysisPayload> {
  const startedAt = Date.now();
  const checkedAt = Math.floor(startedAt / 1000);
  const stageLog: VisualStageLogEntry[] = [];
  const prev = opts.previous;
  const emptySummary: VisualAnalysisSummaryMeta = {
    avg_brightness: null,
    avg_sharpness: null,
    frames_with_text: 0,
    total_words: 0,
    blank_frames: 0,
    dominant_palette: [],
    text_density: 'none',
  };

  const buildPreservedFailure = (
    status: VisualAnalysisStatus,
    acqStatus: VisualAcquisitionStatus,
    acqMethod: string | null,
    errorMsg: string
  ): VisualAnalysisPayload => {
    const hasPrevSuccess = Boolean(prev && (prev.status === 'completed' || prev.status === 'partial') && prev.kept_frames_count > 0);
    return {
      status: hasPrevSuccess ? prev!.status : status,
      acquisition_status: acqStatus,
      acquisition_method: hasPrevSuccess ? prev!.acquisition_method : acqMethod,
      media_rel_path: hasPrevSuccess ? prev!.media_rel_path : null,
      sampling_strategy: hasPrevSuccess ? (prev!.sampling_strategy || 'scene_plus_uniform_dedup') : 'none',
      duration_seconds: hasPrevSuccess ? prev!.duration_seconds : null,
      width: hasPrevSuccess ? prev!.width : null,
      height: hasPrevSuccess ? prev!.height : null,
      candidate_frames_count: hasPrevSuccess ? prev!.candidate_frames_count : 0,
      kept_frames_count: hasPrevSuccess ? prev!.kept_frames_count : 0,
      dedup_dropped_count: hasPrevSuccess ? prev!.dedup_dropped_count : 0,
      scene_changes_detected: hasPrevSuccess ? prev!.scene_changes_detected : 0,
      combined_ocr_text: hasPrevSuccess ? (prev!.combined_ocr_text || '') : '',
      detected_urls_json: hasPrevSuccess ? prev!.detected_urls : [],
      frames_json: hasPrevSuccess ? prev!.frames : [],
      analysis_summary_json: hasPrevSuccess && prev!.analysis_summary ? prev!.analysis_summary : emptySummary,
      ocr_engine: hasPrevSuccess ? prev!.ocr_engine : null,
      processing_ms: Date.now() - startedAt,
      stage_log_json: stageLog,
      last_error: errorMsg,
      preserved_previous: hasPrevSuccess,
      processed_at: hasPrevSuccess ? prev!.processed_at : null,
      last_checked_at: checkedAt,
    };
  };

  if (source.source_type !== 'video' && source.source_type !== 'image') {
    stageLog.push({
      stage: 'acquire',
      status: 'skipped',
      duration_ms: 0,
      detail: `Source type "${source.source_type}" is not video/image.`,
    });
    return buildPreservedFailure('unavailable', 'unavailable', null, `Source type "${source.source_type}" is not eligible for visual analysis.`);
  }

  const isImage = source.source_type === 'image';
  fs.mkdirSync(opts.visualLabDir, { recursive: true });

  // Stage 1: Acquire video or image source
  const acqT0 = Date.now();
  let acquiredPath: string | null = null;
  let storedMediaRef: string | null = null;
  let acqStatus: VisualAcquisitionStatus = 'unavailable';
  let acqMethod: string | null = null;
  let acqError: string | null = null;

  if (source.capture_input_kind === 'file' && source.capture_stored_filename) {
    const capPath = resolveConfinedCapturePath(opts.capturesDir, source.capture_stored_filename);
    if (capPath && fs.existsSync(capPath)) {
      acquiredPath = capPath;
      storedMediaRef = `capture:${source.capture_stored_filename}`;
      acqStatus = 'reused_local';
      acqMethod = 'local_capture_file';
    } else {
      acqError = 'Uploaded capture file is missing from data/captures/.';
    }
  } else if (!isImage && source.linked_shortcode && source.item_media_path) {
    const existing = resolveConfinedSubPath(opts.mediaDir, source.item_media_path);
    if (existing && fs.existsSync(existing)) {
      acquiredPath = existing;
      storedMediaRef = `media:${source.item_media_path}`;
      acqStatus = 'reused_local';
      acqMethod = 'existing_reel_media';
    }
  }

  const targetUrl = source.normalized_url || source.original_input;
  if (!acquiredPath && !acqError && source.capture_input_kind === 'url' && targetUrl) {
    const ext = getUrlExt(targetUrl);
    if (isImage) {
      if (DIRECT_IMAGE_EXTS.has(ext) || source.platform === 'web') {
        const dl = await safeDownloadDirectVisual(targetUrl, opts.visualLabDir, source.id, 'image');
        if (dl.ok) {
          acquiredPath = dl.filePath;
          storedMediaRef = dl.relPath;
          acqStatus = 'acquired';
          acqMethod = dl.method;
        } else {
          acqStatus = dl.status;
          acqMethod = 'direct_http';
          acqError = dl.reason;
        }
      } else {
        acqError = 'Unsupported image URL source; upload local image via Stage 1A Capture.';
      }
    } else {
      if (DIRECT_VIDEO_EXTS.has(ext)) {
        const dl = await safeDownloadDirectVisual(targetUrl, opts.visualLabDir, source.id, 'video');
        if (dl.ok) {
          acquiredPath = dl.filePath;
          storedMediaRef = dl.relPath;
          acqStatus = 'acquired';
          acqMethod = dl.method;
        } else {
          acqStatus = dl.status;
          acqMethod = 'direct_http';
          acqError = dl.reason;
        }
      } else if (YTDLP_PLATFORMS.has(source.platform)) {
        const dl = await downloadVideoViaYtDlp(targetUrl, opts.visualLabDir, source.id);
        if (dl.ok) {
          acquiredPath = dl.filePath;
          storedMediaRef = dl.relPath;
          acqStatus = 'acquired';
          acqMethod = dl.method;
        } else {
          acqStatus = dl.status;
          acqMethod = 'yt_dlp_video';
          acqError = dl.reason;
        }
      } else {
        acqError = `No automated video downloader for platform "${source.platform}". Upload local video via Stage 1A Capture.`;
      }
    }
  }

  if (!acquiredPath) {
    const reason = acqError || 'No accessible video or image media available.';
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
    detail: `Acquired via ${acqMethod} (${Math.round(fs.statSync(acquiredPath).size / 1024)} KB).`,
  });

  // Stage 2: Frame Sampling
  const sampleT0 = Date.now();
  const framePrefix = `source_${source.id}_frame_`;
  const tmpPrefix = `tmp_s${sourceIdSafe(source.id)}_`;
  let durationS: number | null = null;
  let width: number | null = null;
  let height: number | null = null;
  let candidates: CandidateFrame[] = [];
  let sceneChanges = 0;
  let samplingStrategy = isImage ? 'single_image' : 'scene_plus_uniform_dedup';

  if (isImage) {
    const outPath = path.join(opts.visualLabDir, `${tmpPrefix}img_00.jpg`);
    try {
      await execFileAsync(
        'ffmpeg',
        ['-y', '-hide_banner', '-loglevel', 'error', '-i', path.resolve(acquiredPath), '-frames:v', '1', '-vf', "scale='min(1280,iw)':-2", '-q:v', '2', outPath],
        { timeout: 15_000, maxBuffer: 256 * 1024 }
      );
      if (!fs.existsSync(outPath) || fs.statSync(outPath).size === 0) {
        throw new Error('Failed to normalize image for visual analysis.');
      }
      const p = await probeMediaFile(outPath);
      width = p.width;
      height = p.height;
      candidates = [{ tempPath: outPath, at_ms: 0, sample_reason: 'image_source' }];
      stageLog.push({
        stage: 'sample_frames',
        status: 'ok',
        duration_ms: Date.now() - sampleT0,
        detail: `Normalized image (${width || '?'}x${height || '?'}).`,
      });
    } catch (err) {
      cleanupPrefixFiles(opts.visualLabDir, tmpPrefix);
      const msg = `Image normalization failed: ${(err instanceof Error ? err.message : String(err)).slice(0, 200)}`;
      stageLog.push({ stage: 'sample_frames', status: 'failed', duration_ms: Date.now() - sampleT0, detail: msg });
      return buildPreservedFailure('failed', acqStatus, acqMethod, msg);
    }
  } else {
    let probe: MediaProbeInfo;
    try {
      probe = await probeMediaFile(acquiredPath);
      if (!probe.has_video) {
        const msg = 'Acquired stream has no video track (audio-only).';
        stageLog.push({ stage: 'sample_frames', status: 'unavailable', duration_ms: Date.now() - sampleT0, detail: msg });
        return buildPreservedFailure('unavailable', acqStatus, acqMethod, msg);
      }
      durationS = probe.duration_seconds;
      width = probe.width;
      height = probe.height;
    } catch (err) {
      const msg = `FFprobe inspection failed: ${(err instanceof Error ? err.message : String(err)).slice(0, 200)}`;
      stageLog.push({ stage: 'sample_frames', status: 'failed', duration_ms: Date.now() - sampleT0, detail: msg });
      return buildPreservedFailure('failed', acqStatus, acqMethod, msg);
    }

    const extracted = await extractVideoCandidates(acquiredPath, durationS || 0, opts.visualLabDir, source.id);
    candidates = extracted.candidates;
    sceneChanges = extracted.sceneChanges;
    if (candidates.length === 0) {
      cleanupPrefixFiles(opts.visualLabDir, tmpPrefix);
      const msg = 'FFmpeg could not extract any frames from the video stream.';
      stageLog.push({ stage: 'sample_frames', status: 'failed', duration_ms: Date.now() - sampleT0, detail: msg });
      return buildPreservedFailure('failed', acqStatus, acqMethod, msg);
    }
    stageLog.push({
      stage: 'sample_frames',
      status: 'ok',
      duration_ms: Date.now() - sampleT0,
      detail: `Extracted ${candidates.length} candidate frame(s) (${sceneChanges} scene-change cuts, ${width || '?'}x${height || '?'}).`,
    });
  }

  // Stage 3: Per-frame image metrics + intelligent perceptual deduplication
  const analyzeT0 = Date.now();
  const keptTemp: {
    cand: CandidateFrame;
    metrics: Awaited<ReturnType<typeof analyzeFrameImage>>;
    diff_from_prev: number | null;
    probeW: number | null;
    probeH: number | null;
  }[] = [];
  let dedupDropped = 0;

  for (const cand of candidates) {
    const metrics = await analyzeFrameImage(cand.tempPath);
    if (keptTemp.length > 0 && !isImage) {
      const prevGray = keptTemp[keptTemp.length - 1].metrics.gray;
      const diff = computeGrayMae(prevGray, metrics.gray);
      if (diff < DEDUP_MAE_THRESHOLD) {
        dedupDropped += 1;
        continue;
      }
      keptTemp.push({
        cand,
        metrics,
        diff_from_prev: Math.round(diff * 1000) / 1000,
        probeW: width,
        probeH: height,
      });
    } else {
      keptTemp.push({ cand, metrics, diff_from_prev: null, probeW: width, probeH: height });
    }
  }

  // Cap at MAX_KEPT_FRAMES by prioritizing scene-change frames & evenly thinning if needed
  let selected = keptTemp;
  if (keptTemp.length > MAX_KEPT_FRAMES) {
    const mustKeep = keptTemp.filter((k) => k.cand.sample_reason === 'scene_change');
    if (mustKeep.length >= MAX_KEPT_FRAMES) {
      selected = [];
      for (let i = 0; i < MAX_KEPT_FRAMES; i++) {
        selected.push(mustKeep[Math.round((i * (mustKeep.length - 1)) / (MAX_KEPT_FRAMES - 1))]);
      }
    } else {
      const picked = new Set(mustKeep);
      const rest = keptTemp.filter((k) => !picked.has(k));
      const need = MAX_KEPT_FRAMES - picked.size;
      for (let i = 0; i < need && i < rest.length; i++) {
        picked.add(rest[Math.round((i * Math.max(0, rest.length - 1)) / Math.max(1, need - 1))]);
      }
      selected = keptTemp.filter((k) => picked.has(k));
    }
  }

  // Move selected frames to permanent confined filenames & clean up temp files
  const finalFrameFiles = new Set<string>();
  const finalizedFrames: { item: typeof selected[number]; filename: string; absPath: string }[] = [];
  for (let i = 0; i < selected.length; i++) {
    const filename = `${framePrefix}${String(i).padStart(2, '0')}.jpg`;
    const absPath = resolveConfinedVisualLabPath(opts.visualLabDir, filename);
    if (!absPath) continue;
    fs.copyFileSync(selected[i].cand.tempPath, absPath);
    finalFrameFiles.add(filename);
    finalizedFrames.push({ item: selected[i], filename, absPath });
  }
  cleanupPrefixFiles(opts.visualLabDir, tmpPrefix);
  cleanupPrefixFiles(opts.visualLabDir, framePrefix, finalFrameFiles);

  // Measure actual output frame size from first kept frame
  if (finalizedFrames.length > 0) {
    try {
      const fp = await probeMediaFile(finalizedFrames[0].absPath);
      for (const ff of finalizedFrames) {
        ff.item.probeW = fp.width ?? ff.item.probeW;
        ff.item.probeH = fp.height ?? ff.item.probeH;
      }
    } catch {
      // keep video dimensions
    }
  }

  stageLog.push({
    stage: 'analyze_frames',
    status: 'ok',
    duration_ms: Date.now() - analyzeT0,
    detail: `Kept ${finalizedFrames.length} distinct frame(s), dropped ${dedupDropped} near-duplicate(s).`,
  });

  // Stage 4: Local OCR (Tesseract.js WASM, cached eng.traineddata)
  const ocrT0 = Date.now();
  const frameRecords: VisualFrameRecord[] = [];
  const uniqueOcrLines: string[] = [];
  const urlSet = new Set<string>();
  let ocrEngine: string | null = null;
  let ocrError: string | null = null;

  for (let i = 0; i < finalizedFrames.length; i++) {
    const ff = finalizedFrames[i];
    let ocrText = '';
    let ocrConfidence: number | null = null;
    let wordCount = 0;
    let detectedUrls: string[] = [];

    if (!ff.item.metrics.is_blank) {
      try {
        const res = await runOcrOnFile(ff.absPath);
        ocrEngine = res.engine;
        ocrText = res.text;
        ocrConfidence = res.confidence;
        const words = ocrText.split(/\s+/).filter((w) => /[A-Za-z0-9]/.test(w));
        wordCount = words.length;
        const allUrls = new Set<string>([...res.urls, ...extractAdditionalUrls(ocrText)]);
        detectedUrls = Array.from(allUrls);
        for (const u of detectedUrls) urlSet.add(u);
        for (const line of res.lines) {
          if (!uniqueOcrLines.includes(line)) uniqueOcrLines.push(line);
        }
      } catch (err) {
        ocrError = `OCR failed on frame ${i}: ${(err instanceof Error ? err.message : String(err)).slice(0, 180)}`;
      }
    }

    const frameKind: FrameKind = ff.item.metrics.is_blank
      ? 'blank_or_solid'
      : wordCount >= 12 || detectedUrls.length > 0
        ? 'text_heavy'
        : wordCount >= 3
          ? 'text_overlay'
          : 'visual_scene';

    frameRecords.push({
      index: i,
      frame_filename: ff.filename,
      at_ms: ff.item.cand.at_ms,
      sample_reason: ff.item.cand.sample_reason,
      width: ff.item.probeW,
      height: ff.item.probeH,
      brightness: ff.item.metrics.brightness,
      brightness_label: ff.item.metrics.brightness_label,
      contrast: ff.item.metrics.contrast,
      sharpness: ff.item.metrics.sharpness,
      sharpness_label: ff.item.metrics.sharpness_label,
      is_blank: ff.item.metrics.is_blank,
      diff_from_prev: ff.item.diff_from_prev,
      dominant_colors: ff.item.metrics.dominant_colors,
      frame_kind: frameKind,
      ocr_text: ocrText,
      ocr_confidence: ocrConfidence,
      word_count: wordCount,
      detected_urls: detectedUrls,
    });
  }

  const totalWords = frameRecords.reduce((acc, f) => acc + f.word_count, 0);
  const framesWithText = frameRecords.filter((f) => f.word_count > 0).length;
  const blankFrames = frameRecords.filter((f) => f.is_blank).length;
  const avgBrightness = frameRecords.length
    ? Math.round((frameRecords.reduce((a, f) => a + f.brightness, 0) / frameRecords.length) * 10) / 10
    : null;
  const avgSharpness = frameRecords.length
    ? Math.round((frameRecords.reduce((a, f) => a + f.sharpness, 0) / frameRecords.length) * 10) / 10
    : null;

  const colorFreq = new Map<string, number>();
  for (const f of frameRecords) {
    for (const c of f.dominant_colors) colorFreq.set(c, (colorFreq.get(c) || 0) + 1);
  }
  const dominantPalette = Array.from(colorFreq.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([c]) => c);

  const avgWords = frameRecords.length ? totalWords / frameRecords.length : 0;
  const textDensity: VisualAnalysisSummaryMeta['text_density'] =
    totalWords === 0 ? 'none' : avgWords >= 12 ? 'dense' : avgWords >= 4 ? 'moderate' : 'sparse';

  stageLog.push({
    stage: 'ocr',
    status: ocrError ? 'failed' : 'ok',
    duration_ms: Date.now() - ocrT0,
    detail: ocrError
      ? ocrError
      : `${ocrEngine || 'tesseract.js'}: ${framesWithText}/${frameRecords.length} frame(s) with text, ${totalWords} word(s), ${urlSet.size} URL(s).`,
  });

  const finalStatus: VisualAnalysisStatus = ocrError ? 'partial' : 'completed';

  return {
    status: finalStatus,
    acquisition_status: acqStatus,
    acquisition_method: acqMethod,
    media_rel_path: storedMediaRef,
    sampling_strategy: samplingStrategy,
    duration_seconds: durationS,
    width,
    height,
    candidate_frames_count: candidates.length,
    kept_frames_count: frameRecords.length,
    dedup_dropped_count: dedupDropped,
    scene_changes_detected: sceneChanges,
    combined_ocr_text: uniqueOcrLines.join('\n'),
    detected_urls_json: Array.from(urlSet),
    frames_json: frameRecords,
    analysis_summary_json: {
      avg_brightness: avgBrightness,
      avg_sharpness: avgSharpness,
      frames_with_text: framesWithText,
      total_words: totalWords,
      blank_frames: blankFrames,
      dominant_palette: dominantPalette,
      text_density: textDensity,
    },
    ocr_engine: ocrEngine,
    processing_ms: Date.now() - startedAt,
    stage_log_json: stageLog,
    last_error: ocrError,
    preserved_previous: false,
    processed_at: checkedAt,
    last_checked_at: checkedAt,
  };
}

function sourceIdSafe(id: number): number {
  return Math.max(0, Math.floor(id));
}
