import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import multer from 'multer';
import { createServer as createViteServer } from 'vite';
import {
  buildToolDiagnostics,
  getLocalCapabilities,
  runLocalSummary,
  runOcrOnFrames,
  runWhisperOnWav,
  type FrameInput,
} from './server-processors.ts';
import {
  computeDiscoveryInputHash,
  getDiscoveryDiagnostics,
  runResourceDiscovery,
  type DiscoveryInput,
} from './server-discovery.ts';
import {
  buildStagesView,
  findSubstage,
  verifySubstage,
  type StageVerificationRecord,
} from './server-stages.ts';
import {
  enrichResourceMetadata,
  type ResourceEnrichment,
} from './server-resource-enrichment.ts';
import {
  MAX_CAPTURE_FILE_BYTES,
  computeFileSha256,
  generateStoredFilename,
  resolveConfinedCapturePath,
  validateCaptureFileMeta,
  validateCaptureUrl,
  validateOptionalText,
} from './server-capture.ts';
import {
  classifyCaptureRecord,
  classifyUrlInput,
  type CaptureLike,
} from './server-source-classifier.ts';
import {
  extractSourceMetadata,
  type MetadataPayload,
  type SourceForMetadata,
} from './server-metadata-extractor.ts';
import {
  getMediaLabDiagnostics,
  processMediaIntelligence,
  resolveConfinedMediaLabPath,
  type PreviousMediaAnalysis,
  type SourceForMediaLab,
} from './server-media-lab.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname);
const BRIDGE = path.join(ROOT, 'scripts', 'bridge.py');
const DB_PATH = path.resolve(
  process.env.HIKIDASHI_DB?.trim() || path.join(ROOT, 'data', 'hikidashi.db')
);
const MEDIA_DIR = path.resolve(
  process.env.HIKIDASHI_MEDIA?.trim() || path.join(path.dirname(DB_PATH), 'media')
);
const CAPTURES_DIR = path.resolve(path.join(path.dirname(DB_PATH), 'captures'));
const CAPTURES_TMP_DIR = path.resolve(path.join(CAPTURES_DIR, '.tmp'));
const MEDIA_LAB_DIR = path.resolve(path.join(path.dirname(DB_PATH), 'media_lab'));
const PORT = Number(process.env.PORT || 3000);

fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
fs.mkdirSync(MEDIA_DIR, { recursive: true });
fs.mkdirSync(CAPTURES_TMP_DIR, { recursive: true });
fs.mkdirSync(MEDIA_LAB_DIR, { recursive: true });

function resolvePython(): string {
  const candidates = [process.env.PYTHON, 'python3', 'python'].filter(
    (c): c is string => Boolean(c && c.trim())
  );
  for (const bin of candidates) {
    const check = spawnSync(bin, ['--version'], { stdio: 'ignore' });
    if (check.status === 0) return bin;
  }
  return process.platform === 'win32' ? 'python' : 'python3';
}

const PYTHON_BIN = resolvePython();
const inFlightFetches = new Set<string>();
const inFlightDiscovery = new Set<string>();
const inFlightEnrichments = new Set<number>();
const inFlightMediaLab = new Set<number>();

interface BridgeResult<T = Record<string, unknown>> {
  ok: boolean;
  code: number;
  data: T;
}

function httpStatusForBridge(result: BridgeResult): number {
  if (result.ok) return 200;
  if (result.code === 2) return 400;
  if (result.code === 4) return 404;
  if (result.code === 5) return 503;
  return 500;
}

