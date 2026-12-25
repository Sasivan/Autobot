import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { env as hfEnv, pipeline } from '@huggingface/transformers';
import { createWorker, type Worker as TesseractWorker } from 'tesseract.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname);
const MODELS_DIR = path.resolve(process.env.HIKIDASHI_MODELS?.trim() || path.join(ROOT, 'data', 'models'));
const HF_CACHE_DIR = path.join(MODELS_DIR, 'transformers');
const TESS_CACHE_DIR = path.join(MODELS_DIR, 'tesseract');

const ASR_MODEL = process.env.HIKIDASHI_NODE_ASR_MODEL?.trim() || 'Xenova/whisper-tiny';
const SUMMARY_MODEL = process.env.HIKIDASHI_NODE_SUMMARY_MODEL?.trim() || 'Xenova/distilbart-cnn-6-6';
const OLLAMA_URL = (process.env.OLLAMA_URL?.trim() || 'http://127.0.0.1:11434').replace(/\/+$/, '');

fs.mkdirSync(HF_CACHE_DIR, { recursive: true });
fs.mkdirSync(TESS_CACHE_DIR, { recursive: true });

hfEnv.cacheDir = HF_CACHE_DIR;
hfEnv.allowRemoteModels = true;

export interface ToolDiagnostic {
  id: string;
  name: string;
  available: boolean;
  version: string | null;
  provider: string;
  stage: string;
  install_method: string;
  health_check: string;
  installable_here: boolean;
}

export interface ProcessorCapabilities {
  yt_dlp: boolean;
  ffmpeg: boolean;
  ffprobe: boolean;
  asr: boolean;
  ocr: boolean;
  summary: boolean;
  asr_provider: string;
  ocr_provider: string;
  summary_provider: string;
}

export interface AsrResult {
  transcript: string;
  segments: [number, number, string][];
  language: string;
  model: string;
  duration_ms: number;
}

export interface FrameInput {
  at_ms: number;
  frame_path?: string | null;
  text?: string | null;
  urls?: string[];
}

export interface OcrResult {
  ocr_text: string;
  observations: FrameInput[];
  engine: string;
  duration_ms: number;
}

export interface SummaryResult {
  ok: boolean;
  summary?: string;
  analysis?: Record<string, unknown>;
  keywords?: string[];
  primary_tag?: string | null;
  provider?: string;
  duration_ms: number;
  error?: string;
}

const URL_RE = /https?:\/\/[^\s<>'"()\[\]]+/gi;
const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'have', 'your', 'about',
  'into', 'more', 'when', 'will', 'what', 'they', 'their', 'been', 'also', 'just',
  'like', 'over', 'some', 'only', 'then', 'than', 'them', 'were', 'which', 'would',
  'could', 'should', 'using', 'used', 'make', 'here', 'there', 'very', 'local',
]);

let cachedAsr: any = null;
let asrLoadPromise: Promise<any> | null = null;
let cachedSummary: any = null;
let cachedTesseract: TesseractWorker | null = null;
let tesseractLoadPromise: Promise<TesseractWorker> | null = null;
let tesseractVersionCache: string | null = null;
let transformersVersionCache: string | null = null;

let asrQueueChain: Promise<void> = Promise.resolve();
let tesseractQueueChain: Promise<void> = Promise.resolve();

function withAsrMutex<T>(fn: () => Promise<T>): Promise<T> {
  const run = asrQueueChain.then(fn, fn);
  asrQueueChain = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}

function withTesseractMutex<T>(fn: () => Promise<T>): Promise<T> {
  const run = tesseractQueueChain.then(fn, fn);
  tesseractQueueChain = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}

async function getAsrWorker(): Promise<any> {
  if (cachedAsr) return cachedAsr;
  if (!asrLoadPromise) {
    asrLoadPromise = pipeline('automatic-speech-recognition', ASR_MODEL, { dtype: 'q8' })
      .then((w) => {
        cachedAsr = w;
        return w;
      })
      .finally(() => {
        asrLoadPromise = null;
      });
  }
  return asrLoadPromise;
}

async function getTesseractWorker(): Promise<TesseractWorker> {
  if (cachedTesseract) return cachedTesseract;
  if (!tesseractLoadPromise) {
    tesseractLoadPromise = createWorker('eng', 1, { cachePath: TESS_CACHE_DIR })
      .then((w) => {
        cachedTesseract = w;
        return w;
      })
      .finally(() => {
        tesseractLoadPromise = null;
      });
  }
  return tesseractLoadPromise;
}

function readPkgVersion(pkgName: string): string | null {
  try {
    const p = path.join(ROOT, 'node_modules', pkgName, 'package.json');
    const parsed = JSON.parse(fs.readFileSync(p, 'utf-8')) as { version?: string };
    return parsed.version || null;
  } catch {
    return null;
  }
}

export function getLocalCapabilities(pyEnv: Record<string, unknown>): ProcessorCapabilities {
  const hasTesseractJs = fs.existsSync(path.join(ROOT, 'node_modules', 'tesseract.js'));
  const hasTransformers = fs.existsSync(path.join(ROOT, 'node_modules', '@huggingface', 'transformers'));
  const hasOllama = Boolean(pyEnv.ollama) && Array.isArray(pyEnv.ollama_models) && pyEnv.ollama_models.length > 0;
  const hasYtDlp = Boolean(pyEnv.yt_dlp);
  const hasFfmpeg = Boolean(pyEnv.ffmpeg);
  const hasFfprobe = Boolean(pyEnv.ffprobe);

  return {
    yt_dlp: hasYtDlp,
    ffmpeg: hasFfmpeg,
    ffprobe: hasFfprobe,
    asr: Boolean(pyEnv.faster_whisper) || hasTransformers,
    ocr: Boolean(pyEnv.tesseract) || hasTesseractJs,
    summary: hasOllama || hasTransformers,
    asr_provider: pyEnv.faster_whisper ? 'faster-whisper' : hasTransformers ? `transformers.js (${ASR_MODEL})` : 'none',
    ocr_provider: pyEnv.tesseract ? 'tesseract-cli' : hasTesseractJs ? 'tesseract.js (WASM)' : 'none',
    summary_provider: hasOllama
      ? `ollama (${String((pyEnv.ollama_models as string[])[0])})`
      : hasTransformers
        ? `transformers.js (${SUMMARY_MODEL})`
        : 'none',
  };
}