function callBridge<T = Record<string, unknown>>(payload: Record<string, unknown>): Promise<BridgeResult<T>> {
  return new Promise((resolve) => {
    const binDir = path.join(ROOT, 'bin');
    const pathEnv = fs.existsSync(binDir)
      ? `${binDir}${path.delimiter}${process.env.PATH || ''}`
      : process.env.PATH || '';
    const child = spawn(PYTHON_BIN, [BRIDGE], {
      cwd: ROOT,
      env: {
        ...process.env,
        PATH: pathEnv,
        HIKIDASHI_DB: DB_PATH,
        HIKIDASHI_MEDIA: MEDIA_DIR,
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.on('error', (err) => {
      resolve({
        ok: false,
        code: 1,
        data: {
          error: `Python backend (${PYTHON_BIN}) could not start: ${err.message}`,
          code: 'backend_unavailable',
        } as unknown as T,
      });
    });
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });
    child.on('close', (code) => {
      const trimmed = stdout.trim();
      try {
        const parsed = JSON.parse(trimmed || '{}') as T;
        if (code !== 0 && !(parsed as Record<string, unknown>)?.error) {
          resolve({
            ok: false,
            code: code ?? 1,
            data: {
              error: stderr.trim() || 'Backend processing failed.',
              code: 'backend_error',
            } as unknown as T,
          });
          return;
        }
        resolve({ ok: code === 0, code: code ?? 1, data: parsed });
      } catch {
        resolve({
          ok: false,
          code: code ?? 1,
          data: {
            error: stderr.trim() || 'Backend returned an unreadable response.',
            code: 'invalid_backend_response',
          } as unknown as T,
        });
      }
    });
    child.stdin.write(JSON.stringify(payload));
    child.stdin.end();
  });
}

const ENV_CACHE_TTL_MS = 10_000;
let cachedEnvResult: {
  ts: number;
  ok: boolean;
  data: Record<string, unknown>;
  error?: string;
} | null = null;
let lastHealthyAt: number | null = null;

function invalidateEnvCache(): void {
  cachedEnvResult = null;
}

async function getCachedEnv(refresh = false): Promise<{
  ok: boolean;
  data: Record<string, unknown>;
  error?: string;
}> {
  if (!refresh && cachedEnvResult && Date.now() - cachedEnvResult.ts < ENV_CACHE_TTL_MS) {
    return {
      ok: cachedEnvResult.ok,
      data: cachedEnvResult.data,
      error: cachedEnvResult.error,
    };
  }
  const envRes = await callBridge<Record<string, unknown>>({ op: 'env' });
  const entry = {
    ts: Date.now(),
    ok: envRes.ok,
    data: envRes.ok ? envRes.data : {},
    error: envRes.ok ? undefined : String((envRes.data as Record<string, unknown>)?.error || 'Python bridge env check failed'),
  };
  cachedEnvResult = entry;
  if (envRes.ok) {
    lastHealthyAt = Math.floor(Date.now() / 1000);
  }
  return { ok: entry.ok, data: entry.data, error: entry.error };
}

async function getCurrentCapabilities(refresh = false): Promise<Record<string, unknown>> {
  const envRes = await getCachedEnv(refresh);
  return getLocalCapabilities(envRes.ok ? envRes.data : {}) as unknown as Record<string, unknown>;
}

async function runNodePipeline(shortcode: string): Promise<void> {
  const visited = new Set<string>();
  try {
    while (true) {
      const caps = await getCurrentCapabilities();
      const planRes = await callBridge<{
        plan?: { stage: string | null; blocked?: boolean; reason?: string | null };
        inputs?: {
          media_path?: string | null;
          audio_path?: string | null;
          caption?: string | null;
          transcript?: string | null;
          ocr_text?: string | null;
          raw_observations?: FrameInput[];
          ollama_models?: string[];
        };
      }>({ op: 'plan_stage', shortcode, capabilities: caps });

      if (!planRes.ok || !planRes.data.plan) {
        console.error(`[hikidashi] plan_stage failed for ${shortcode}:`, planRes.data);
        break;
      }
      const { plan, inputs } = planRes.data;
      const stage = plan.stage;

      if (!stage) {
        await callBridge({ op: 'mark_completed', shortcode });
        break;
      }

      if (plan.blocked) {
        await callBridge({
          op: 'set_stage',
          shortcode,
          processing_stage: 'dependency_unavailable',
          fail_stage: stage,
          fail_reason: plan.reason || `Missing dependency for stage: ${stage}`,
          stage,
          record_attempt: true,
        });
        break;
      }

      if (visited.has(stage)) {
        break;
      }
      visited.add(stage);

      if (stage === 'enrich' || stage === 'audio' || stage === 'frames') {
        const t0 = Date.now();
        const r = await callBridge<{ ok?: boolean; error?: string }>({
          op: 'run_single_stage',
          shortcode,
          stage,
        });
        console.log(`[hikidashi] stage=${stage} sc=${shortcode} ok=${Boolean(r.ok && r.data.ok)} ms=${Date.now() - t0}`);
        if (!r.ok || !r.data.ok) {
          break;
        }
        continue;
      }

      if (stage === 'asr') {
        const audioRel = inputs?.audio_path;
        if (!audioRel) {
          await callBridge({
            op: 'set_stage',
            shortcode,
            processing_stage: 'failed',
            fail_stage: 'asr',
            fail_reason: 'Audio WAV file is missing.',
            stage: 'asr',
            record_attempt: true,
          });
          break;
        }
        await callBridge({
          op: 'set_stage',
          shortcode,
          processing_stage: 'transcribing',
          fail_stage: null,
          fail_reason: null,
        });
        try {
          const asr = await runWhisperOnWav(path.join(MEDIA_DIR, audioRel));
          console.log(`[hikidashi] stage=asr sc=${shortcode} model=${asr.model} chars=${asr.transcript.length} ms=${asr.duration_ms}`);
          await callBridge({
            op: 'save_asr',
            shortcode,
            transcript: asr.transcript,
            segments: asr.segments,
            language: asr.language,
            model: asr.model,
          });
        } catch (err) {
          const msg = `Whisper transcription failed: ${err instanceof Error ? err.message : String(err)}`;
          await callBridge({
            op: 'set_stage',
            shortcode,
            processing_stage: 'failed',
            fail_stage: 'asr',
            fail_reason: msg.slice(0, 220),
            stage: 'asr',
            record_attempt: true,
          });
          break;
        }
        continue;
      }

      if (stage === 'ocr') {
        const frames = inputs?.raw_observations || [];
        await callBridge({
          op: 'set_stage',
          shortcode,
          processing_stage: 'ocr_processing',
          fail_stage: null,
          fail_reason: null,
        });
        try {
          const ocr = await runOcrOnFrames(MEDIA_DIR, frames);
          console.log(`[hikidashi] stage=ocr sc=${shortcode} engine=${ocr.engine} chars=${ocr.ocr_text.length} ms=${ocr.duration_ms}`);
          await callBridge({
            op: 'save_ocr',
            shortcode,
            ocr_text: ocr.ocr_text,
            observations: ocr.observations,
            engine: ocr.engine,
          });
        } catch (err) {
          const msg = `Tesseract.js OCR failed: ${err instanceof Error ? err.message : String(err)}`;
          await callBridge({
            op: 'set_stage',
            shortcode,
            processing_stage: 'failed',
            fail_stage: 'ocr',
            fail_reason: msg.slice(0, 220),
            stage: 'ocr',
            record_attempt: true,
          });
          break;
        }
        continue;
      }

      if (stage === 'tag') {
        await callBridge({
          op: 'set_stage',
          shortcode,
          processing_stage: 'analysing',
          fail_stage: null,
          fail_reason: null,
        });
        const sum = await runLocalSummary({
          shortcode,
          caption: inputs?.caption,
          transcript: inputs?.transcript,
          ocr_text: inputs?.ocr_text,
          ollamaModels: inputs?.ollama_models,
        });
        console.log(`[hikidashi] stage=tag sc=${shortcode} provider=${sum.provider || 'none'} ok=${sum.ok} ms=${sum.duration_ms}`);
        if (!sum.ok) {
          await callBridge({
            op: 'set_stage',
            shortcode,
            processing_stage: 'failed',
            fail_stage: 'tag',
            fail_reason: (sum.error || 'Local summary generation failed.').slice(0, 220),
            stage: 'tag',
            record_attempt: true,
          });
          break;
        }
        await callBridge({
          op: 'save_summary',
          shortcode,
          summary: sum.summary || '',
          analysis: sum.analysis || {},
          keywords: sum.keywords || [],
          primary_tag: sum.primary_tag ?? null,
          provider: sum.provider || 'transformers.js',
        });
        continue;
      }
    }
  } finally {
    await callBridge({ op: 'release_lease', shortcode }).catch(() => {});
  }
  // Automatically run Stage 2 Resource Discovery using persisted Stage 1 outputs
  void runStage2Discovery(shortcode, { force: false });
}

async function runStage2Discovery(
  shortcode: string,
  options: { force?: boolean } = {}
): Promise<{
  ok: boolean;
  cached?: boolean;
  status: string;
  entities?: number;
  source_pages?: number;
  candidates?: number;
  duration_ms?: number;
  ner_used?: boolean;
  ner_duration_ms?: number;
  warnings?: string[];
  error?: string;
}> {
  if (!shortcode || inFlightDiscovery.has(shortcode)) {
    return { ok: true, status: 'running' };
  }
  inFlightDiscovery.add(shortcode);
  try {
    const inpRes = await callBridge<DiscoveryInput & { resource_discovery_status?: string; resource_discovery_hash?: string | null }>({
      op: 'get_discovery_input',
      shortcode,
    });
    if (!inpRes.ok) {
      return { ok: false, status: 'failed', error: 'Could not load discovery input.' };
    }
    const input = inpRes.data;
    const inputHash = computeDiscoveryInputHash(input);
    const prevStatus = input.resource_discovery_status;
    if (
      !options.force &&
      input.resource_discovery_hash === inputHash &&
      (prevStatus === 'completed' || prevStatus === 'partial')
    ) {
      return { ok: true, cached: true, status: prevStatus };
    }

    await callBridge({
      op: 'set_resource_discovery_status',
      shortcode,
      status: 'running',
      reason: options.force ? 'Manual Stage 2 discovery retry' : 'Automatic Stage 2 discovery',
    });

    const output = await runResourceDiscovery(input);
    console.log(
      `[hikidashi] stage=resource_discovery sc=${shortcode} status=${output.status} ents=${output.entities.length} urls=${output.source_pages.length} cands=${output.candidates.length} ner=${output.ner_used} ner_ms=${output.ner_duration_ms} total_ms=${output.duration_ms}`
    );

    const saved = await callBridge<{ entities?: number; source_pages?: number; candidates?: number }>({
      op: 'save_resource_discovery',
      shortcode,
      status: output.status,
      input_hash: output.input_hash,
      entities: output.entities,
      source_pages: output.source_pages,
      candidates: output.candidates,
      warnings: output.warnings,
    });
    if (!saved.ok) {
      await callBridge({
        op: 'set_resource_discovery_status',
        shortcode,
        status: 'failed',
        reason: 'Failed to persist discovery results in SQLite.',
      });
      return { ok: false, status: 'failed', error: 'Failed to persist discovery results.' };
    }
    return {
      ok: true,
      cached: false,
      status: output.status,
      entities: saved.data.entities ?? output.entities.length,
      source_pages: saved.data.source_pages ?? output.source_pages.length,
      candidates: saved.data.candidates ?? output.candidates.length,
      duration_ms: output.duration_ms,
      ner_used: output.ner_used,
      ner_duration_ms: output.ner_duration_ms,
      warnings: output.warnings,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await callBridge({
      op: 'set_resource_discovery_status',
      shortcode,
      status: 'failed',
      reason: msg.slice(0, 220),
    }).catch(() => {});
    return { ok: false, status: 'failed', error: msg };
  } finally {
    inFlightDiscovery.delete(shortcode);
  }
}

function scheduleBackgroundFetch(shortcode: string): void {
  if (!shortcode || inFlightFetches.has(shortcode)) return;
  inFlightFetches.add(shortcode);
  setImmediate(() => {
    void runNodePipeline(shortcode).finally(() => {
      inFlightFetches.delete(shortcode);
    });
  });
}

function shardOf(shortcode: string): string {
  return (shortcode.slice(0, 2) || '__').toLowerCase();
}

const storage = multer.diskStorage({
  destination: (req, _file, cb) => {
    const sc = String(req.params.shortcode || 'unknown').replace(/[^A-Za-z0-9_-]/g, '');
    const dir = path.join(MEDIA_DIR, shardOf(sc));
    fs.mkdirSync(dir, { recursive: true });
    cb(null, dir);
  },
  filename: (req, file, cb) => {
    const sc = String(req.params.shortcode || 'unknown').replace(/[^A-Za-z0-9_-]/g, '');
    const ext = path.extname(file.originalname || '.mp4').toLowerCase();
    const safeExt = ['.mp4', '.mov', '.webm', '.mkv'].includes(ext) ? ext : '.mp4';
    cb(null, `${sc}${safeExt}`);
  },
});

const upload = multer({
  storage,
  limits: { fileSize: 250 * 1024 * 1024 },
});

const captureUpload = multer({
  dest: CAPTURES_TMP_DIR,
  limits: { fileSize: MAX_CAPTURE_FILE_BYTES },
});

async function start() {
  const app = express();
  app.use(express.json({ limit: '1mb' }));

  // Clean JSON error response for malformed JSON bodies
  app.use((err: Error & { status?: number; type?: string }, _req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (err?.type === 'entity.parse.failed') {
      res.status(400).json({ error: 'Invalid JSON request body.', code: 'invalid_json' });
      return;
    }
    next(err);
  });

  app.get('/api/health', async (_req, res) => {
    const errors: string[] = [];
    const checkedAt = Math.floor(Date.now() / 1000);
    const healthRes = await callBridge<{
      ok?: boolean;
      python?: string;
      sqlite?: {
        ok?: boolean;
        integrity?: string;
        journal_mode?: string;
        db_path?: string;
        db_abs_path?: string;
        size_bytes?: number;
        counts?: Record<string, number>;
      };
      media_storage?: {
        ok?: boolean;
        readable?: boolean;
        writable?: boolean;
        media_dir?: string;
        media_abs_path?: string;
        video_files?: number;
        thumb_files?: number;
        audio_files?: number;
        frame_files?: number;
        orphaned_videos?: string[];
      };
      errors?: string[];
      error?: string;
    }>({ op: 'health' });

    const nerDiag = getDiscoveryDiagnostics();
    const bridgeOk = healthRes.ok;
    if (!bridgeOk) {
      errors.push(String(healthRes.data?.error || 'Python bridge health check failed.'));
    }
    if (Array.isArray(healthRes.data?.errors)) {
      errors.push(...healthRes.data.errors);
    }
    const sqliteOk = Boolean(bridgeOk && healthRes.data?.sqlite?.ok);
    const mediaOk = Boolean(bridgeOk && healthRes.data?.media_storage?.ok);
    const overallOk = bridgeOk && sqliteOk && mediaOk;
    if (overallOk) {
      lastHealthyAt = checkedAt;
    }

    res.status(overallOk ? 200 : 503).json({
      ok: overallOk,
      checked_at: checkedAt,
      last_ok_at: lastHealthyAt,
      backend: {
        ok: true,
        runtime: `Node.js ${process.version}`,
        pid: process.pid,
        uptime_s: Math.round(process.uptime()),
      },
      python_bridge: {
        ok: bridgeOk,
        binary: PYTHON_BIN,
        version: bridgeOk ? healthRes.data?.python || null : null,
        error: bridgeOk ? null : String(healthRes.data?.error || 'Unavailable'),
      },
      sqlite: healthRes.data?.sqlite || { ok: false, integrity: 'unavailable', counts: {} },
      media_storage: healthRes.data?.media_storage || {
        ok: false,
        readable: false,
        writable: false,
        video_files: 0,
        thumb_files: 0,
        audio_files: 0,
        frame_files: 0,
        orphaned_videos: [],
      },
      resource_discovery: {
        ok: nerDiag.transformers_available,
        ner_model: nerDiag.ner_model,
        ner_cached: nerDiag.ner_cached,
        load_error: nerDiag.load_error,
      },
      errors,
    });
  });

  app.post('/api/media/restore', async (_req, res) => {
    const result = await callBridge<{
      ok?: boolean;
      restored?: { shortcode: string }[];
      relinked?: { shortcode: string }[];
      skipped?: string[];
      total_found?: number;
      error?: string;
    }>({ op: 'restore_orphaned_media' });
    if (!result.ok) {
      res.status(httpStatusForBridge(result)).json(result.data);
      return;
    }
    invalidateEnvCache();
    const restoredList = Array.isArray(result.data.restored) ? result.data.restored : [];
    for (const entry of restoredList) {
      if (entry.shortcode) {
        scheduleBackgroundFetch(entry.shortcode);
      }
    }
    res.status(200).json({
      ...result.data,
      queued_for_processing: restoredList.map((r) => r.shortcode),
    });
  });

  app.get('/api/stages', async (_req, res) => {
    const verRes = await callBridge<{ verifications?: Record<string, StageVerificationRecord> }>({
      op: 'get_stage_verifications',
    });
    const map = verRes.ok && verRes.data?.verifications ? verRes.data.verifications : {};
    res.status(200).json(buildStagesView(map));
  });

  app.post('/api/stages/:substageId/verify', async (req, res) => {
    const sid = String(req.params.substageId || '').trim().toUpperCase();
    if (!findSubstage(sid)) {
      res.status(404).json({ error: `Unknown substage: ${sid}`, code: 'not_found' });
      return;
    }
    try {
      const verification = await verifySubstage(sid, {
        mediaDir: MEDIA_DIR,
        dbPath: DB_PATH,
        callBridge,
        getCachedEnv,
      });
      const verRes = await callBridge<{ verifications?: Record<string, StageVerificationRecord> }>({
        op: 'get_stage_verifications',
      });
      const map = verRes.ok && verRes.data?.verifications ? verRes.data.verifications : {};
      res.status(200).json({
        verification,
        ...buildStagesView(map),
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : String(err),
        code: 'verification_error',
      });
    }
  });

  app.get('/api/env', async (req, res) => {
    const refresh = req.query.refresh === 'true';
    const envRes = await getCachedEnv(refresh);
    if (!envRes.ok) {
      res.status(503).json({ error: envRes.error || 'Python bridge unavailable.', code: 'backend_unavailable' });
      return;
    }
    const tools = buildToolDiagnostics(envRes.data);
    const nerDiag = getDiscoveryDiagnostics();
    tools.push({
      id: 'ner',
      name: 'Named Entity Recognition (NER)',
      available: nerDiag.transformers_available,
      version: nerDiag.ner_model,
      provider: 'Node.js Transformers.js ONNX (generic CoNLL-2003)',
      stage: 'Stage 2 entity augmentation (resource_discovery)',
      install_method: 'Reuses @huggingface/transformers (cached locally)',
      health_check: nerDiag.load_error
        ? `Fallback to deterministic only: ${nerDiag.load_error}`
        : nerDiag.ner_cached
          ? `Ready — ${nerDiag.ner_model} cached locally in data/models/transformers`
          : `Ready — ${nerDiag.ner_model} downloads locally on first discovery run`,
      installable_here: true,
    });
    res.status(200).json({
      ...envRes.data,
      tools,
      local_capabilities: getLocalCapabilities(envRes.data),
      discovery: nerDiag,
    });
  });

  app.get('/api/facets', async (_req, res) => {
    const result = await callBridge({ op: 'facets' });
    res.status(httpStatusForBridge(result)).json(result.data);
  });

  app.get('/api/items', async (req, res) => {
    const result = await callBridge({
      op: 'list',
      q: typeof req.query.q === 'string' ? req.query.q : '',
      tag: typeof req.query.tag === 'string' ? req.query.tag : '',
      collection: typeof req.query.collection === 'string' ? req.query.collection : '',
      state: typeof req.query.state === 'string' ? req.query.state : '',
    });
    res.status(httpStatusForBridge(result)).json(result.data);
  });

  app.post('/api/items', async (req, res) => {
    const rawUrl = typeof req.body?.url === 'string' ? req.body.url : '';
    const title = typeof req.body?.title === 'string' ? req.body.title : '';
    const result = await callBridge<{ shortcode?: string; added?: boolean; error?: string; code?: string; item?: Record<string, unknown> }>({
      op: 'add',
      url: rawUrl,
      title,
    });
    if (!result.ok) {
      res.status(httpStatusForBridge(result)).json(result.data);
      return;
    }
    const sc = result.data.shortcode;
    if (result.data.added && sc) {
      scheduleBackgroundFetch(sc);
    }
    res.status(result.data.added ? 201 : 200).json(result.data);
  });

  app.get('/api/items/:shortcode', async (req, res) => {
    const caps = await getCurrentCapabilities();
    const result = await callBridge<Record<string, unknown>>({
      op: 'detail',
      shortcode: req.params.shortcode,
      capabilities: caps,
    });
    if (result.ok && result.data?.env && typeof result.data.env === 'object') {
      const pyEnv = result.data.env as Record<string, unknown>;
      result.data.env = {
        ...pyEnv,
        tools: buildToolDiagnostics(pyEnv),
        local_capabilities: getLocalCapabilities(pyEnv),
      };
    }
    res.status(httpStatusForBridge(result)).json(result.data);
  });

  app.get('/api/items/:shortcode/progress', async (req, res) => {
    const caps = await getCurrentCapabilities();
    const result = await callBridge({
      op: 'progress',
      shortcode: req.params.shortcode,
      capabilities: caps,
    });
    res.status(httpStatusForBridge(result)).json(result.data);
  });

  app.post('/api/items/:shortcode/retry', async (req, res) => {
    const sc = String(req.params.shortcode || '');
    if (!sc) {
      res.status(400).json({ error: 'Missing reel shortcode.', code: 'invalid_input' });
      return;
    }
    if (inFlightFetches.has(sc)) {
      const caps = await getCurrentCapabilities();
      const live = await callBridge({ op: 'detail', shortcode: sc, capabilities: caps });
      res.status(live.ok ? 200 : httpStatusForBridge(live)).json({
        retry_started: false,
        already_running: true,
        message: 'A retry job is already running for this reel.',
        item: live.ok ? live.data : undefined,
      });
      return;
    }

    const caps = await getCurrentCapabilities();
    const enq = await callBridge<{
      retry_started?: boolean;
      already_running?: boolean;
      already_completed?: boolean;
      blocked_dependency?: boolean;
      stage?: string;
      attempt?: number;
      next_action?: string;
      missing_dependency?: string;
      message?: string;
      error?: string;
      code?: string;
      item?: Record<string, unknown>;
    }>({ op: 'retry_enqueue', shortcode: sc, capabilities: caps });

    if (!enq.ok) {
      res.status(httpStatusForBridge(enq)).json(enq.data);
      return;
    }

    if (!enq.data.retry_started) {
      res.status(200).json(enq.data);
      return;
    }

    inFlightFetches.add(sc);
    setImmediate(() => {
      void runNodePipeline(sc).finally(() => {
        inFlightFetches.delete(sc);
      });
    });

    res.status(202).json(enq.data);
  });

  app.post('/api/items/:shortcode/media', upload.single('file'), async (req, res) => {
    if (!req.file) {
      res.status(400).json({ error: 'Select a video file (MP4, MOV, WebM, or MKV).', code: 'invalid_input' });
      return;
    }
    const sc = String(req.params.shortcode || '').replace(/[^A-Za-z0-9_-]/g, '');
    const mediaRel = path.posix.join(shardOf(sc), path.basename(req.file.path));
    const result = await callBridge<Record<string, unknown>>({
      op: 'extract_upload_media',
      shortcode: sc,
      media_rel: mediaRel,
    });
    if (!result.ok) {
      res.status(httpStatusForBridge(result)).json(result.data);
      return;
    }
    // Kick off real local Whisper ASR, Tesseract.js OCR & summary asynchronously
    const caps = await getCurrentCapabilities();
    const enq = await callBridge<{ retry_started?: boolean; item?: Record<string, unknown> }>({
      op: 'retry_enqueue',
      shortcode: sc,
      capabilities: caps,
    });
    if (enq.ok && enq.data.retry_started) {
      scheduleBackgroundFetch(sc);
      res.status(200).json(enq.data.item || result.data);
      return;
    }
    res.status(200).json(result.data);
  });

  app.put('/api/items/:shortcode/meta', async (req, res) => {
    const result = await callBridge({
      op: 'update_meta',
      shortcode: req.params.shortcode,
      caption: typeof req.body?.caption === 'string' ? req.body.caption : null,
      author: typeof req.body?.author === 'string' ? req.body.author.replace(/^@/, '') : null,
      author_name: typeof req.body?.author_name === 'string' ? req.body.author_name : null,
    });
    if (result.ok) {
      void runStage2Discovery(req.params.shortcode, { force: false });
    }
    res.status(httpStatusForBridge(result)).json(result.data);
  });

  // Stage 2: Resource Discovery Intelligence endpoints
  app.get('/api/items/:shortcode/resources', async (req, res) => {
    const result = await callBridge({
      op: 'get_reel_resources',
      shortcode: req.params.shortcode,
    });
    res.status(httpStatusForBridge(result)).json(result.data);
  });

  app.post('/api/items/:shortcode/discover', async (req, res) => {
    const sc = String(req.params.shortcode || '');
    const force = req.query.force === 'true' || Boolean(req.body?.force);
    const out = await runStage2Discovery(sc, { force });
    const latest = await callBridge({ op: 'get_reel_resources', shortcode: sc });
    if (!out.ok) {
      res.status(500).json({ ...out, resources_data: latest.ok ? latest.data : undefined });
      return;
    }
    res.status(200).json({ ...out, ...(latest.ok ? latest.data : {}) });
  });

  app.get('/api/resources', async (req, res) => {
    const result = await callBridge({
      op: 'list_resources',
      q: typeof req.query.q === 'string' ? req.query.q : '',
      category: typeof req.query.category === 'string' ? req.query.category : '',
      verification_status: typeof req.query.verification_status === 'string' ? req.query.verification_status : '',
      sort: typeof req.query.sort === 'string' ? req.query.sort : 'recent',
      include_rejected: req.query.include_rejected === 'true',
    });
    res.status(httpStatusForBridge(result)).json(result.data);
  });

  app.post('/api/resources/merge', async (req, res) => {
    const sourceId = Number(req.body?.source_id);
    const targetId = Number(req.body?.target_id);
    if (!Number.isFinite(sourceId) || !Number.isFinite(targetId)) {
      res.status(400).json({ error: 'Provide numeric source_id and target_id.', code: 'invalid_input' });
      return;
    }
    const result = await callBridge({
      op: 'merge_resources',
      source_id: sourceId,
      target_id: targetId,
    });
    res.status(httpStatusForBridge(result)).json(result.data);
  });

  app.get('/api/resources/:id', async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) {
      res.status(400).json({ error: 'Invalid resource id.', code: 'invalid_input' });
      return;
    }
    const result = await callBridge({ op: 'get_resource_detail', id });
    res.status(httpStatusForBridge(result)).json(result.data);
  });

  app.put('/api/resources/:id', async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) {
      res.status(400).json({ error: 'Invalid resource id.', code: 'invalid_input' });
      return;
    }
    const result = await callBridge({
      op: 'update_resource',
      id,
      name: req.body?.name,
      category: req.body?.category,
      description: req.body?.description,
      notes: req.body?.notes,
      canonical_url: req.body?.canonical_url,
      verification_status: req.body?.verification_status,
    });
    res.status(httpStatusForBridge(result)).json(result.data);
  });

  // Stage 3A: Resource Enrichment endpoint (single canonical resource, cached, retryable)
  app.post('/api/resources/:id/enrich', async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid resource id.', code: 'invalid_input' });
      return;
    }
    if (inFlightEnrichments.has(id)) {
      res.status(409).json({ error: 'Enrichment is already running for this resource.', code: 'already_running' });
      return;
    }
    const force = req.query.force === 'true' || Boolean(req.body?.force);
    inFlightEnrichments.add(id);
    try {
      const detailRes = await callBridge<{
        id?: number;
        name?: string;
        category?: string;
        entity_type?: string;
        domain?: string | null;
        canonical_url?: string | null;
        enrichment?: ResourceEnrichment | null;
        error?: string;
      }>({ op: 'get_resource_detail', id });

      if (!detailRes.ok || !detailRes.data?.id) {
        res.status(httpStatusForBridge(detailRes)).json(detailRes.data);
        return;
      }

      const ent = detailRes.data;
      const result = await enrichResourceMetadata({
        id: Number(ent.id),
        name: String(ent.name || ''),
        category: String(ent.category || 'Other'),
        entity_type: String(ent.entity_type || 'other'),
        domain: ent.domain ?? null,
        canonical_url: ent.canonical_url ?? null,
        previous: ent.enrichment ?? null,
        force,
      });

      if (!result.cached) {
        const saveRes = await callBridge({
          op: 'save_resource_enrichment',
          id: Number(ent.id),
          enrichment: result.enrichment,
          source_page_update: result.source_page_update,
        });
        if (!saveRes.ok) {
          res.status(httpStatusForBridge(saveRes)).json(saveRes.data);
          return;
        }
      }

      const updated = await callBridge({ op: 'get_resource_detail', id: Number(ent.id) });
      res.status(200).json({
        ok: true,
        cached: result.cached,
        enrichment: result.enrichment,
        resource: updated.ok ? updated.data : null,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : String(err),
        code: 'enrichment_error',
      });
    } finally {
      inFlightEnrichments.delete(id);
    }
  });

  app.put('/api/mentions/:id', async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) {
      res.status(400).json({ error: 'Invalid mention id.', code: 'invalid_input' });
      return;
    }
    const result = await callBridge({
      op: 'update_mention_status',
      mention_id: id,
      status: typeof req.body?.status === 'string' ? req.body.status : 'active',
    });
    res.status(httpStatusForBridge(result)).json(result.data);
  });

  app.put('/api/candidates/:id', async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) {
      res.status(400).json({ error: 'Invalid candidate id.', code: 'invalid_input' });
      return;
    }
    const result = await callBridge({
      op: 'update_candidate_status',
      id,
      identification_status: typeof req.body?.identification_status === 'string' ? req.body.identification_status : 'candidate',
    });
    res.status(httpStatusForBridge(result)).json(result.data);
  });

  app.post('/api/items/:shortcode/tags', async (req, res) => {
    const result = await callBridge({
      op: 'add_tag',
      shortcode: req.params.shortcode,
      name: typeof req.body?.name === 'string' ? req.body.name : '',
    });
    res.status(httpStatusForBridge(result)).json(result.data);
  });

  app.delete('/api/items/:shortcode/tags/:name', async (req, res) => {
    const result = await callBridge({
      op: 'remove_tag',
      shortcode: req.params.shortcode,
      name: req.params.name,
    });
    res.status(httpStatusForBridge(result)).json(result.data);
  });

  app.post('/api/items/:shortcode/collections', async (req, res) => {
    const result = await callBridge({
      op: 'add_collection',
      shortcode: req.params.shortcode,
      name: typeof req.body?.name === 'string' ? req.body.name : '',
    });
    res.status(httpStatusForBridge(result)).json(result.data);
  });

  app.delete('/api/items/:shortcode/collections/:name', async (req, res) => {
    const result = await callBridge({
      op: 'remove_collection',
      shortcode: req.params.shortcode,
      name: req.params.name,
    });
    res.status(httpStatusForBridge(result)).json(result.data);
  });

  app.delete('/api/items/:shortcode', async (req, res) => {
    const result = await callBridge({ op: 'delete', shortcode: req.params.shortcode });
    res.status(httpStatusForBridge(result)).json(result.data);
  });

  // Stage 1A: Universal Input Capture routes (no classification or extraction performed here)
  app.get('/api/captures', async (req, res) => {
    const result = await callBridge({
      op: 'list_captures',
      input_kind: typeof req.query.input_kind === 'string' ? req.query.input_kind : '',
      status: typeof req.query.status === 'string' ? req.query.status : '',
      q: typeof req.query.q === 'string' ? req.query.q : '',
    });
    res.status(httpStatusForBridge(result)).json(result.data);
  });

  app.get('/api/captures/:id', async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid capture id.', code: 'invalid_input' });
      return;
    }
    const result = await callBridge({ op: 'get_capture', id });
    res.status(httpStatusForBridge(result)).json(result.data);
  });

  app.get('/api/captures/:id/file', async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid capture id.', code: 'invalid_input' });
      return;
    }
    const result = await callBridge<{
      capture?: {
        input_kind?: string;
        stored_filename?: string | null;
        original_filename?: string | null;
        mime_type?: string | null;
      };
      error?: string;
    }>({ op: 'get_capture', id });
    if (!result.ok || !result.data.capture) {
      res.status(httpStatusForBridge(result)).json(result.data);
      return;
    }
    const cap = result.data.capture;
    if (cap.input_kind !== 'file' || !cap.stored_filename) {
      res.status(404).json({ error: 'This capture has no stored file.', code: 'not_found' });
      return;
    }
    const safePath = resolveConfinedCapturePath(CAPTURES_DIR, cap.stored_filename);
    if (!safePath || !fs.existsSync(safePath)) {
      res.status(404).json({ error: 'Captured file is missing from storage.', code: 'not_found' });
      return;
    }
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.download(safePath, cap.original_filename || cap.stored_filename);
  });

  app.post('/api/captures/url', async (req, res) => {
    const check = validateCaptureUrl(req.body?.url);
    if (!check.ok) {
      res.status(400).json({ error: check.error, code: check.code });
      return;
    }
    const title = validateOptionalText(req.body?.title, 200);
    const notes = validateOptionalText(req.body?.notes, 2000);
    const captureSource =
      req.body?.capture_source === 'share_target' || req.body?.capture_source === 'api'
        ? req.body.capture_source
        : 'web_form';
    const linkInstagram = req.body?.link_instagram !== false;

    // Optional backward-compatibility bridge into the existing Instagram pipeline
    // (does not perform general source classification — only checks existing Hikidashi extractor).
    let linkedShortcode: string | null = null;
    let instagramAdded = false;
    if (linkInstagram) {
      const igCheck = await callBridge<{ shortcode?: string | null }>({
        op: 'check_instagram_shortcode',
        url: check.original_url,
      });
      if (igCheck.ok && igCheck.data.shortcode) {
        const addRes = await callBridge<{ shortcode?: string; added?: boolean }>({
          op: 'add',
          url: check.original_url,
          title: title || '',
        });
        if (addRes.ok && addRes.data.shortcode) {
          linkedShortcode = addRes.data.shortcode;
          instagramAdded = Boolean(addRes.data.added);
          if (instagramAdded) {
            scheduleBackgroundFetch(linkedShortcode);
          }
        }
      }
    }

    const saved = await callBridge<{
      ok?: boolean;
      added?: boolean;
      duplicate?: boolean;
      capture?: Record<string, unknown>;
      error?: string;
    }>({
      op: 'create_capture',
      capture_key: check.capture_key,
      input_kind: 'url',
      original_url: check.original_url,
      title,
      notes,
      capture_source: captureSource,
      status: linkedShortcode ? 'linked_instagram' : 'captured',
      linked_shortcode: linkedShortcode,
    });
    if (!saved.ok) {
      res.status(httpStatusForBridge(saved)).json(saved.data);
      return;
    }
    res.status(saved.data.added ? 201 : 200).json({
      ...saved.data,
      instagram_linked: Boolean(linkedShortcode),
      instagram_added: instagramAdded,
    });
  });

  app.post('/api/captures/file', (req, res) => {
    captureUpload.single('file')(req, res, async (uploadErr: unknown) => {
      if (uploadErr) {
        const msg =
          uploadErr instanceof multer.MulterError && uploadErr.code === 'LIMIT_FILE_SIZE'
            ? `File exceeds the ${Math.round(MAX_CAPTURE_FILE_BYTES / (1024 * 1024))} MB capture limit.`
            : uploadErr instanceof Error
              ? uploadErr.message
              : 'File upload failed.';
        res.status(400).json({ error: msg, code: 'upload_error' });
        return;
      }
      if (!req.file) {
        res.status(400).json({ error: 'Select a file to upload.', code: 'empty_file' });
        return;
      }

      const tmpPath = req.file.path;
      const cleanupTmp = () => {
        try {
          if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
        } catch {
          // ignore cleanup failure
        }
      };

      try {
        const meta = validateCaptureFileMeta(req.file.originalname, req.file.mimetype, req.file.size);
        if (!meta.ok) {
          cleanupTmp();
          res.status(400).json({ error: meta.error, code: meta.code });
          return;
        }

        const sha256 = await computeFileSha256(tmpPath);
        const captureKey = `file:${sha256}`;
        const storedFilename = generateStoredFilename(meta.ext);
        const destPath = resolveConfinedCapturePath(CAPTURES_DIR, storedFilename);
        if (!destPath) {
          cleanupTmp();
          res.status(500).json({ error: 'Could not determine safe capture storage path.', code: 'storage_error' });
          return;
        }

        const title = validateOptionalText(req.body?.title, 200);
        const notes = validateOptionalText(req.body?.notes, 2000);
        const captureSource = req.body?.capture_source === 'api' ? 'api' : 'web_form';

        // Persist record first via SHA-256 capture_key dedupe before placing permanent file
        const saved = await callBridge<{
          ok?: boolean;
          added?: boolean;
          duplicate?: boolean;
          capture?: { stored_filename?: string | null };
          error?: string;
        }>({
          op: 'create_capture',
          capture_key: captureKey,
          input_kind: 'file',
          original_filename: meta.displayName,
          stored_filename: storedFilename,
          storage_rel_path: storedFilename,
          mime_type: meta.mime,
          file_ext: meta.ext,
          file_size_bytes: req.file.size,
          file_sha256: sha256,
          title,
          notes,
          capture_source: captureSource,
          status: 'captured',
        });

        if (!saved.ok) {
          cleanupTmp();
          res.status(httpStatusForBridge(saved)).json(saved.data);
          return;
        }

        if (saved.data.duplicate) {
          cleanupTmp();
          res.status(200).json(saved.data);
          return;
        }

        fs.mkdirSync(CAPTURES_DIR, { recursive: true });
        try {
          fs.renameSync(tmpPath, destPath);
        } catch {
          fs.copyFileSync(tmpPath, destPath);
          cleanupTmp();
        }

        res.status(201).json(saved.data);
      } catch (err) {
        cleanupTmp();
        res.status(500).json({
          error: err instanceof Error ? err.message : String(err),
          code: 'capture_error',
        });
      }
    });
  });

  app.put('/api/captures/:id', async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid capture id.', code: 'invalid_input' });
      return;
    }
    const payload: Record<string, unknown> = { op: 'update_capture_meta', id };
    if (req.body && Object.prototype.hasOwnProperty.call(req.body, 'title')) {
      payload.title = validateOptionalText(req.body.title, 200);
    }
    if (req.body && Object.prototype.hasOwnProperty.call(req.body, 'notes')) {
      payload.notes = validateOptionalText(req.body.notes, 2000);
    }
    const result = await callBridge(payload);
    res.status(httpStatusForBridge(result)).json(result.data);
  });

  // Stage 1B: Source Identification & Normalization routes (deterministic, zero network scraping)
  app.get('/api/sources', async (req, res) => {
    const result = await callBridge({
      op: 'list_sources',
      source_type: typeof req.query.source_type === 'string' ? req.query.source_type : '',
      platform: typeof req.query.platform === 'string' ? req.query.platform : '',
      support_status: typeof req.query.support_status === 'string' ? req.query.support_status : '',
      q: typeof req.query.q === 'string' ? req.query.q : '',
    });
    res.status(httpStatusForBridge(result)).json(result.data);
  });

  app.post('/api/sources/preview', (req, res) => {
    const classified = classifyUrlInput(req.body?.url);
    if (!classified.ok) {
      res.status(400).json({ ok: false, error: classified.error, code: classified.code });
      return;
    }
    res.json({ ok: true, result: classified.result });
  });

  app.post('/api/sources/classify-pending', async (req, res) => {
    const force = Boolean(req.body?.force);
    const pendingRes = await callBridge<{ ok?: boolean; captures?: CaptureLike[]; error?: string }>({
      op: 'list_unclassified_captures',
      force,
    });
    if (!pendingRes.ok) {
      res.status(httpStatusForBridge(pendingRes)).json(pendingRes.data);
      return;
    }
    const list = pendingRes.data.captures || [];
    let classifiedCount = 0;
    let createdCount = 0;
    let updatedCount = 0;
    const errors: { capture_id: number; error: string }[] = [];
    const results: Record<string, unknown>[] = [];

    for (const cap of list) {
      const outcome = classifyCaptureRecord(cap);
      if (!outcome.ok) {
        errors.push({ capture_id: cap.id, error: outcome.error });
        continue;
      }
      const saveRes = await callBridge<{
        ok?: boolean;
        created?: boolean;
        source?: Record<string, unknown>;
        error?: string;
      }>({
        op: 'upsert_source',
        capture_id: cap.id,
        ...outcome.result,
        linked_shortcode: cap.linked_shortcode || null,
      });
      if (!saveRes.ok) {
        errors.push({ capture_id: cap.id, error: saveRes.data.error || 'Failed to save source record.' });
        continue;
      }
      classifiedCount += 1;
      if (saveRes.data.created) createdCount += 1;
      else updatedCount += 1;
      if (saveRes.data.source) results.push(saveRes.data.source);
    }

    res.json({
      ok: errors.length === 0,
      scanned: list.length,
      classified: classifiedCount,
      created: createdCount,
      updated: updatedCount,
      errors,
      sources: results,
    });
  });

  app.post('/api/sources/:captureId/classify', async (req, res) => {
    const captureId = Number(req.params.captureId);
    if (!Number.isInteger(captureId) || captureId <= 0) {
      res.status(400).json({ error: 'Invalid capture id.', code: 'invalid_input' });
      return;
    }
    const capRes = await callBridge<{ capture?: CaptureLike; error?: string }>({
      op: 'get_capture',
      id: captureId,
    });
    if (!capRes.ok || !capRes.data.capture) {
      res.status(httpStatusForBridge(capRes)).json(capRes.data);
      return;
    }
    const outcome = classifyCaptureRecord(capRes.data.capture);
    if (!outcome.ok) {
      res.status(400).json({ ok: false, error: outcome.error, code: outcome.code });
      return;
    }
    const saveRes = await callBridge({
      op: 'upsert_source',
      capture_id: captureId,
      ...outcome.result,
      linked_shortcode: capRes.data.capture.linked_shortcode || null,
    });
    res.status(httpStatusForBridge(saveRes)).json(saveRes.data);
  });

  app.get('/api/sources/:id', async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid source id.', code: 'invalid_input' });
      return;
    }
    const result = await callBridge({ op: 'get_source', id });
    res.status(httpStatusForBridge(result)).json(result.data);
  });

  // Stage 1C: Universal Metadata Extraction routes (with provenance, 24h caching & safe failure handling)
  app.get('/api/metadata', async (req, res) => {
    const result = await callBridge({
      op: 'list_source_metadata',
      status: typeof req.query.status === 'string' ? req.query.status : '',
      provider: typeof req.query.provider === 'string' ? req.query.provider : '',
      platform: typeof req.query.platform === 'string' ? req.query.platform : '',
      source_type: typeof req.query.source_type === 'string' ? req.query.source_type : '',
      q: typeof req.query.q === 'string' ? req.query.q : '',
    });
    res.status(httpStatusForBridge(result)).json(result.data);
  });

  app.post('/api/metadata/extract-pending', async (req, res) => {
    const force = Boolean(req.body?.force);
    const mode = req.body?.mode === 'all' || force ? 'all' : req.body?.mode === 'failed' ? 'failed' : 'pending';
    const listRes = await callBridge<{
      ok?: boolean;
      items?: { source: SourceForMetadata; previous: Partial<MetadataPayload> | null }[];
      error?: string;
    }>({ op: 'list_sources_for_metadata', mode });
    if (!listRes.ok) {
      res.status(httpStatusForBridge(listRes)).json(listRes.data);
      return;
    }

    const entries = listRes.data.items || [];
    let extractedCount = 0;
    let cachedCount = 0;
    let failedCount = 0;
    const errors: { source_id: number; error: string }[] = [];
    const results: Record<string, unknown>[] = [];

    for (const entry of entries) {
      const outcome = await extractSourceMetadata(entry.source, {
        capturesDir: CAPTURES_DIR,
        previous: entry.previous,
        force,
      });
      if (outcome.cached) {
        cachedCount += 1;
        continue;
      }
      const saveRes = await callBridge<{
        ok?: boolean;
        metadata?: Record<string, unknown>;
        error?: string;
      }>({
        op: 'upsert_source_metadata',
        source_id: entry.source.id,
        ...outcome.metadata,
      });
      if (!saveRes.ok) {
        failedCount += 1;
        errors.push({ source_id: entry.source.id, error: saveRes.data.error || 'Failed to save metadata.' });
        continue;
      }
      if (outcome.metadata.status === 'failed') failedCount += 1;
      else extractedCount += 1;
      if (saveRes.data.metadata) results.push(saveRes.data.metadata);
    }

    res.json({
      ok: true,
      mode,
      scanned: entries.length,
      extracted: extractedCount,
      cached: cachedCount,
      failed_or_unavailable: failedCount,
      errors,
      items: results,
    });
  });

  app.post('/api/metadata/:sourceId/extract', async (req, res) => {
    const sourceId = Number(req.params.sourceId);
    if (!Number.isInteger(sourceId) || sourceId <= 0) {
      res.status(400).json({ error: 'Invalid source id.', code: 'invalid_input' });
      return;
    }
    const force = Boolean(req.body?.force);
    const srcRes = await callBridge<{
      ok?: boolean;
      source?: SourceForMetadata;
      previous?: Partial<MetadataPayload> | null;
      error?: string;
    }>({ op: 'get_source_for_metadata', source_id: sourceId });
    if (!srcRes.ok || !srcRes.data.source) {
      res.status(httpStatusForBridge(srcRes)).json(srcRes.data);
      return;
    }

    const outcome = await extractSourceMetadata(srcRes.data.source, {
      capturesDir: CAPTURES_DIR,
      previous: srcRes.data.previous || null,
      force,
    });

    if (outcome.cached) {
      const existing = await callBridge({ op: 'get_source_metadata', source_id: sourceId });
      res.json({ ...existing.data, cached: true });
      return;
    }

    const saveRes = await callBridge({
      op: 'upsert_source_metadata',
      source_id: sourceId,
      ...outcome.metadata,
    });
    res.status(httpStatusForBridge(saveRes)).json({ ...saveRes.data, cached: false });
  });

  app.get('/api/metadata/:sourceId', async (req, res) => {
    const sourceId = Number(req.params.sourceId);
    if (!Number.isInteger(sourceId) || sourceId <= 0) {
      res.status(400).json({ error: 'Invalid source id.', code: 'invalid_input' });
      return;
    }
    const result = await callBridge({ op: 'get_source_metadata', source_id: sourceId });
    res.status(httpStatusForBridge(result)).json(result.data);
  });

  // Stage 1D: Video & Audio Intelligence (Media Lab) routes
  app.get('/api/media-lab', async (req, res) => {
    const refreshDiag = req.query.refresh === 'true';
    const [listRes, diagnostics] = await Promise.all([
      callBridge({
        op: 'list_media_analysis',
        status: typeof req.query.status === 'string' ? req.query.status : '',
        acquisition_method: typeof req.query.acquisition_method === 'string' ? req.query.acquisition_method : '',
        platform: typeof req.query.platform === 'string' ? req.query.platform : '',
        q: typeof req.query.q === 'string' ? req.query.q : '',
      }),
      getMediaLabDiagnostics(MEDIA_LAB_DIR, refreshDiag),
    ]);
    if (!listRes.ok) {
      res.status(httpStatusForBridge(listRes)).json(listRes.data);
      return;
    }
    res.json({ ...listRes.data, diagnostics });
  });

  app.get('/api/media-lab/eligible', async (_req, res) => {
    const result = await callBridge<{
      ok?: boolean;
      items?: { source: SourceForMediaLab; previous: PreviousMediaAnalysis | null }[];
      error?: string;
    }>({ op: 'list_sources_for_media_lab', mode: 'eligible' });
    if (!result.ok) {
      res.status(httpStatusForBridge(result)).json(result.data);
      return;
    }
    const items = (result.data.items || []).map((entry) => ({
      source: entry.source,
      status: entry.previous?.status ?? 'pending',
      acquisition_method: entry.previous?.acquisition_method ?? null,
      asr_status: entry.previous?.asr_status ?? null,
      has_audio_wav: Boolean(entry.previous?.audio_rel_path),
      processed_at: entry.previous?.processed_at ?? null,
      last_error: entry.previous?.last_error ?? null,
    }));
    res.json({ ok: true, items, total: items.length });
  });

  app.post('/api/media-lab/process-pending', async (req, res) => {
    const force = Boolean(req.body?.force);
    const mode = req.body?.mode === 'eligible' || force ? 'eligible' : 'pending';
    const listRes = await callBridge<{
      ok?: boolean;
      items?: { source: SourceForMediaLab; previous: PreviousMediaAnalysis | null }[];
      error?: string;
    }>({ op: 'list_sources_for_media_lab', mode });
    if (!listRes.ok) {
      res.status(httpStatusForBridge(listRes)).json(listRes.data);
      return;
    }

    const entries = listRes.data.items || [];
    let completed = 0;
    let partial = 0;
    let unavailable = 0;
    let failed = 0;
    let skippedBusy = 0;
    const items: Record<string, unknown>[] = [];

    for (const entry of entries) {
      if (inFlightMediaLab.has(entry.source.id)) {
        skippedBusy += 1;
        continue;
      }
      inFlightMediaLab.add(entry.source.id);
      try {
        const outcome = await processMediaIntelligence(entry.source, {
          capturesDir: CAPTURES_DIR,
          mediaDir: MEDIA_DIR,
          mediaLabDir: MEDIA_LAB_DIR,
          previous: entry.previous,
          force,
        });
        const saveRes = await callBridge<{ ok?: boolean; item?: Record<string, unknown> }>({
          op: 'upsert_media_analysis',
          source_id: entry.source.id,
          ...outcome,
        });
        if (saveRes.ok && saveRes.data.item) items.push(saveRes.data.item);
        if (outcome.status === 'completed') completed += 1;
        else if (outcome.status === 'partial') partial += 1;
        else if (outcome.status === 'unavailable') unavailable += 1;
        else failed += 1;
      } finally {
        inFlightMediaLab.delete(entry.source.id);
      }
    }

    res.json({
      ok: true,
      mode,
      scanned: entries.length,
      completed,
      partial,
      unavailable,
      failed,
      skipped_busy: skippedBusy,
      items,
    });
  });

  app.post('/api/media-lab/:sourceId/process', async (req, res) => {
    const sourceId = Number(req.params.sourceId);
    if (!Number.isInteger(sourceId) || sourceId <= 0) {
      res.status(400).json({ error: 'Invalid source id.', code: 'invalid_input' });
      return;
    }
    if (inFlightMediaLab.has(sourceId)) {
      res.status(409).json({ error: 'Media analysis is already running for this source.', code: 'already_running' });
      return;
    }
    const srcRes = await callBridge<{
      ok?: boolean;
      source?: SourceForMediaLab;
      previous?: PreviousMediaAnalysis | null;
      error?: string;
    }>({ op: 'get_source_for_media_lab', source_id: sourceId });
    if (!srcRes.ok || !srcRes.data.source) {
      res.status(httpStatusForBridge(srcRes)).json(srcRes.data);
      return;
    }

    inFlightMediaLab.add(sourceId);
    try {
      const outcome = await processMediaIntelligence(srcRes.data.source, {
        capturesDir: CAPTURES_DIR,
        mediaDir: MEDIA_DIR,
        mediaLabDir: MEDIA_LAB_DIR,
        previous: srcRes.data.previous || null,
        force: Boolean(req.body?.force),
      });
      const saveRes = await callBridge({
        op: 'upsert_media_analysis',
        source_id: sourceId,
        ...outcome,
      });
      res.status(httpStatusForBridge(saveRes)).json(saveRes.data);
    } finally {
      inFlightMediaLab.delete(sourceId);
    }
  });

  app.get('/api/media-lab/:sourceId/audio', async (req, res) => {
    const sourceId = Number(req.params.sourceId);
    if (!Number.isInteger(sourceId) || sourceId <= 0) {
      res.status(400).json({ error: 'Invalid source id.', code: 'invalid_input' });
      return;
    }
    const result = await callBridge<{ ok?: boolean; item?: { audio_rel_path?: string | null }; error?: string }>({
      op: 'get_media_analysis',
      source_id: sourceId,
    });
    if (!result.ok || !result.data.item) {
      res.status(httpStatusForBridge(result)).json(result.data);
      return;
    }
    const rel = result.data.item.audio_rel_path;
    if (!rel) {
      res.status(404).json({ error: 'No extracted audio WAV available for this source.', code: 'not_found' });
      return;
    }
    const absPath = resolveConfinedMediaLabPath(MEDIA_LAB_DIR, rel);
    if (!absPath || !fs.existsSync(absPath)) {
      res.status(404).json({ error: 'Extracted audio file is missing from storage.', code: 'not_found' });
      return;
    }
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Type', 'audio/wav');
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(absPath);
  });

  app.get('/api/media-lab/:sourceId', async (req, res) => {
    const sourceId = Number(req.params.sourceId);
    if (!Number.isInteger(sourceId) || sourceId <= 0) {
      res.status(400).json({ error: 'Invalid source id.', code: 'invalid_input' });
      return;
    }
    const result = await callBridge({ op: 'get_media_analysis', source_id: sourceId });
    res.status(httpStatusForBridge(result)).json(result.data);
  });

  // Never let unknown /api/* paths fall through to the Vite SPA HTML fallback
  app.use('/api', (req, res) => {
    res.status(404).json({
      error: `API endpoint not found: ${req.method} ${req.originalUrl}`,
      code: 'api_not_found',
    });
  });

  app.use('/media', express.static(MEDIA_DIR, { fallthrough: true, dotfiles: 'deny' }));

  const isProd = process.env.NODE_ENV === 'production' && fs.existsSync(path.join(ROOT, 'dist', 'index.html'));
  if (isProd) {
    const distDir = path.join(ROOT, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
        ws: false,
      },
      appType: 'spa',
    });
    // Vite 8's injected /@vite/client still attempts a WebSocket connection to
    // port 24678 in middlewareMode even when hmr: false and ws: false are set.
    // Serve a compatible client stub with style injection and no-op HMR APIs.
    app.get('/@vite/client', (_req, res) => {
      res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache');
      res.send(`const sheetsMap = new Map();
const linkSheetsMap = new Map();
if ("document" in globalThis) {
  document.querySelectorAll("style[data-vite-dev-id]").forEach((el) => {
    sheetsMap.set(el.getAttribute("data-vite-dev-id"), el);
  });
  document.querySelectorAll('link[rel="stylesheet"][data-vite-dev-id]').forEach((el) => {
    linkSheetsMap.set(el.getAttribute("data-vite-dev-id"), el);
  });
}
let lastInsertedStyle;
const cspNonce = "document" in globalThis ? document.querySelector("meta[property=csp-nonce]")?.nonce : undefined;
export function updateStyle(id, content) {
  if (linkSheetsMap.has(id)) return;
  let style = sheetsMap.get(id);
  if (!style) {
    style = document.createElement("style");
    style.setAttribute("type", "text/css");
    style.setAttribute("data-vite-dev-id", id);
    style.textContent = content;
    if (cspNonce) style.setAttribute("nonce", cspNonce);
    if (!lastInsertedStyle) {
      document.head.appendChild(style);
      setTimeout(() => { lastInsertedStyle = undefined; }, 0);
    } else {
      lastInsertedStyle.insertAdjacentElement("afterend", style);
    }
    lastInsertedStyle = style;
  } else if (style.textContent !== content) {
    style.textContent = content;
  }
  sheetsMap.set(id, style);
}
export function removeStyle(id) {
  if (linkSheetsMap.has(id)) {
    document.querySelectorAll(\`link[rel="stylesheet"][data-vite-dev-id="\${CSS.escape(id)}"]\`).forEach((el) => el.remove());
    linkSheetsMap.delete(id);
  }
  const style = sheetsMap.get(id);
  if (style) {
    document.head.removeChild(style);
    sheetsMap.delete(id);
  }
}
export function injectQuery(url, queryToInject) {
  if (url[0] !== "." && url[0] !== "/") return url;
  const pathname = url.replace(/[?#].*$/, "");
  const { search, hash } = new URL(url, "http://vite.dev");
  return \`\${pathname}?\${queryToInject}\${search ? "&" + search.slice(1) : ""}\${hash || ""}\`;
}
const noop = () => {};
export function createHotContext() {
  return {
    data: {},
    accept: noop,
    acceptExports: noop,
    dispose: noop,
    prune: noop,
    decline: noop,
    invalidate: noop,
    on: noop,
    off: noop,
    send: noop,
  };
}
const BaseEl = "HTMLElement" in globalThis ? globalThis.HTMLElement : class {};
export class ErrorOverlay extends BaseEl {}
`);
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Hikidashi listening on http://localhost:${PORT} (DB: ${DB_PATH}, Python: ${PYTHON_BIN})`);
  });
}

void start();