export function buildToolDiagnostics(pyEnv: Record<string, unknown>): ToolDiagnostic[] {
  if (tesseractVersionCache === null) {
    tesseractVersionCache = readPkgVersion('tesseract.js');
  }
  if (transformersVersionCache === null) {
    transformersVersionCache = readPkgVersion('@huggingface/transformers');
  }

  const hasTesseractJs = Boolean(tesseractVersionCache);
  const hasTransformers = Boolean(transformersVersionCache);
  const ollamaReady = Boolean(pyEnv.ollama);
  const ollamaModels = Array.isArray(pyEnv.ollama_models) ? (pyEnv.ollama_models as string[]) : [];
  const hasWhisperModelCached = fs.existsSync(path.join(HF_CACHE_DIR, 'Xenova', 'whisper-tiny'));
  const hasSummaryModelCached = fs.existsSync(path.join(HF_CACHE_DIR, 'Xenova', 'distilbart-cnn-6-6'));
  const hasTessLangCached = fs.existsSync(path.join(TESS_CACHE_DIR, 'eng.traineddata'));

  return [
    {
      id: 'ffmpeg',
      name: 'FFmpeg',
      available: Boolean(pyEnv.ffmpeg),
      version: typeof pyEnv.ffmpeg_version === 'string' ? pyEnv.ffmpeg_version : null,
      provider: 'System binary',
      stage: 'Thumbnail, audio WAV & 5-frame extraction',
      install_method: 'Pre-installed OS binary',
      health_check: pyEnv.ffmpeg ? 'Executable verified via ffmpeg -version' : 'Binary missing from PATH',
      installable_here: false,
    },
    {
      id: 'ffprobe',
      name: 'FFprobe',
      available: Boolean(pyEnv.ffprobe),
      version: typeof pyEnv.ffprobe_version === 'string' ? pyEnv.ffprobe_version : null,
      provider: 'System binary',
      stage: 'Video duration, resolution & stream metadata',
      install_method: 'Pre-installed OS binary',
      health_check: pyEnv.ffprobe ? 'Executable verified via ffprobe -version' : 'Binary missing from PATH',
      installable_here: false,
    },
    {
      id: 'yt_dlp',
      name: 'yt-dlp',
      available: Boolean(pyEnv.yt_dlp),
      version: typeof pyEnv.yt_dlp_version === 'string' ? pyEnv.yt_dlp_version : null,
      provider: pyEnv.yt_dlp_path ? String(pyEnv.yt_dlp_path) : 'Local release binary (bin/yt-dlp)',
      stage: 'Instagram Reel link retrieval (enrich)',
      install_method: 'Official release binary in ./bin/yt-dlp',
      health_check: pyEnv.yt_dlp
        ? 'Executable verified; Instagram may still block anonymous downloads (MP4 upload fallback active)'
        : 'Not found in ./bin or PATH',
      installable_here: true,
    },
    {
      id: 'asr',
      name: 'Speech Recognition (Whisper)',
      available: Boolean(pyEnv.faster_whisper) || hasTransformers,
      version: pyEnv.faster_whisper ? 'faster-whisper' : transformersVersionCache ? `v${transformersVersionCache} (${ASR_MODEL})` : null,
      provider: pyEnv.faster_whisper ? 'Python faster-whisper' : 'Node.js Transformers.js ONNX',
      stage: 'Audio transcription (asr)',
      install_method: 'npm install @huggingface/transformers (zero-cost local model)',
      health_check: hasTransformers
        ? hasWhisperModelCached
          ? `Ready — ${ASR_MODEL} cached locally in data/models/transformers`
          : `Ready — ${ASR_MODEL} downloads locally on first run`
        : 'Install @huggingface/transformers via npm',
      installable_here: true,
    },
    {
      id: 'ocr',
      name: 'Tesseract OCR',
      available: Boolean(pyEnv.tesseract) || hasTesseractJs,
      version: pyEnv.tesseract ? (typeof pyEnv.tesseract_version === 'string' ? pyEnv.tesseract_version : 'CLI') : tesseractVersionCache ? `v${tesseractVersionCache} (WASM)` : null,
      provider: pyEnv.tesseract ? 'Tesseract OS binary' : 'Node.js Tesseract.js WebAssembly',
      stage: 'On-screen text & URL extraction (ocr)',
      install_method: 'npm install tesseract.js (WebAssembly, no apt needed)',
      health_check: hasTesseractJs
        ? hasTessLangCached
          ? 'Ready — eng.traineddata cached locally in data/models/tesseract'
          : 'Ready — eng language pack downloads on first OCR run'
        : 'Install tesseract.js via npm',
      installable_here: true,
    },
    {
      id: 'summary',
      name: 'AI Summarizer',
      available: (ollamaReady && ollamaModels.length > 0) || hasTransformers,
      version: ollamaReady && ollamaModels.length > 0
        ? `Ollama (${ollamaModels[0]})`
        : transformersVersionCache
          ? `v${transformersVersionCache} (${SUMMARY_MODEL})`
          : null,
      provider: ollamaReady && ollamaModels.length > 0
        ? 'Local Ollama server'
        : 'Node.js Transformers.js ONNX',
      stage: 'Structured overview & keywords (tag)',
      install_method: 'npm install @huggingface/transformers (or local Ollama)',
      health_check: ollamaReady && ollamaModels.length > 0
        ? `Ollama reachable at ${OLLAMA_URL} (${ollamaModels.length} model(s))`
        : hasTransformers
          ? hasSummaryModelCached
            ? `Ready — ${SUMMARY_MODEL} cached locally (no Ollama required)`
            : `Ready — ${SUMMARY_MODEL} downloads locally on first run`
          : 'No local summarizer installed',
      installable_here: true,
    },
  ];
}

export function readWavFloat32(filePath: string): { samples: Float32Array; sampleRate: number } {
  const buf = fs.readFileSync(filePath);
  if (buf.length < 44 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('Unsupported WAV header (expected RIFF/WAVE).');
  }
  let offset = 12;
  let sampleRate = 16000;
  let numChannels = 1;
  let bitsPerSample = 16;
  let audioFormat = 1;

  while (offset + 8 <= buf.length) {
    const id = buf.toString('ascii', offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    if (id === 'fmt ') {
      if (offset + 24 > buf.length) {
        throw new Error('Corrupted WAV fmt chunk (truncated header).');
      }
      audioFormat = buf.readUInt16LE(offset + 8);
      numChannels = buf.readUInt16LE(offset + 10);
      sampleRate = buf.readUInt32LE(offset + 12);
      bitsPerSample = buf.readUInt16LE(offset + 22);
      if (numChannels <= 0 || numChannels > 16) {
        throw new Error(`Corrupted WAV header: invalid channel count (${numChannels}).`);
      }
      if (![8, 16, 32].includes(bitsPerSample)) {
        throw new Error(`Unsupported WAV bit depth (${bitsPerSample}-bit).`);
      }
      if (sampleRate <= 0 || sampleRate > 384000) {
        throw new Error(`Corrupted WAV header: invalid sample rate (${sampleRate} Hz).`);
      }
    } else if (id === 'data') {
      const start = offset + 8;
      const end = Math.min(start + size, buf.length);
      if (end <= start) {
        throw new Error('WAV file contains empty audio data chunk.');
      }
      const bytesPerSample = bitsPerSample / 8;
      const frameCount = Math.floor((end - start) / (bytesPerSample * numChannels));
      if (!Number.isFinite(frameCount) || frameCount <= 0) {
        throw new Error('WAV file contains no decodable audio frames.');
      }
      const samples = new Float32Array(frameCount);

      for (let i = 0; i < frameCount; i++) {
        let sum = 0;
        for (let ch = 0; ch < numChannels; ch++) {
          const pos = start + (i * numChannels + ch) * bytesPerSample;
          if (pos + bytesPerSample > buf.length) break;
          if (audioFormat === 3 && bitsPerSample === 32) {
            sum += buf.readFloatLE(pos);
          } else if (bitsPerSample === 16) {
            sum += buf.readInt16LE(pos) / 32768;
          } else if (bitsPerSample === 32) {
            sum += buf.readInt32LE(pos) / 2147483648;
          } else if (bitsPerSample === 8) {
            sum += (buf.readUInt8(pos) - 128) / 128;
          }
        }
        samples[i] = sum / numChannels;
      }
      return { samples, sampleRate };
    }
    const step = 8 + size + (size % 2);
    if (step <= 0 || offset + step <= offset) {
      throw new Error('Corrupted WAV chunk offset detected.');
    }
    offset += step;
  }
  throw new Error('WAV file contains no audio data chunk.');
}

function hasAudibleSignal(samples: Float32Array): boolean {
  if (samples.length < 1600) return false;
  let energy = 0;
  for (let i = 0; i < samples.length; i += 4) {
    energy += samples[i] * samples[i];
  }
  const rms = Math.sqrt(energy / (samples.length / 4));
  return rms > 0.0005;
}

export async function runWhisperOnWav(wavPath: string): Promise<AsrResult> {
  const t0 = Date.now();
  const { samples } = readWavFloat32(wavPath);
  if (!hasAudibleSignal(samples)) {
    return {
      transcript: '',
      segments: [],
      language: 'unknown',
      model: ASR_MODEL,
      duration_ms: Date.now() - t0,
    };
  }

  const result = await withAsrMutex(async () => {
    const asr = await getAsrWorker();
    return asr(samples, {
      return_timestamps: true,
      chunk_length_s: 30,
      stride_length_s: 5,
    });
  });

  const text = String(result?.text || '').trim();
  const chunks = Array.isArray(result?.chunks) ? result.chunks : [];
  const segments: [number, number, string][] = [];
  for (const ch of chunks) {
    const chunkText = String(ch?.text || '').trim();
    if (!chunkText) continue;
    const ts = Array.isArray(ch?.timestamp) ? ch.timestamp : [0, 0];
    const startMs = Math.max(0, Math.round((Number(ts[0]) || 0) * 1000));
    const endMs = Math.max(startMs, Math.round((Number(ts[1]) || Number(ts[0]) || 0) * 1000));
    segments.push([startMs, endMs, chunkText]);
  }
  if (!segments.length && text) {
    segments.push([0, Math.round((samples.length / 16000) * 1000), text]);
  }

  return {
    transcript: text,
    segments,
    language: 'en',
    model: ASR_MODEL,
    duration_ms: Date.now() - t0,
  };
}

export async function runOcrOnFrames(mediaDir: string, frames: FrameInput[]): Promise<OcrResult> {
  const t0 = Date.now();
  const observations: FrameInput[] = [];
  const uniqueLines: string[] = [];

  await withTesseractMutex(async () => {
    const worker = await getTesseractWorker();
    for (const frame of frames) {
      const rel = frame.frame_path;
      if (!rel) {
        observations.push({ ...frame, text: '', urls: [] });
        continue;
      }
      const diskPath = path.join(mediaDir, rel);
      if (!fs.existsSync(diskPath)) {
        observations.push({ ...frame, text: '', urls: [] });
        continue;
      }
      const { data } = await worker.recognize(diskPath);
      const cleaned = (data.text || '')
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
        .join(' ');
      const urls = Array.from(new Set(cleaned.match(URL_RE) || []));
      observations.push({
        at_ms: frame.at_ms,
        frame_path: rel,
        text: cleaned,
        urls,
      });
      if (cleaned && !uniqueLines.includes(cleaned)) {
        uniqueLines.push(cleaned);
      }
    }
  });

  return {
    ocr_text: uniqueLines.join('\n'),
    observations,
    engine: `tesseract.js v${tesseractVersionCache || readPkgVersion('tesseract.js') || '7'} (WASM)`,
    duration_ms: Date.now() - t0,
  };
}

export async function runOcrOnFile(filePath: string): Promise<{
  text: string;
  lines: string[];
  urls: string[];
  confidence: number | null;
  engine: string;
  duration_ms: number;
}> {
  const t0 = Date.now();
  const engine = `tesseract.js v${tesseractVersionCache || readPkgVersion('tesseract.js') || '7'} (WASM)`;
  if (!fs.existsSync(filePath)) {
    throw new Error(`OCR input file not found: ${path.basename(filePath)}`);
  }
  const st = fs.statSync(filePath);
  if (st.size === 0) {
    throw new Error(`OCR input file is empty (zero bytes): ${path.basename(filePath)}`);
  }
  const { data } = await withTesseractMutex(async () => {
    const worker = await getTesseractWorker();
    return worker.recognize(filePath);
  });
  const lines = (data.text || '')
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter((line) => line.length >= 2);
  const text = lines.join('\n');
  const flat = lines.join(' ');
  const urls = Array.from(new Set(flat.match(URL_RE) || []));
  const rawConf = typeof data.confidence === 'number' && Number.isFinite(data.confidence)
    ? Math.round(data.confidence * 10) / 10
    : null;
  return {
    text,
    lines,
    urls,
    confidence: rawConf,
    engine,
    duration_ms: Date.now() - t0,
  };
}

function extractKeywords(text: string): string[] {
  const counts = new Map<string, number>();
  for (const raw of text.toLowerCase().match(/[a-z][a-z0-9_-]{3,}/g) || []) {
    if (STOP_WORDS.has(raw)) continue;
    counts.set(raw, (counts.get(raw) || 0) + 1);
  }
  return Array.from(counts.entries())
    .sort((a, b) => b[1] - a[1] || b[0].length - a[0].length)
    .slice(0, 8)
    .map(([word]) => word);
}

export async function runLocalSummary(params: {
  shortcode: string;
  caption?: string | null;
  transcript?: string | null;
  ocr_text?: string | null;
  ollamaModels?: string[];
}): Promise<SummaryResult> {
  const t0 = Date.now();
  const parts: string[] = [];
  if (params.caption?.trim()) parts.push(`Caption: ${params.caption.trim()}`);
  if (params.transcript?.trim()) parts.push(`Transcript: ${params.transcript.trim()}`);
  if (params.ocr_text?.trim()) parts.push(`On-screen text: ${params.ocr_text.trim()}`);

  const combined = parts.join('\n\n').trim();
  if (!combined) {
    return {
      ok: false,
      duration_ms: Date.now() - t0,
      error: 'No caption, transcript, or OCR text available yet to summarize.',
    };
  }

  // Provider 1: Local Ollama when running with a pulled model.
  if (params.ollamaModels && params.ollamaModels.length > 0) {
    const model = process.env.OLLAMA_MODEL?.trim() || params.ollamaModels[0];
    try {
      const resp = await fetch(`${OLLAMA_URL}/api/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model,
          prompt: `Summarize this saved Instagram Reel strictly from the provided text. Do not invent facts. Reply in JSON with keys: title, brief_summary, detailed_summary, keywords (array of strings), primary_tag.\n\n${combined.slice(0, 4000)}`,
          stream: false,
          format: 'json',
        }),
        signal: AbortSignal.timeout(90_000),
      });
      if (resp.ok) {
        const data = (await resp.json()) as { response?: string };
        const raw = String(data.response || '').trim();
        let parsed: Record<string, unknown>;
        try {
          parsed = raw.startsWith('{') ? (JSON.parse(raw) as Record<string, unknown>) : { brief_summary: raw };
        } catch (parseErr) {
          throw new Error(`Malformed JSON from local Ollama model (${parseErr instanceof Error ? parseErr.message : String(parseErr)})`);
        }
        const brief = String(parsed.brief_summary || raw).trim().slice(0, 500);
        if (!brief) {
          throw new Error('Local Ollama returned an empty summary response.');
        }
        const keywords = Array.isArray(parsed.keywords)
          ? parsed.keywords.map((k) => String(k)).filter(Boolean).slice(0, 12)
          : extractKeywords(combined);
        return {
          ok: true,
          summary: brief,
          analysis: { ...parsed, provider: `ollama (${model})` },
          keywords,
          primary_tag: typeof parsed.primary_tag === 'string' && parsed.primary_tag.trim() ? parsed.primary_tag.trim() : null,
          provider: `ollama (${model})`,
          duration_ms: Date.now() - t0,
        };
      }
    } catch {
      // Fall through cleanly to local Transformers.js summarizer.
    }
  }

  const rawParts: string[] = [];
  if (params.caption?.trim()) rawParts.push(params.caption.trim());
  if (params.transcript?.trim()) rawParts.push(params.transcript.trim());
  if (params.ocr_text?.trim()) rawParts.push(params.ocr_text.trim());
  const rawCombined = rawParts.join('\n\n').trim();
  const rawWithoutUrls = rawCombined.replace(URL_RE, ' ');
  const wordCount = rawWithoutUrls.split(/\s+/).filter(Boolean).length;
  const keywords = extractKeywords(rawWithoutUrls);
  const titleSeed = (params.caption || params.transcript || params.ocr_text || params.shortcode).split(/\r?\n/)[0].trim().slice(0, 80);

  // DistilBART-CNN-6-6 is trained on news articles and hallucinates unrelated text
  // on very short inputs. For short reels (< 45 words), keep verbatim captured text.
  if (wordCount < 45) {
    const verbatim = rawCombined.replace(/\s+/g, ' ').trim().slice(0, 400);
    return {
      ok: true,
      summary: verbatim,
      analysis: {
        title: titleSeed || params.shortcode,
        brief_summary: verbatim,
        detailed_summary: rawCombined,
        keywords,
        provider: `local-verbatim (text under 45 words; ${SUMMARY_MODEL} skipped to prevent hallucination)`,
      },
      keywords,
      primary_tag: keywords[0] || null,
      provider: `local-verbatim (${SUMMARY_MODEL} ready)`,
      duration_ms: Date.now() - t0,
    };
  }

  // Provider 2: Local zero-cost Transformers.js summarizer (no Ollama/API key needed).
  try {
    if (!cachedSummary) {
      cachedSummary = await pipeline('summarization', SUMMARY_MODEL, { dtype: 'q8' });
    }
    const inputText = rawCombined.slice(0, 3000);
    const maxTokens = Math.min(80, Math.max(24, Math.round(wordCount * 0.6)));
    const minTokens = Math.min(18, Math.max(10, Math.floor(maxTokens * 0.4)));
    const out = await cachedSummary(inputText, {
      max_new_tokens: maxTokens,
      min_new_tokens: minTokens,
      do_sample: false,
    });
    const summaryText = String(Array.isArray(out) ? out[0]?.summary_text : out?.summary_text || '').trim();
    if (!summaryText) {
      return {
        ok: false,
        duration_ms: Date.now() - t0,
        error: 'Local summarizer produced an empty response.',
      };
    }
    return {
      ok: true,
      summary: summaryText,
      analysis: {
        title: titleSeed || params.shortcode,
        brief_summary: summaryText,
        detailed_summary: summaryText,
        keywords,
        provider: `transformers.js (${SUMMARY_MODEL})`,
      },
      keywords,
      primary_tag: keywords[0] || null,
      provider: `transformers.js (${SUMMARY_MODEL})`,
      duration_ms: Date.now() - t0,
    };
  } catch (err) {
    return {
      ok: false,
      duration_ms: Date.now() - t0,
      error: `Local summary failed (${err instanceof Error ? err.message : String(err)})`,
    };
  }
}
