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
  validatePublicTargetUrl,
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
  deleteAttachmentFile,
  deleteSavedMediaItem,
  downloadManualMediaItem,
  getMediaLabDiagnostics,
  getSavedMediaItems,
  processMediaIntelligence,
  readSavedMediaManifest,
  resolveConfinedMediaLabPath,
  writeSavedMediaManifest,
  type ManualMediaType,
  type PreviousMediaAnalysis,
  type SourceForMediaLab,
} from './server-media-lab.ts';
import {
  retryMissingUniversalAttachments,
  runUniversalMediaExtraction,
  type UniversalExtractionBudgets,
  type UniversalMediaResult,
} from './server-media-adapters.ts';
import { getCloudFallbackStatus, runCloudFallbackChain } from './server-cloud-fallback.ts';
import {
  getVisualLabDiagnostics,
  processVisualIntelligence,
  resolveConfinedVisualLabPath,
  type PreviousVisualAnalysis,
  type SourceForVisualLab,
} from './server-visual-lab.ts';
import {
  extractWebOrSocialContent,
  runTrafilaturaViaBridge,
  type PreviousWebExtraction,
  type SourceForWebLab,
} from './server-web-extractor.ts';
import {
  extractRepoOrDocument,
  type PreviousRepoDocExtraction,
  type SourceForRepoDocLab,
} from './server-repo-doc-extractor.ts';
import {
  analyzeContentUnderstanding,
  getUnderstandingDiagnostics,
  type PreviousUnderstanding,
  type SourceSignalsBundle,
} from './server-content-understanding.ts';
import {
  PIPELINE_STAGES,
  STAGE_DEF_MAP,
  cancelPipelineRun,
  recoverStaleRuns,
  retryPipelineRun,
  runUnifiedPipeline,
  type PipelineDeps,
  type PipelineStage,
} from './server-pipeline.ts';
import {
  ObservatoryAuditSchema,
  ObservatoryInjectSchema,
  ObservatoryStatusActionSchema,
  STAGE1_FALLBACK_STRATEGIES,
  checkResourceBudget,
  getActiveRuntimeState,
  getFallbackBufferSnapshot,
  reclassifyExistingStage1Events,
  recordStage1Error,
  recordStage1Recovery,
  runStage1ErrorInjectionSuite,
  type Stage1Code,
  type Stage1ErrorRecord,
} from './server-error-engine.ts';
import {
  getExplicitDiscoveryDiagnostics,
  runExplicitResourceDiscovery,
  type DiscoverySignalBundle,
  type PreviousExplicitDiscovery,
} from './server-explicit-discovery.ts';
import {
  getEntityRecognitionDiagnostics,
  runEntityRecognition,
  type EntityRecognitionBundle,
  type PreviousEntityRun,
} from './server-entity-recognition.ts';
import {
  getImplicitDiscoveryDiagnostics,
  runImplicitDiscovery,
  type ImplicitDiscoveryBundle,
  type PreviousImplicitRun,
} from './server-implicit-discovery.ts';
import {
  getClassificationDiagnostics,
  runResourceClassification,
  type ClassificationSourceBundle,
  type PreviousClassificationRun,
} from './server-resource-classification.ts';
import {
  buildCentralRegistry,
  getRegistryDiagnostics,
  type RegistrySyncInputs,
} from './server-resource-registry.ts';
import {
  buildEvidenceMapping,
  getEvidenceDiagnostics,
  type EvidenceSyncInputs,
} from './server-evidence-mapping.ts';
import {
  AddAliasSchema,
  ArchiveResourceSchema,
  BulkActionSchema,
  CreateResourceSchema,
  DeleteResourceSchema,
  EnrichApplySchema,
  ImportResourcesSchema,
  MaintenanceActionSchema,
  MergeResourcesSchema,
  UpdateResourceSchema,
  buildManualRegistryKey,
  computeChecksum,
  computeJsonPatch,
  findFuzzyDuplicateMatches,
  generateBatchId,
  getManagementDiagnostics,
  normalizeSafeUrl,
  previewPublicApiEnrichment,
  resourcesToSafeCsv,
} from './server-resource-management.ts';
import {
  ADOPTED_RESEARCH_DEPENDENCIES,
  ApplyEnrichmentSchema,
  EnrichBatchSchema,
  EnrichSingleSchema,
  InspectBatchSchema,
  InspectWebsiteSchema,
  enrichCentralResource,
  inspectWebsite,
  normalizeCacheKeyUrl,
  runStage3AVerificationChecks,
  runStage3BVerificationChecks,
  type CentralResourceForEnrich,
  type Stage3AEnrichmentRecord,
  type WebsiteInspectionRecord,
} from './server-research-lab.ts';
import {
  ADOPTED_BATCH_3B_DEPENDENCIES,
  AnalyzeRepoSchema,
  ResearchResourceSchema,
  analyzeRepository,
  parseRepositoryTarget,
  researchResource,
  runStage3CVerificationChecks,
  runStage3DVerificationChecks,
  type RepoIntelligenceRecord,
  type ResourceResearchRecord,
  type VaultContextSnapshot,
} from './server-repo-research.ts';
import crypto from 'node:crypto';
import {
  ADOPTED_BATCH_3C_DEPENDENCIES,
  CustomClaimSchema,
  ExtractClaimsRequestSchema,
  VerifyClaimRequestSchema,
  buildEvidenceCorpus,
  buildMiniSearchIndex,
  classifyClaimTypeAndSlot,
  computeCorpusSignature,
  deriveIndependenceGroup,
  detectPolarity,
  extractClaimsFromCorpus,
  normalizeSafeUrl as normalizeSafeClaimUrl,
  normalizeText as normalizeClaimText,
  runStage3EVerificationChecks,
  verifyClaimAgainstCorpus,
  type ClaimRecord,
  type VaultCorpusRaw,
} from './server-claim-verification.ts';
import {
  ADOPTED_BATCH_3D_DEPENDENCIES,
  CADENCE_TO_CRON,
  PatchScheduleSchema,
  ResolveConflictSchema,
  UpsertScheduleSchema,
  buildCitationsFromVault,
  buildConflictItems,
  buildNormalizedTargetSnapshots,
  computeTrustAssessments,
  formatCitationsExport,
  runStage3FVerificationChecks,
  runStage3GVerificationChecks,
  validateAndComputeNextRun,
  validateSafePublicScheduleUrl,
  type HistoryRawInput,
  type TrustCorpusRaw,
} from './server-trust-history.ts';
import {
  ADOPTED_BATCH_4A_DEPENDENCIES,
  BuildRelationshipsSchema,
  CreateManualRelationshipSchema,
  PatchRelationshipSchema,
  buildRelationshipDrafts,
  computeGraphSummary,
  findShortestPathAndNeighborhood,
  runStage4AVerificationChecks,
  runStage4BVerificationChecks,
  runStage4CVerificationChecks,
  type PersistedRelationship,
  type RawCorpus,
  type RelVerificationStats,
} from './server-relationships.ts';
import {
  ADOPTED_BATCH_4B_DEPENDENCIES,
  CompareSimilaritySchema,
  ComputeSimilaritySchema,
  DiscoverRelationshipsSchema,
  IndexEmbeddingsSchema,
  MutateCandidateSchema,
  SemanticSearchSchema,
  buildCorpusEmbeddingDocuments,
  buildKnowledgeGraphSnapshot,
  compareHybridSimilarity,
  computeHybridSimilarityPairs,
  discoverCandidateRelationships,
  exploreKnowledgeGraph,
  generateEmbeddingItemsForDocs,
  getStage4EmbeddingDiagnostics,
  runStage4DVerificationChecks,
  runStage4EVerificationChecks,
  runStage4FVerificationChecks,
  runStage4GVerificationChecks,
  runStage4HVerificationChecks,
  searchEmbeddingsByQuery,
  type DiscoveredCandidateRecord,
  type HybridPairRecord,
  type KnowledgeGraphSnapshotData,
  type Stage4BStats,
  type StoredEmbeddingRecord,
} from './server-stage4-semantic.ts';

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
const VISUAL_LAB_DIR = path.resolve(path.join(path.dirname(DB_PATH), 'visual_lab'));
const PORT = Number(process.env.PORT || 3000);

fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
fs.mkdirSync(MEDIA_DIR, { recursive: true });
fs.mkdirSync(CAPTURES_TMP_DIR, { recursive: true });
fs.mkdirSync(MEDIA_LAB_DIR, { recursive: true });
fs.mkdirSync(VISUAL_LAB_DIR, { recursive: true });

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
const inFlightVisualLab = new Set<number>();
const inFlightWebLab = new Set<number>();
const inFlightRepoDocLab = new Set<number>();
const inFlightUnderstandingLab = new Set<number>();
const inFlightPipelineCaptures = new Set<number>();
const queuedPipelineCaptures = new Set<number>();
const inFlightDiscoveryLab = new Set<number>();
const inFlightEntityLab = new Set<number>();
const inFlightImplicitLab = new Set<number>();
const inFlightClassificationLab = new Set<number>();
let inFlightRegistrySync = false;
let inFlightEvidenceSync = false;

interface BridgeResult<T = Record<string, unknown>> {
  ok: boolean;
  code: number;
  data: T;
}

function httpStatusForBridge(result: BridgeResult): number {
  if (result.ok) return 200;
  if (result.code === 2) return 400;
  if (result.code === 3) return 409;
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

  // Clean JSON error response for malformed JSON bodies (logged safely to Stage 1 Error Observatory)
  app.use((err: Error & { status?: number; type?: string }, req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (err?.type === 'entity.parse.failed') {
      void recordStage1Error(callBridge, {
        stage: '1A',
        module_name: 'api',
        operation: `${req.method} ${req.path}`,
        error: new Error('Malformed JSON request body'),
        category: 'parse_error',
        error_code: 'INVALID_JSON_BODY',
        root_cause: 'Client request contained malformed JSON body.',
        actionable_hint: 'Ensure the request body is valid JSON with Content-Type: application/json.',
        severity: 'low',
        retryable: false,
        headers: req.headers,
        url: req.originalUrl,
      });
      res.status(400).json({ error: 'Invalid JSON request body.', code: 'invalid_json' });
      return;
    }
    next(err);
  });

  app.get('/api/cloud-fallback/status', (_req, res) => {
    const status = getCloudFallbackStatus();
    res.json(status);
  });

  app.post('/api/cloud-fallback/verify', async (req, res) => {
    const rawUrl = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
    if (!rawUrl) {
      res.status(400).json({ ok: false, error: 'Missing required "url" field.' });
      return;
    }
    const urlCheck = await validatePublicTargetUrl(rawUrl);
    if (!urlCheck.ok) {
      res.status(400).json({ ok: false, error: urlCheck.reason });
      return;
    }
    const t0 = Date.now();
    try {
      const result = await runCloudFallbackChain(urlCheck.url.toString(), { skipCache: true });
      const elapsedMs = Date.now() - t0;
      const lastErr = !result.ok
        ? (result.attempts.find((a) => !a.ok && a.reason)?.reason || 'All providers failed')
        : null;
      res.json({
        ok: result.ok,
        status: result.status || (result.ok ? 'extracted' : 'failed'),
        provider: result.provider,
        title: result.title,
        wordCount: result.wordCount,
        hasVideo: Boolean(result.videoUrls.length > 0 || result.hlsUrl || result.mediaManifest?.hasVideo),
        videoUrlsCount: result.videoUrls.length,
        hasAudio: Boolean((result.audioUrls?.length || 0) > 0 || result.mediaManifest?.hasAudio),
        audioUrlsCount: result.audioUrls?.length || 0,
        imageCount: result.imageUrls.length,
        error: lastErr,
        attempts: result.attempts,
        elapsedMs,
      });
    } catch (err) {
      res.status(500).json({
        ok: false,
        provider: null,
        title: null,
        wordCount: 0,
        hasVideo: false,
        videoUrlsCount: 0,
        hasAudio: false,
        audioUrlsCount: 0,
        imageCount: 0,
        error: err instanceof Error ? err.message.slice(0, 200) : String(err),
        attempts: [],
        elapsedMs: Date.now() - t0,
      });
    }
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

  // Centralized Stage 1 (1A–1I) HTTP error capture middleware (redacts headers/secrets, never alters Stage 2–6)
  const STAGE1_ROUTE_MAP: Array<{ prefix: string; stage: Stage1Code; moduleName: string }> = [
    { prefix: '/api/captures', stage: '1A', moduleName: 'capture' },
    { prefix: '/api/sources', stage: '1B', moduleName: 'classify' },
    { prefix: '/api/metadata', stage: '1C', moduleName: 'metadata' },
    { prefix: '/api/media-lab', stage: '1D', moduleName: 'media' },
    { prefix: '/api/visual-lab', stage: '1E', moduleName: 'visual' },
    { prefix: '/api/web-lab', stage: '1F', moduleName: 'web' },
    { prefix: '/api/repo-doc-lab', stage: '1G', moduleName: 'repo_doc' },
    { prefix: '/api/understanding-lab', stage: '1H', moduleName: 'understanding' },
    { prefix: '/api/pipeline', stage: '1I', moduleName: 'pipeline' },
  ];
  app.use((req, res, next) => {
    const matched = STAGE1_ROUTE_MAP.find((r) => req.path.startsWith(r.prefix));
    if (!matched) return next();
    const origJson = res.json.bind(res);
    res.json = (body: unknown) => {
      if (res.statusCode >= 400) {
        const obj = body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
        const msg = typeof obj.error === 'string' ? obj.error : `Stage ${matched.stage} HTTP ${res.statusCode} error`;
        const code = typeof obj.code === 'string' ? obj.code : undefined;
        const capMatch = req.path.match(/\/captures\/(\d+)/);
        const srcMatch = req.path.match(/\/(?:metadata|media-lab|visual-lab|web-lab|repo-doc-lab|understanding-lab|sources)\/(\d+)/);
        const runMatch = req.path.match(/\/runs\/(\d+)/);
        void recordStage1Error(callBridge, {
          stage: matched.stage,
          module_name: matched.moduleName,
          operation: `${req.method} ${req.path}`,
          error: Object.assign(new Error(msg), code ? { code } : {}),
          http_status: res.statusCode,
          headers: req.headers,
          url: req.originalUrl,
          capture_id: capMatch ? Number(capMatch[1]) : null,
          source_id: srcMatch && matched.stage !== '1B' ? Number(srcMatch[1]) : null,
          run_id: runMatch ? Number(runMatch[1]) : null,
          diagnostic_context: { response_code: code || null, status_code: res.statusCode },
        });
      }
      return origJson(body);
    };
    next();
  });

  // Stage 1A: Universal Input Capture routes (no classification or extraction performed here)
  app.get('/api/captures', async (req, res) => {
    const trash = req.query.trash === '1' || req.query.trash === 'true' || req.query.status === 'trash';
    const result = await callBridge<{
      captures?: Record<string, unknown>[];
      [k: string]: unknown;
    }>({
      op: 'list_captures',
      input_kind: typeof req.query.input_kind === 'string' ? req.query.input_kind : '',
      status: typeof req.query.status === 'string' ? req.query.status : '',
      q: typeof req.query.q === 'string' ? req.query.q : '',
      trash: trash ? 1 : 0,
    });
    if (result.ok && result.data && Array.isArray(result.data.captures)) {
      const overlaid = result.data.captures.map((cap) => {
        const cid = Number(cap?.id);
        if (Number.isInteger(cid) && inFlightPipelineCaptures.has(cid)) {
          return { ...cap, latest_run_status: 'running' };
        }
        if (Number.isInteger(cid) && queuedPipelineCaptures.has(cid)) {
          return { ...cap, latest_run_status: 'queued' };
        }
        return cap;
      });
      res.status(httpStatusForBridge(result)).json({
        ...result.data,
        captures: overlaid,
        active_capture_ids: [...inFlightPipelineCaptures, ...queuedPipelineCaptures],
      });
      return;
    }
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

  app.get('/api/captures/:id/full', async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid capture id.', code: 'invalid_input' });
      return;
    }
    const result = await callBridge<Record<string, unknown>>({
      op: 'get_capture_full',
      id,
    });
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
    const rawNotes = validateOptionalText(req.body?.notes, 1800);
    const rawTag = validateOptionalText(req.body?.tag || req.body?.tags, 120);
    const notes = rawTag
      ? [rawNotes, rawTag.startsWith('#') ? rawTag : `#${rawTag.replace(/\s+/g, '-')}`].filter(Boolean).join(' ')
      : rawNotes;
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

  // Manual content / file import linked to an existing capture (honest fallback for blocked/404/JS-walled sources)
  app.post('/api/captures/:id/manual-content', async (req, res) => {
    const captureId = Number(req.params.id);
    if (!Number.isInteger(captureId) || captureId <= 0) {
      res.status(400).json({ error: 'Invalid capture id.', code: 'invalid_input' });
      return;
    }
    const rawContent = typeof req.body?.content === 'string' ? req.body.content.trim() : '';
    const title = validateOptionalText(req.body?.title, 240);
    const author = validateOptionalText(req.body?.author, 120);
    const publishedAt = validateOptionalText(req.body?.published_at, 64);
    const sourceMethod = req.body?.source_method === 'user_file' ? 'user_file' : 'user_paste';
    const runUnderstanding = req.body?.run_understanding !== false;

    if (!rawContent || rawContent.length < 10) {
      res.status(400).json({ error: 'Provide at least 10 characters of text content to import.', code: 'invalid_input' });
      return;
    }
    const MAX_MANUAL_CHARS = 100_000;
    const cleanBody = rawContent.slice(0, MAX_MANUAL_CHARS);

    const capRes = await callBridge<{
      capture?: {
        id: number;
        input_kind?: string;
        original_url?: string | null;
        title?: string | null;
        notes?: string | null;
        linked_shortcode?: string | null;
      };
      error?: string;
    }>({ op: 'get_capture', id: captureId });
    if (!capRes.ok || !capRes.data.capture) {
      res.status(httpStatusForBridge(capRes)).json(capRes.data);
      return;
    }
    const cap = capRes.data.capture;

    // Ensure Stage 1B source exists without modifying the original capture record
    let sourceId: number | null = null;
    let sourceUrl = cap.original_url || null;
    const listSrc = await callBridge<{ sources?: { id: number; capture_id: number; normalized_url?: string | null; canonical_key?: string }[] }>({ op: 'list_sources' });
    const existingSrc = listSrc.ok && Array.isArray(listSrc.data.sources)
      ? listSrc.data.sources.find((s) => s.capture_id === captureId)
      : null;
    if (existingSrc) {
      sourceId = existingSrc.id;
      sourceUrl = existingSrc.normalized_url || sourceUrl;
    } else {
      const classified = classifyCaptureRecord(cap as any);
      if (!classified.ok) {
        res.status(400).json({ error: classified.error, code: 'classify_failed' });
        return;
      }
      const saveSrc = await callBridge<{ source?: { id: number; normalized_url?: string | null } }>({
        op: 'upsert_source',
        capture_id: captureId,
        ...classified.result,
        linked_shortcode: cap.linked_shortcode || null,
      });
      if (!saveSrc.ok || !saveSrc.data.source) {
        res.status(500).json({ error: 'Could not classify source record for manual import.', code: 'db_error' });
        return;
      }
      sourceId = saveSrc.data.source.id;
      sourceUrl = saveSrc.data.source.normalized_url || sourceUrl;
    }

    const nowS = Math.floor(Date.now() / 1000);
    const words = cleanBody.split(/\s+/).filter(Boolean).length;
    const excerpt = cleanBody.replace(/\s+/g, ' ').slice(0, 280);
    const importedTitle = title || cap.title || `Manual import for Capture #${captureId}`;
    const provTag = `manual_import:${sourceMethod}`;
    const tenYearsS = 10 * 365 * 24 * 60 * 60;
    const siteName = sourceUrl
      ? (() => {
          try {
            return new URL(sourceUrl).hostname.replace(/^www\./, '');
          } catch {
            return 'Manual Import';
          }
        })()
      : 'Manual Import';

    const saveWeb = await callBridge({
      op: 'upsert_web_extraction',
      source_id: sourceId,
      status: words >= 5 ? 'extracted' : 'partial',
      provider: 'manual_import',
      title: importedTitle,
      author: author || null,
      site_name: siteName,
      canonical_url: sourceUrl,
      published_at: publishedAt || null,
      language: null,
      excerpt,
      clean_text: cleanBody,
      word_count: words,
      reading_time_min: Math.max(1, Math.round(words / 220)),
      structure_json: {
        headings: [{ level: 1, text: importedTitle }],
        paragraph_count: cleanBody.split(/\n{2,}/).filter(Boolean).length,
        list_item_count: 0,
        code_block_count: 0,
        table_count: 0,
      },
      links_json: [],
      media_refs_json: [],
      social_meta_json: null,
      provenance_json: {
        clean_text: provTag,
        title: title ? provTag : 'capture:title_or_fallback',
        ...(author ? { author: provTag } : {}),
        ...(publishedAt ? { published_at: provTag } : {}),
        original_url: 'capture:original_url',
        imported_at: new Date(nowS * 1000).toISOString(),
      },
      http_status: null,
      final_url: sourceUrl,
      cache_ttl_seconds: tenYearsS,
      cached_until: nowS + tenYearsS,
      extracted_at: nowS,
      last_checked_at: nowS,
      last_error: null,
      preserved_previous: false,
    });
    if (!saveWeb.ok) {
      res.status(500).json({ error: 'Failed to save manual content import.', code: 'db_error' });
      return;
    }

    // Preserve any existing valid metadata fields; fill only missing ones from manual import
    const metaRes = await callBridge<{ source?: { canonical_key?: string }; previous?: Record<string, any> | null }>({
      op: 'get_source_for_metadata',
      source_id: sourceId,
    });
    const prevMeta = metaRes.ok ? metaRes.data.previous || null : null;
    const hasExistingValidMeta = Boolean(prevMeta && prevMeta.status === 'extracted' && (prevMeta.title || prevMeta.description));
    if (!hasExistingValidMeta) {
      await callBridge({
        op: 'upsert_source_metadata',
        source_id: sourceId,
        status: 'extracted',
        provider: 'manual_import',
        title: prevMeta?.title || importedTitle,
        description: prevMeta?.description || excerpt,
        author: prevMeta?.author || author || null,
        author_url: prevMeta?.author_url || null,
        site_name: prevMeta?.site_name || siteName,
        canonical_url: prevMeta?.canonical_url || sourceUrl,
        published_at: prevMeta?.published_at || publishedAt || null,
        language: prevMeta?.language || null,
        thumbnail_url: prevMeta?.thumbnail_url || null,
        favicon_url: prevMeta?.favicon_url || null,
        duration_seconds: prevMeta?.duration_seconds ?? null,
        width: prevMeta?.width ?? null,
        height: prevMeta?.height ?? null,
        mime_type: 'text/plain',
        file_size_bytes: Buffer.byteLength(cleanBody, 'utf8'),
        http_status: prevMeta?.http_status ?? null,
        final_url: prevMeta?.final_url || sourceUrl,
        extra: {
          ...(prevMeta?.extra || {}),
          manual_import: true,
          source_method: sourceMethod,
          imported_at: new Date(nowS * 1000).toISOString(),
        },
        provenance: {
          ...(prevMeta?.provenance || {}),
          title: prevMeta?.title ? (prevMeta?.provenance?.title || 'preserved') : provTag,
          description: prevMeta?.description ? (prevMeta?.provenance?.description || 'preserved') : provTag,
          ...(author && !prevMeta?.author ? { author: provTag } : {}),
          original_url: 'capture:original_url',
        },
        cache_key: `meta:${metaRes.data?.source?.canonical_key || `capture:${captureId}`}`,
        cache_ttl_seconds: tenYearsS,
        cached_until: nowS + tenYearsS,
        extracted_at: nowS,
        last_checked_at: nowS,
        last_success_at: nowS,
        last_error: null,
        preserved_previous: Boolean(prevMeta),
      });
    }

    let understandingResult: Record<string, unknown> | null = null;
    if (runUnderstanding) {
      const bundleRes = await callBridge<{ source?: SourceSignalsBundle; previous?: PreviousUnderstanding | null }>({
        op: 'get_source_for_understanding_lab',
        source_id: sourceId,
      });
      if (bundleRes.ok && bundleRes.data.source) {
        const und = await analyzeContentUnderstanding(bundleRes.data.source, {
          previous: bundleRes.data.previous || null,
          force: true,
        });
        await callBridge({ op: 'upsert_understanding', source_id: sourceId, ...und.payload });
        understandingResult = {
          status: und.payload.status,
          summary_provider: und.payload.summary_provider,
          total_input_words: und.payload.total_input_words,
        };
      }
    }

    res.status(200).json({
      ok: true,
      capture_id: captureId,
      source_id: sourceId,
      original_url: cap.original_url || null,
      provider: 'manual_import',
      source_method: sourceMethod,
      word_count: words,
      preserved_existing_metadata: hasExistingValidMeta,
      understanding: understandingResult,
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

  app.post('/api/captures/sync', async (req, res) => {
    const rawList = Array.isArray(req.body?.captures)
      ? req.body.captures
      : Array.isArray(req.body?.records)
        ? req.body.records
        : null;
    if (!rawList) {
      res.status(400).json({ error: 'captures array is required.', code: 'invalid_input' });
      return;
    }

    const sanitizedRecords: Record<string, unknown>[] = [];
    for (const entry of rawList.slice(0, 250)) {
      if (!entry || typeof entry !== 'object') continue;
      const rec = entry as Record<string, unknown>;
      const capObj = (rec.capture && typeof rec.capture === 'object' ? rec.capture : rec) as Record<string, unknown>;
      const inputKind = capObj.input_kind === 'file' ? 'file' : 'url';

      if (inputKind === 'url') {
        const check = validateCaptureUrl(capObj.original_url);
        if (!check.ok) continue;
        sanitizedRecords.push({
          ...rec,
          capture: {
            ...capObj,
            input_kind: 'url',
            capture_key: typeof capObj.capture_key === 'string' && capObj.capture_key.trim() ? capObj.capture_key.trim() : check.capture_key,
            original_url: check.original_url,
            title: validateOptionalText(capObj.title, 200),
            notes: validateOptionalText(capObj.notes, 2000),
          },
        });
      } else if (typeof capObj.capture_key === 'string' && capObj.capture_key.trim()) {
        sanitizedRecords.push({
          ...rec,
          capture: {
            ...capObj,
            input_kind: 'file',
            capture_key: capObj.capture_key.trim(),
            title: validateOptionalText(capObj.title, 200),
            notes: validateOptionalText(capObj.notes, 2000),
          },
        });
      }
    }

    if (sanitizedRecords.length === 0) {
      res.json({ ok: true, inserted_count: 0, skipped_count: 0, inserted_ids: [], captures: [] });
      return;
    }

    const result = await callBridge({
      op: 'sync_captures',
      records: sanitizedRecords,
    });
    res.status(httpStatusForBridge(result)).json(result.data);
  });

  const RECYCLE_SETTINGS_FILE = path.join(path.dirname(DB_PATH), 'recycle_bin_settings.json');

  function readRecycleBinSettings(): { auto_delete_days: number } {
    try {
      if (fs.existsSync(RECYCLE_SETTINGS_FILE)) {
        const raw = JSON.parse(fs.readFileSync(RECYCLE_SETTINGS_FILE, 'utf8'));
        const days = Number(raw?.auto_delete_days);
        if (Number.isInteger(days) && days >= 1 && days <= 90) {
          return { auto_delete_days: days };
        }
      }
    } catch {
      // fallback
    }
    return { auto_delete_days: 30 };
  }

  function writeRecycleBinSettings(days: number): { auto_delete_days: number } {
    const clamped = Math.max(1, Math.min(90, Math.round(days)));
    try {
      fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
      fs.writeFileSync(RECYCLE_SETTINGS_FILE, JSON.stringify({ auto_delete_days: clamped }, null, 2));
    } catch {
      // ignore
    }
    return { auto_delete_days: clamped };
  }

  app.get('/api/captures/recycle-bin/settings', (_req, res) => {
    res.json(readRecycleBinSettings());
  });

  app.post('/api/captures/recycle-bin/settings', (req, res) => {
    const days = Number(req.body?.auto_delete_days);
    if (!Number.isFinite(days) || days < 1 || days > 90) {
      res.status(400).json({ error: 'auto_delete_days must be between 1 and 90.', code: 'invalid_input' });
      return;
    }
    res.json(writeRecycleBinSettings(days));
  });

  function cleanupDeletedCaptureDiskAssets(filenames: string[], sourceIds: number[]): void {
    for (const fn of filenames) {
      const safe = resolveConfinedCapturePath(CAPTURES_DIR, fn);
      if (safe && fs.existsSync(safe)) {
        try { fs.unlinkSync(safe); } catch {}
      }
    }
    for (const sid of sourceIds) {
      const prefix = `source_${sid}_`;
      for (const dir of [MEDIA_LAB_DIR, VISUAL_LAB_DIR]) {
        try {
          if (fs.existsSync(dir)) {
            for (const f of fs.readdirSync(dir)) {
              if (f.startsWith(prefix)) {
                const target = path.resolve(dir, f);
                if (target.startsWith(path.resolve(dir) + path.sep) && fs.existsSync(target)) {
                  fs.unlinkSync(target);
                }
              }
            }
          }
        } catch {}
      }
      const manifestPath = path.resolve(MEDIA_LAB_DIR, 'manual_manifests', `source_${sid}.json`);
      if (manifestPath.startsWith(path.resolve(MEDIA_LAB_DIR, 'manual_manifests') + path.sep) && fs.existsSync(manifestPath)) {
        try { fs.unlinkSync(manifestPath); } catch {}
      }
    }
  }

  app.post('/api/captures/tombstones/reconcile', async (req, res) => {
    const raw: unknown[] = Array.isArray(req.body?.tombstones) ? req.body.tombstones : [];
    const tombstones = raw
      .filter((t): t is Record<string, unknown> => Boolean(t && typeof t === 'object'))
      .slice(0, 500)
      .map((t: Record<string, unknown>) => ({
        capture_key: typeof t.capture_key === 'string' ? t.capture_key.trim().slice(0, 300) : '',
        original_url: typeof t.original_url === 'string' ? t.original_url.trim().slice(0, 2000) : '',
      }))
      .filter((t) => Boolean(t.capture_key || t.original_url));

    if (tombstones.length === 0) {
      res.json({ ok: true, deleted_count: 0, deleted_ids: [] });
      return;
    }

    const result = await callBridge<{
      ok?: boolean;
      deleted_count?: number;
      deleted_ids?: number[];
      stored_filenames?: string[];
      source_ids?: number[];
      error?: string;
    }>({ op: 'reconcile_tombstones', tombstones });
    if (!result.ok) {
      res.status(httpStatusForBridge(result)).json(result.data);
      return;
    }
    cleanupDeletedCaptureDiskAssets(result.data.stored_filenames || [], result.data.source_ids || []);
    res.json({
      ok: true,
      deleted_count: result.data.deleted_count || 0,
      deleted_ids: result.data.deleted_ids || [],
    });
  });

  app.post('/api/captures/recycle-bin/purge', async (req, res) => {
    const bodyDays = Number(req.body?.days);
    const days = Number.isFinite(bodyDays) && bodyDays >= 1 && bodyDays <= 90
      ? Math.round(bodyDays)
      : readRecycleBinSettings().auto_delete_days;
    const result = await callBridge<{
      ok?: boolean;
      purged_count?: number;
      purged_ids?: number[];
      purged_items?: { id: number; capture_key: string; original_url: string | null }[];
      stored_filenames?: string[];
      source_ids?: number[];
      error?: string;
    }>({ op: 'purge_expired_recycle_bin', days });
    if (!result.ok) {
      res.status(httpStatusForBridge(result)).json(result.data);
      return;
    }
    cleanupDeletedCaptureDiskAssets(result.data.stored_filenames || [], result.data.source_ids || []);
    res.json({
      ok: true,
      purged_count: result.data.purged_count || 0,
      purged_ids: result.data.purged_ids || [],
      purged_items: result.data.purged_items || [],
      days,
    });
  });

  app.delete('/api/captures/recycle-bin', async (_req, res) => {
    const result = await callBridge<{
      ok?: boolean;
      deleted_count?: number;
      deleted_ids?: number[];
      deleted_items?: { id: number; capture_key: string; original_url: string | null }[];
      stored_filenames?: string[];
      source_ids?: number[];
      error?: string;
    }>({ op: 'empty_recycle_bin' });
    if (!result.ok) {
      res.status(httpStatusForBridge(result)).json(result.data);
      return;
    }
    cleanupDeletedCaptureDiskAssets(result.data.stored_filenames || [], result.data.source_ids || []);
    res.json({
      ok: true,
      deleted_count: result.data.deleted_count || 0,
      deleted_ids: result.data.deleted_ids || [],
      deleted_items: result.data.deleted_items || [],
    });
  });

  app.post('/api/captures/:id/restore', async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid capture id.', code: 'invalid_input' });
      return;
    }
    const result = await callBridge<{ ok?: boolean; id?: number; restored?: boolean; error?: string }>({
      op: 'restore_capture',
      id,
    });
    res.status(httpStatusForBridge(result)).json(result.data);
  });

  app.delete('/api/captures/:id', async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid capture id.', code: 'invalid_input' });
      return;
    }
    const permanent = req.query.permanent === 'true' || req.query.hard === 'true';
    if (!permanent) {
      const softRes = await callBridge<{ ok?: boolean; id?: number; deleted_at?: number; error?: string }>({
        op: 'soft_delete_capture',
        id,
      });
      res.status(httpStatusForBridge(softRes)).json({ ...softRes.data, soft_deleted: true });
      return;
    }

    const result = await callBridge<{
      ok?: boolean;
      deleted_id?: number;
      deleted_items?: { id: number; capture_key: string; original_url: string | null }[];
      stored_filename?: string | null;
      source_ids?: number[];
      error?: string;
    }>({ op: 'delete_capture', id });
    if (!result.ok) {
      res.status(httpStatusForBridge(result)).json(result.data);
      return;
    }

    cleanupDeletedCaptureDiskAssets(
      result.data.stored_filename ? [result.data.stored_filename] : [],
      result.data.source_ids || []
    );

    res.json({
      ok: true,
      deleted_id: id,
      deleted_items: result.data.deleted_items || [],
      permanent: true,
    });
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

  app.post('/api/media-lab/:sourceId/transcribe', async (req, res) => {
    const sourceId = Number(req.params.sourceId);
    if (!Number.isInteger(sourceId) || sourceId <= 0) {
      res.status(400).json({ error: 'Invalid source id.', code: 'invalid_input' });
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

    try {
      const outcome = await processMediaIntelligence(srcRes.data.source, {
        capturesDir: CAPTURES_DIR,
        mediaDir: MEDIA_DIR,
        mediaLabDir: MEDIA_LAB_DIR,
        previous: srcRes.data.previous || null,
        force: true,
      });
      const saveRes = await callBridge({
        op: 'upsert_media_analysis',
        source_id: sourceId,
        ...outcome,
      });
      res.status(httpStatusForBridge(saveRes)).json(saveRes.data);
    } catch (err) {
      res.status(500).json({ error: (err as Error).message || 'Failed to transcribe media' });
    }
  });

  app.post('/api/media-lab/:sourceId/transcript', async (req, res) => {
    const sourceId = Number(req.params.sourceId);
    if (!Number.isInteger(sourceId) || sourceId <= 0) {
      res.status(400).json({ error: 'Invalid source id.', code: 'invalid_input' });
      return;
    }
    const transcript = typeof req.body?.transcript === 'string' ? req.body.transcript.trim() : '';
    const segments = Array.isArray(req.body?.segments) ? req.body.segments : [];

    const curr = await callBridge<{ ok?: boolean; item?: any }>({
      op: 'get_media_analysis',
      source_id: sourceId,
    });

    const existing = curr.data?.item || {};
    const saveRes = await callBridge({
      op: 'upsert_media_analysis',
      source_id: sourceId,
      status: transcript ? 'completed' : (existing.status || 'unavailable'),
      acquisition_status: existing.acquisition_status || 'reused_local',
      acquisition_method: existing.acquisition_method || 'manual',
      media_rel_path: existing.media_rel_path || null,
      audio_rel_path: existing.audio_rel_path || null,
      media_size_bytes: existing.media_size_bytes || null,
      audio_size_bytes: existing.audio_size_bytes || null,
      probe_json: existing.probe || null,
      duration_seconds: existing.duration_seconds || null,
      has_video: existing.has_video ? 1 : 0,
      has_audio: transcript ? 1 : (existing.has_audio ? 1 : 0),
      width: existing.width || null,
      height: existing.height || null,
      transcript: transcript || null,
      segments_json: segments,
      language: existing.language || 'en',
      asr_model: transcript ? 'manual_edit' : existing.asr_model,
      asr_status: transcript ? 'transcribed' : (existing.asr_status || 'skipped'),
      processing_ms: existing.processing_ms || 0,
      stage_log_json: existing.stage_log || [],
      last_error: null,
      preserved_previous: 0,
      processed_at: Math.floor(Date.now() / 1000),
      last_checked_at: Math.floor(Date.now() / 1000),
    });
    res.status(httpStatusForBridge(saveRes)).json(saveRes.data);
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

  app.delete('/api/media-lab/:sourceId/audio', async (req, res) => {
    const sourceId = Number(req.params.sourceId);
    if (!Number.isInteger(sourceId) || sourceId <= 0) {
      res.status(400).json({ error: 'Invalid source id.', code: 'invalid_input' });
      return;
    }
    const result = await callBridge<{ ok?: boolean; item?: { audio_rel_path?: string | null }; error?: string }>({
      op: 'get_media_analysis',
      source_id: sourceId,
    });
    const rel = result.ok ? result.data.item?.audio_rel_path : null;
    if (rel) {
      const absPath = resolveConfinedMediaLabPath(MEDIA_LAB_DIR, rel);
      if (absPath && fs.existsSync(absPath)) {
        try {
          fs.unlinkSync(absPath);
        } catch (err) {
          res.status(500).json({
            error: `Could not delete audio file: ${err instanceof Error ? err.message : String(err)}`,
          });
          return;
        }
      }
    }
    const manifest = readSavedMediaManifest(MEDIA_LAB_DIR, sourceId);
    manifest.deleted_audio_wav = true;
    writeSavedMediaManifest(MEDIA_LAB_DIR, sourceId, manifest);
    res.json({ ok: true, deleted_audio: true });
  });

  app.get('/api/media-lab/:sourceId/saved', (req, res) => {
    const sourceId = Number(req.params.sourceId);
    if (!Number.isInteger(sourceId) || sourceId <= 0) {
      res.status(400).json({ error: 'Invalid source id.', code: 'invalid_input' });
      return;
    }
    const data = getSavedMediaItems(MEDIA_LAB_DIR, sourceId);
    res.json({ ok: true, ...data });
  });

  app.post('/api/media-lab/:sourceId/saved/download', async (req, res) => {
    const sourceId = Number(req.params.sourceId);
    if (!Number.isInteger(sourceId) || sourceId <= 0) {
      res.status(400).json({ error: 'Invalid source id.', code: 'invalid_input' });
      return;
    }
    const rawUrl = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
    const rawType = typeof req.body?.media_type === 'string' ? req.body.media_type.trim().toLowerCase() : '';
    const label = typeof req.body?.label === 'string' ? req.body.label.trim() : undefined;
    if (!rawUrl) {
      res.status(400).json({ error: 'Missing media URL.', code: 'invalid_input' });
      return;
    }
    const mediaType: ManualMediaType =
      rawType === 'audio' ? 'audio' : rawType === 'image' ? 'image' : 'video';

    const dlRes = await downloadManualMediaItem({
      sourceId,
      url: rawUrl,
      mediaType,
      label,
      mediaLabDir: MEDIA_LAB_DIR,
    });
    if (!dlRes.ok) {
      res.status(dlRes.status).json({ ok: false, error: dlRes.reason });
      return;
    }
    res.json({ ok: true, item: dlRes.item, reused: dlRes.reused });
  });

  app.delete('/api/media-lab/:sourceId/saved/:itemId', (req, res) => {
    const sourceId = Number(req.params.sourceId);
    const itemId = String(req.params.itemId || '');
    if (!Number.isInteger(sourceId) || sourceId <= 0) {
      res.status(400).json({ error: 'Invalid source id.', code: 'invalid_input' });
      return;
    }
    const delRes = deleteSavedMediaItem(MEDIA_LAB_DIR, sourceId, itemId);
    if (!delRes.ok) {
      res.status(delRes.status).json({ ok: false, error: delRes.reason });
      return;
    }
    res.json(delRes);
  });

  app.get('/api/media-lab/universal', async (req, res) => {
    const result = await callBridge({
      op: 'list_universal_media',
      status: typeof req.query.status === 'string' ? req.query.status : '',
      platform: typeof req.query.platform === 'string' ? req.query.platform : '',
    });
    res.status(httpStatusForBridge(result)).json(result.data);
  });

  const parseBudgetOverrides = (raw: unknown): Partial<UniversalExtractionBudgets> | undefined => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
    const src = raw as Record<string, unknown>;
    const out: Partial<UniversalExtractionBudgets> = {};
    const keys: (keyof UniversalExtractionBudgets)[] = [
      'max_image_bytes',
      'max_video_bytes',
      'max_capture_bytes',
      'max_video_duration_seconds',
      'max_queue_items',
      'download_batch_size',
      'yt_dlp_timeout_ms',
    ];
    for (const k of keys) {
      if (typeof src[k] === 'number' && Number.isFinite(src[k] as number)) {
        out[k] = src[k] as number;
      }
    }
    return Object.keys(out).length > 0 ? out : undefined;
  };

  app.post('/api/media-lab/:sourceId/universal', async (req, res) => {
    const sourceId = Number(req.params.sourceId);
    if (!Number.isInteger(sourceId) || sourceId <= 0) {
      res.status(400).json({ error: 'Invalid source id.', code: 'invalid_input' });
      return;
    }
    if (inFlightMediaLab.has(sourceId)) {
      res.status(409).json({ error: 'Media extraction is already running for this source.', code: 'already_running' });
      return;
    }
    const [srcRes, prevRes] = await Promise.all([
      callBridge<{
        ok?: boolean;
        source?: {
          id: number;
          capture_id: number;
          platform: string;
          source_type: string;
          original_input: string;
          normalized_url: string | null;
          linked_shortcode?: string | null;
          capture_title?: string | null;
        };
        error?: string;
      }>({ op: 'get_source', id: sourceId }),
      callBridge<{ ok?: boolean; item?: UniversalMediaResult | null }>({
        op: 'get_universal_media',
        source_id: sourceId,
      }).catch(() => ({ ok: false, data: {} as { ok?: boolean; item?: UniversalMediaResult | null } })),
    ]);
    if (!srcRes.ok || !srcRes.data.source) {
      res.status(httpStatusForBridge(srcRes)).json(srcRes.data);
      return;
    }

    inFlightMediaLab.add(sourceId);
    try {
      const downloadAssets = req.body?.download_assets !== false;
      const allowPlaywrightFallback = req.body?.allow_playwright !== false;
      const retrySkippedPolicy = req.body?.retry_skipped_policy === true;
      const budgets = parseBudgetOverrides(req.body?.budgets);
      const previousResult = prevRes.ok && prevRes.data?.item ? prevRes.data.item : null;

      const extracted = await runUniversalMediaExtraction(srcRes.data.source, {
        callBridge,
        mediaLabDir: MEDIA_LAB_DIR,
        downloadAssets,
        allowPlaywrightFallback,
        budgets,
        previousResult,
        retrySkippedPolicy,
      });
      const saveRes = await callBridge<{ ok?: boolean; item?: Record<string, unknown> }>({
        op: 'upsert_universal_media',
        ...extracted,
      });
      res.status(httpStatusForBridge(saveRes)).json(saveRes.data);
    } finally {
      inFlightMediaLab.delete(sourceId);
    }
  });

  app.post('/api/media-lab/:sourceId/universal/retry-attachments', async (req, res) => {
    const sourceId = Number(req.params.sourceId);
    if (!Number.isInteger(sourceId) || sourceId <= 0) {
      res.status(400).json({ error: 'Invalid source id.', code: 'invalid_input' });
      return;
    }
    if (inFlightMediaLab.has(sourceId)) {
      res.status(409).json({ error: 'Media extraction is already running for this source.', code: 'already_running' });
      return;
    }
    const existingRes = await callBridge<{ ok?: boolean; item?: UniversalMediaResult | null; error?: string }>({
      op: 'get_universal_media',
      source_id: sourceId,
    });
    if (!existingRes.ok || !existingRes.data.item) {
      res.status(existingRes.ok ? 404 : httpStatusForBridge(existingRes)).json({
        error: existingRes.data.error || 'No prior universal extraction found for this source.',
        code: 'not_found',
      });
      return;
    }

    inFlightMediaLab.add(sourceId);
    try {
      const retrySkippedPolicy = req.body?.retry_skipped_policy === true;
      const budgets = parseBudgetOverrides(req.body?.budgets);
      const retried = await retryMissingUniversalAttachments(existingRes.data.item, {
        callBridge,
        mediaLabDir: MEDIA_LAB_DIR,
        budgets,
        retrySkippedPolicy,
      });
      const saveRes = await callBridge<{ ok?: boolean; item?: Record<string, unknown> }>({
        op: 'upsert_universal_media',
        ...retried,
      });
      res.status(httpStatusForBridge(saveRes)).json(saveRes.data);
    } finally {
      inFlightMediaLab.delete(sourceId);
    }
  });

  app.get('/api/media-lab/:sourceId/universal', async (req, res) => {
    const sourceId = Number(req.params.sourceId);
    if (!Number.isInteger(sourceId) || sourceId <= 0) {
      res.status(400).json({ error: 'Invalid source id.', code: 'invalid_input' });
      return;
    }
    const result = await callBridge({ op: 'get_universal_media', source_id: sourceId });
    res.status(httpStatusForBridge(result)).json(result.data);
  });

  app.get('/api/media-lab/:sourceId/attachment/:filename', (req, res) => {
    const sourceId = Number(req.params.sourceId);
    const filename = String(req.params.filename || '');
    if (!Number.isInteger(sourceId) || sourceId <= 0 || !filename || filename.startsWith('.') || filename.endsWith('.json') || filename.includes('/') || filename.includes('\\') || filename.includes('..') || filename.includes('\0')) {
      res.status(400).json({ error: 'Invalid attachment request.', code: 'invalid_input' });
      return;
    }
    const baseDir = path.resolve(MEDIA_LAB_DIR, 'attachments', `source_${sourceId}`);
    const absPath = path.resolve(baseDir, filename);
    if (!absPath.startsWith(baseDir + path.sep) || !fs.existsSync(absPath)) {
      res.status(404).json({ error: 'Attachment file not found.', code: 'not_found' });
      return;
    }
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(absPath);
  });

  app.delete('/api/media-lab/:sourceId/attachment/:filename', (req, res) => {
    const sourceId = Number(req.params.sourceId);
    const filename = String(req.params.filename || '');
    if (!Number.isInteger(sourceId) || sourceId <= 0 || !filename || filename.includes('/') || filename.includes('\\') || filename.includes('..') || filename.includes('\0')) {
      res.status(400).json({ error: 'Invalid attachment request.', code: 'invalid_input' });
      return;
    }
    const delRes = deleteAttachmentFile(MEDIA_LAB_DIR, sourceId, filename);
    if (!delRes.ok) {
      res.status(delRes.status).json({ ok: false, error: delRes.reason });
      return;
    }
    res.json(delRes);
  });

  app.get('/api/media-lab/:sourceId', async (req, res) => {
    const sourceId = Number(req.params.sourceId);
    if (!Number.isInteger(sourceId) || sourceId <= 0) {
      res.status(400).json({ error: 'Invalid source id.', code: 'invalid_input' });
      return;
    }
    const [result, univRes] = await Promise.all([
      callBridge({ op: 'get_media_analysis', source_id: sourceId }),
      callBridge<{ ok?: boolean; item?: Record<string, unknown> }>({ op: 'get_universal_media', source_id: sourceId }),
    ]);
    if (!result.ok && univRes.ok && univRes.data.item) {
      res.json({ ok: true, item: null, universal_media: univRes.data.item });
      return;
    }
    if (result.ok && univRes.ok && univRes.data.item) {
      res.json({ ...(result.data as Record<string, unknown>), universal_media: univRes.data.item });
      return;
    }
    res.status(httpStatusForBridge(result)).json(result.data);
  });

  // Stage 1E: Frame-by-Frame Visual Intelligence (Visual Lab) routes
  app.get('/api/visual-lab', async (req, res) => {
    const refreshDiag = req.query.refresh === 'true';
    const [listRes, diagnostics] = await Promise.all([
      callBridge({
        op: 'list_visual_analysis',
        status: typeof req.query.status === 'string' ? req.query.status : '',
        acquisition_method: typeof req.query.acquisition_method === 'string' ? req.query.acquisition_method : '',
        q: typeof req.query.q === 'string' ? req.query.q : '',
      }),
      getVisualLabDiagnostics(VISUAL_LAB_DIR, refreshDiag),
    ]);
    if (!listRes.ok) {
      res.status(httpStatusForBridge(listRes)).json(listRes.data);
      return;
    }
    res.json({ ...listRes.data, diagnostics });
  });

  app.get('/api/visual-lab/eligible', async (_req, res) => {
    const result = await callBridge<{
      ok?: boolean;
      items?: { source: SourceForVisualLab; previous: PreviousVisualAnalysis | null }[];
      error?: string;
    }>({ op: 'list_sources_for_visual_lab', mode: 'eligible' });
    if (!result.ok) {
      res.status(httpStatusForBridge(result)).json(result.data);
      return;
    }
    const items = (result.data.items || []).map((entry) => ({
      source: entry.source,
      status: entry.previous?.status ?? 'pending',
      acquisition_method: entry.previous?.acquisition_method ?? null,
      kept_frames_count: entry.previous?.kept_frames_count ?? 0,
      has_ocr: Boolean(entry.previous?.combined_ocr_text?.trim()),
      processed_at: entry.previous?.processed_at ?? null,
      last_error: entry.previous?.last_error ?? null,
    }));
    res.json({ ok: true, items, total: items.length });
  });

  app.post('/api/visual-lab/process-pending', async (req, res) => {
    const force = Boolean(req.body?.force);
    const mode = req.body?.mode === 'eligible' || force ? 'eligible' : 'pending';
    const listRes = await callBridge<{
      ok?: boolean;
      items?: { source: SourceForVisualLab; previous: PreviousVisualAnalysis | null }[];
      error?: string;
    }>({ op: 'list_sources_for_visual_lab', mode });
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
      if (inFlightVisualLab.has(entry.source.id)) {
        skippedBusy += 1;
        continue;
      }
      inFlightVisualLab.add(entry.source.id);
      try {
        const outcome = await processVisualIntelligence(entry.source, {
          capturesDir: CAPTURES_DIR,
          mediaDir: MEDIA_DIR,
          visualLabDir: VISUAL_LAB_DIR,
          previous: entry.previous,
          force,
        });
        const saveRes = await callBridge<{ ok?: boolean; item?: Record<string, unknown> }>({
          op: 'upsert_visual_analysis',
          source_id: entry.source.id,
          ...outcome,
        });
        if (saveRes.ok && saveRes.data.item) items.push(saveRes.data.item);
        if (outcome.status === 'completed') completed += 1;
        else if (outcome.status === 'partial') partial += 1;
        else if (outcome.status === 'unavailable') unavailable += 1;
        else failed += 1;
      } finally {
        inFlightVisualLab.delete(entry.source.id);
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

  app.post('/api/visual-lab/:sourceId/process', async (req, res) => {
    const sourceId = Number(req.params.sourceId);
    if (!Number.isInteger(sourceId) || sourceId <= 0) {
      res.status(400).json({ error: 'Invalid source id.', code: 'invalid_input' });
      return;
    }
    if (inFlightVisualLab.has(sourceId)) {
      res.status(409).json({ error: 'Visual analysis is already running for this source.', code: 'already_running' });
      return;
    }
    const srcRes = await callBridge<{
      ok?: boolean;
      source?: SourceForVisualLab;
      previous?: PreviousVisualAnalysis | null;
      error?: string;
    }>({ op: 'get_source_for_visual_lab', source_id: sourceId });
    if (!srcRes.ok || !srcRes.data.source) {
      res.status(httpStatusForBridge(srcRes)).json(srcRes.data);
      return;
    }

    inFlightVisualLab.add(sourceId);
    try {
      const outcome = await processVisualIntelligence(srcRes.data.source, {
        capturesDir: CAPTURES_DIR,
        mediaDir: MEDIA_DIR,
        visualLabDir: VISUAL_LAB_DIR,
        previous: srcRes.data.previous || null,
        force: Boolean(req.body?.force),
        maxFrames: req.body?.max_frames ? Number(req.body.max_frames) : undefined,
        samplingStrategy: typeof req.body?.sampling_strategy === 'string' ? req.body.sampling_strategy : undefined,
        runOcr: req.body?.run_ocr !== undefined ? Boolean(req.body.run_ocr) : undefined,
      });
      const saveRes = await callBridge({
        op: 'upsert_visual_analysis',
        source_id: sourceId,
        ...outcome,
      });
      res.status(httpStatusForBridge(saveRes)).json(saveRes.data);
    } finally {
      inFlightVisualLab.delete(sourceId);
    }
  });

  app.get('/api/visual-lab/:sourceId/frame/:filename', (req, res) => {
    const sourceId = Number(req.params.sourceId);
    const filename = String(req.params.filename || '');
    if (!Number.isInteger(sourceId) || sourceId <= 0) {
      res.status(400).json({ error: 'Invalid source id.', code: 'invalid_input' });
      return;
    }
    if (!new RegExp(`^source_${sourceId}_frame_\\d{2}\\.jpg$`).test(filename)) {
      res.status(400).json({ error: 'Invalid frame filename.', code: 'invalid_input' });
      return;
    }
    const absPath = resolveConfinedVisualLabPath(VISUAL_LAB_DIR, filename);
    if (!absPath || !fs.existsSync(absPath)) {
      res.status(404).json({ error: 'Frame image not found.', code: 'not_found' });
      return;
    }
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Type', 'image/jpeg');
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(absPath);
  });

  app.get('/api/visual-lab/:sourceId', async (req, res) => {
    const sourceId = Number(req.params.sourceId);
    if (!Number.isInteger(sourceId) || sourceId <= 0) {
      res.status(400).json({ error: 'Invalid source id.', code: 'invalid_input' });
      return;
    }
    const result = await callBridge({ op: 'get_visual_analysis', source_id: sourceId });
    res.status(httpStatusForBridge(result)).json(result.data);
  });

  // Stage 1F: Webpage & Social Content Extraction (Web & Social Lab) routes
  app.get('/api/web-lab', async (req, res) => {
    const result = await callBridge({
      op: 'list_web_extractions',
      status: typeof req.query.status === 'string' ? req.query.status : '',
      provider: typeof req.query.provider === 'string' ? req.query.provider : '',
      q: typeof req.query.q === 'string' ? req.query.q : '',
    });
    res.status(httpStatusForBridge(result)).json(result.data);
  });

  app.get('/api/web-lab/eligible', async (_req, res) => {
    const result = await callBridge<{
      ok?: boolean;
      items?: { source: SourceForWebLab; previous: PreviousWebExtraction | null }[];
      error?: string;
    }>({ op: 'list_sources_for_web_lab', mode: 'eligible' });
    if (!result.ok) {
      res.status(httpStatusForBridge(result)).json(result.data);
      return;
    }
    const items = (result.data.items || []).map((entry) => ({
      source: {
        id: entry.source.id,
        capture_id: entry.source.capture_id,
        platform: entry.source.platform,
        source_type: entry.source.source_type,
        original_input: entry.source.original_input,
        normalized_url: entry.source.normalized_url,
        linked_shortcode: entry.source.linked_shortcode,
        capture_title: entry.source.capture_title,
      },
      status: entry.previous?.status ?? 'pending',
      provider: entry.previous?.provider ?? null,
      word_count: entry.previous?.word_count ?? 0,
      extracted_at: entry.previous?.extracted_at ?? null,
      last_error: entry.previous?.last_error ?? null,
    }));
    res.json({ ok: true, items, total: items.length });
  });

  app.post('/api/web-lab/extract-pending', async (req, res) => {
    const force = Boolean(req.body?.force);
    const mode = req.body?.mode === 'eligible' || force ? 'eligible' : 'pending';
    const listRes = await callBridge<{
      ok?: boolean;
      items?: { source: SourceForWebLab; previous: PreviousWebExtraction | null }[];
      error?: string;
    }>({ op: 'list_sources_for_web_lab', mode });
    if (!listRes.ok) {
      res.status(httpStatusForBridge(listRes)).json(listRes.data);
      return;
    }
    const entries = listRes.data.items || [];
    let extracted = 0;
    let partial = 0;
    let cached = 0;
    let unavailable = 0;
    let failed = 0;
    const items: Record<string, unknown>[] = [];

    for (const entry of entries) {
      if (inFlightWebLab.has(entry.source.id)) continue;
      inFlightWebLab.add(entry.source.id);
      try {
        const outcome = await extractWebOrSocialContent(entry.source, {
          previous: entry.previous,
          force,
          trafilatura: (inp) => runTrafilaturaViaBridge(callBridge, inp),
        });
        if (outcome.cached) {
          cached += 1;
          continue;
        }
        const saveRes = await callBridge<{ ok?: boolean; item?: Record<string, unknown> }>({
          op: 'upsert_web_extraction',
          source_id: entry.source.id,
          ...outcome.payload,
        });
        if (saveRes.ok && saveRes.data.item) items.push(saveRes.data.item);
        if (outcome.payload.status === 'extracted') extracted += 1;
        else if (outcome.payload.status === 'partial') partial += 1;
        else if (outcome.payload.status === 'unavailable') unavailable += 1;
        else failed += 1;
      } finally {
        inFlightWebLab.delete(entry.source.id);
      }
    }

    res.json({
      ok: true,
      mode,
      scanned: entries.length,
      extracted,
      partial,
      cached,
      unavailable,
      failed,
      items,
    });
  });

  app.post('/api/web-lab/:sourceId/extract', async (req, res) => {
    const sourceId = Number(req.params.sourceId);
    if (!Number.isInteger(sourceId) || sourceId <= 0) {
      res.status(400).json({ error: 'Invalid source id.', code: 'invalid_input' });
      return;
    }
    if (inFlightWebLab.has(sourceId)) {
      res.status(409).json({ error: 'Content extraction is already running for this source.', code: 'already_running' });
      return;
    }
    const srcRes = await callBridge<{
      ok?: boolean;
      source?: SourceForWebLab;
      previous?: PreviousWebExtraction | null;
      error?: string;
    }>({ op: 'get_source_for_web_lab', source_id: sourceId });
    if (!srcRes.ok || !srcRes.data.source) {
      res.status(httpStatusForBridge(srcRes)).json(srcRes.data);
      return;
    }

    inFlightWebLab.add(sourceId);
    try {
      const outcome = await extractWebOrSocialContent(srcRes.data.source, {
        previous: srcRes.data.previous || null,
        force: Boolean(req.body?.force),
        trafilatura: (inp) => runTrafilaturaViaBridge(callBridge, inp),
      });
      if (outcome.cached) {
        const existing = await callBridge({ op: 'get_web_extraction', source_id: sourceId });
        res.json({ ...existing.data, cached: true });
        return;
      }
      const saveRes = await callBridge({
        op: 'upsert_web_extraction',
        source_id: sourceId,
        ...outcome.payload,
      });
      res.status(httpStatusForBridge(saveRes)).json({ ...saveRes.data, cached: false });
    } finally {
      inFlightWebLab.delete(sourceId);
    }
  });

  app.get('/api/web-lab/:sourceId', async (req, res) => {
    const sourceId = Number(req.params.sourceId);
    if (!Number.isInteger(sourceId) || sourceId <= 0) {
      res.status(400).json({ error: 'Invalid source id.', code: 'invalid_input' });
      return;
    }
    const result = await callBridge({ op: 'get_web_extraction', source_id: sourceId });
    res.status(httpStatusForBridge(result)).json(result.data);
  });

  // Stage 1G: Repository & Document Extraction (Repo & Doc Lab) routes
  app.get('/api/repo-doc-lab', async (req, res) => {
    const result = await callBridge({
      op: 'list_repo_doc_extractions',
      kind: typeof req.query.kind === 'string' ? req.query.kind : '',
      status: typeof req.query.status === 'string' ? req.query.status : '',
      provider: typeof req.query.provider === 'string' ? req.query.provider : '',
      q: typeof req.query.q === 'string' ? req.query.q : '',
    });
    res.status(httpStatusForBridge(result)).json(result.data);
  });

  app.get('/api/repo-doc-lab/eligible', async (_req, res) => {
    const result = await callBridge<{
      ok?: boolean;
      items?: { source: SourceForRepoDocLab; previous: PreviousRepoDocExtraction | null }[];
      error?: string;
    }>({ op: 'list_sources_for_repo_doc_lab', mode: 'eligible' });
    if (!result.ok) {
      res.status(httpStatusForBridge(result)).json(result.data);
      return;
    }
    const items = (result.data.items || []).map((entry) => ({
      source: {
        id: entry.source.id,
        capture_id: entry.source.capture_id,
        platform: entry.source.platform,
        source_type: entry.source.source_type,
        original_input: entry.source.original_input,
        normalized_url: entry.source.normalized_url,
        linked_shortcode: entry.source.linked_shortcode,
        capture_input_kind: entry.source.capture_input_kind,
        capture_title: entry.source.capture_title,
        capture_original_filename: entry.source.capture_original_filename,
        capture_mime_type: entry.source.capture_mime_type,
      },
      status: entry.previous?.status ?? 'pending',
      kind: entry.source.source_type === 'repository' ? 'repository' : 'document',
      provider: entry.previous?.provider ?? null,
      format_label: entry.previous?.format_label ?? null,
      word_count: entry.previous?.word_count ?? 0,
      file_count: entry.previous?.file_count ?? 0,
      extracted_at: entry.previous?.extracted_at ?? null,
      last_error: entry.previous?.last_error ?? null,
    }));
    res.json({ ok: true, items, total: items.length });
  });

  app.post('/api/repo-doc-lab/extract-pending', async (req, res) => {
    const force = Boolean(req.body?.force);
    const mode = req.body?.mode === 'eligible' || force ? 'eligible' : 'pending';
    const listRes = await callBridge<{
      ok?: boolean;
      items?: { source: SourceForRepoDocLab; previous: PreviousRepoDocExtraction | null }[];
      error?: string;
    }>({ op: 'list_sources_for_repo_doc_lab', mode });
    if (!listRes.ok) {
      res.status(httpStatusForBridge(listRes)).json(listRes.data);
      return;
    }
    const entries = listRes.data.items || [];
    let extracted = 0;
    let partial = 0;
    let cached = 0;
    let unavailable = 0;
    let failed = 0;
    const items: Record<string, unknown>[] = [];

    for (const entry of entries) {
      if (inFlightRepoDocLab.has(entry.source.id)) continue;
      inFlightRepoDocLab.add(entry.source.id);
      try {
        const outcome = await extractRepoOrDocument(entry.source, {
          capturesDir: CAPTURES_DIR,
          previous: entry.previous,
          force,
        });
        if (outcome.cached) {
          cached += 1;
          continue;
        }
        const saveRes = await callBridge<{ ok?: boolean; item?: Record<string, unknown> }>({
          op: 'upsert_repo_doc_extraction',
          source_id: entry.source.id,
          ...outcome.payload,
        });
        if (saveRes.ok && saveRes.data.item) items.push(saveRes.data.item);
        if (outcome.payload.status === 'extracted') extracted += 1;
        else if (outcome.payload.status === 'partial') partial += 1;
        else if (outcome.payload.status === 'unavailable') unavailable += 1;
        else failed += 1;
      } finally {
        inFlightRepoDocLab.delete(entry.source.id);
      }
    }

    res.json({
      ok: true,
      mode,
      scanned: entries.length,
      extracted,
      partial,
      cached,
      unavailable,
      failed,
      items,
    });
  });

  app.post('/api/repo-doc-lab/:sourceId/extract', async (req, res) => {
    const sourceId = Number(req.params.sourceId);
    if (!Number.isInteger(sourceId) || sourceId <= 0) {
      res.status(400).json({ error: 'Invalid source id.', code: 'invalid_input' });
      return;
    }
    if (inFlightRepoDocLab.has(sourceId)) {
      res.status(409).json({ error: 'Extraction is already running for this source.', code: 'already_running' });
      return;
    }
    const srcRes = await callBridge<{
      ok?: boolean;
      source?: SourceForRepoDocLab;
      previous?: PreviousRepoDocExtraction | null;
      error?: string;
    }>({ op: 'get_source_for_repo_doc_lab', source_id: sourceId });
    if (!srcRes.ok || !srcRes.data.source) {
      res.status(httpStatusForBridge(srcRes)).json(srcRes.data);
      return;
    }

    inFlightRepoDocLab.add(sourceId);
    try {
      const outcome = await extractRepoOrDocument(srcRes.data.source, {
        capturesDir: CAPTURES_DIR,
        previous: srcRes.data.previous || null,
        force: Boolean(req.body?.force),
      });
      if (outcome.cached) {
        const existing = await callBridge({ op: 'get_repo_doc_extraction', source_id: sourceId });
        res.json({ ...existing.data, cached: true });
        return;
      }
      const saveRes = await callBridge({
        op: 'upsert_repo_doc_extraction',
        source_id: sourceId,
        ...outcome.payload,
      });
      res.status(httpStatusForBridge(saveRes)).json({ ...saveRes.data, cached: false });
    } finally {
      inFlightRepoDocLab.delete(sourceId);
    }
  });

  app.get('/api/repo-doc-lab/:sourceId', async (req, res) => {
    const sourceId = Number(req.params.sourceId);
    if (!Number.isInteger(sourceId) || sourceId <= 0) {
      res.status(400).json({ error: 'Invalid source id.', code: 'invalid_input' });
      return;
    }
    const result = await callBridge({ op: 'get_repo_doc_extraction', source_id: sourceId });
    res.status(httpStatusForBridge(result)).json(result.data);
  });

  // Stage 1H: Unified Content Understanding Lab routes
  app.get('/api/understanding-lab', async (req, res) => {
    const result = await callBridge({
      op: 'list_understandings',
      status: typeof req.query.status === 'string' ? req.query.status : '',
      topic: typeof req.query.topic === 'string' ? req.query.topic : '',
      category: typeof req.query.category === 'string' ? req.query.category : '',
      q: typeof req.query.q === 'string' ? req.query.q : '',
    });
    if (!result.ok) {
      res.status(httpStatusForBridge(result)).json(result.data);
      return;
    }
    res.json({
      ...result.data,
      diagnostics: getUnderstandingDiagnostics(),
    });
  });

  app.get('/api/understanding-lab/eligible', async (_req, res) => {
    const result = await callBridge<{
      ok?: boolean;
      items?: { source: SourceSignalsBundle; previous: PreviousUnderstanding | null }[];
      error?: string;
    }>({ op: 'list_sources_for_understanding_lab', mode: 'all' });
    if (!result.ok) {
      res.status(httpStatusForBridge(result)).json(result.data);
      return;
    }
    const items = (result.data.items || []).map((entry) => {
      const s = entry.source;
      const availableSignals: string[] = [];
      if (s.meta_title || s.meta_description) availableSignals.push('metadata');
      if (s.transcript || s.ig_transcript) availableSignals.push('transcript');
      if (s.ocr_text || s.ig_ocr_text) availableSignals.push('ocr');
      if (s.web_clean_text || s.web_excerpt) availableSignals.push('web');
      if (s.rd_clean_text) availableSignals.push(s.rd_kind === 'repository' ? 'repo' : 'doc');
      if (s.ig_caption) availableSignals.push('caption');
      return {
        source: {
          id: s.source_id,
          capture_id: s.capture_id,
          platform: s.platform,
          source_type: s.source_type,
          original_input: s.original_input,
          normalized_url: s.normalized_url,
          linked_shortcode: s.linked_shortcode,
          capture_title: s.capture_title,
          capture_original_filename: s.capture_original_filename,
        },
        available_signals: availableSignals,
        status: entry.previous?.status ?? 'pending',
        total_input_words: entry.previous?.total_input_words ?? 0,
        summary_provider: entry.previous?.summary_provider ?? null,
        analyzed_at: entry.previous?.analyzed_at ?? null,
        last_error: entry.previous?.last_error ?? null,
      };
    });
    res.json({ ok: true, items, total: items.length });
  });

  app.post('/api/understanding-lab/analyze-pending', async (req, res) => {
    const force = Boolean(req.body?.force);
    const mode = req.body?.mode === 'all' || force ? 'all' : 'pending';
    const listRes = await callBridge<{
      ok?: boolean;
      items?: { source: SourceSignalsBundle; previous: PreviousUnderstanding | null }[];
      error?: string;
    }>({ op: 'list_sources_for_understanding_lab', mode });
    if (!listRes.ok) {
      res.status(httpStatusForBridge(listRes)).json(listRes.data);
      return;
    }
    const entries = listRes.data.items || [];
    let completed = 0;
    let partial = 0;
    let insufficient = 0;
    let cached = 0;
    let failed = 0;
    const items: Record<string, unknown>[] = [];

    for (const entry of entries) {
      if (inFlightUnderstandingLab.has(entry.source.source_id)) continue;
      inFlightUnderstandingLab.add(entry.source.source_id);
      try {
        const outcome = await analyzeContentUnderstanding(entry.source, {
          previous: entry.previous,
          force,
        });
        if (outcome.cached) {
          cached += 1;
          continue;
        }
        const saveRes = await callBridge<{ ok?: boolean; item?: Record<string, unknown> }>({
          op: 'upsert_understanding',
          source_id: entry.source.source_id,
          ...outcome.payload,
        });
        if (saveRes.ok && saveRes.data.item) items.push(saveRes.data.item);
        if (outcome.payload.status === 'completed') completed += 1;
        else if (outcome.payload.status === 'partial') partial += 1;
        else if (outcome.payload.status === 'insufficient_content') insufficient += 1;
        else failed += 1;
      } finally {
        inFlightUnderstandingLab.delete(entry.source.source_id);
      }
    }

    res.json({
      ok: true,
      mode,
      scanned: entries.length,
      completed,
      partial,
      insufficient,
      cached,
      failed,
      items,
    });
  });

  app.post('/api/understanding-lab/:sourceId/analyze', async (req, res) => {
    const sourceId = Number(req.params.sourceId);
    if (!Number.isInteger(sourceId) || sourceId <= 0) {
      res.status(400).json({ error: 'Invalid source id.', code: 'invalid_input' });
      return;
    }
    if (inFlightUnderstandingLab.has(sourceId)) {
      res.status(409).json({ error: 'Content understanding is already running for this source.', code: 'already_running' });
      return;
    }
    const srcRes = await callBridge<{
      ok?: boolean;
      source?: SourceSignalsBundle;
      previous?: PreviousUnderstanding | null;
      error?: string;
    }>({ op: 'get_source_for_understanding_lab', source_id: sourceId });
    if (!srcRes.ok || !srcRes.data.source) {
      res.status(httpStatusForBridge(srcRes)).json(srcRes.data);
      return;
    }

    inFlightUnderstandingLab.add(sourceId);
    try {
      const outcome = await analyzeContentUnderstanding(srcRes.data.source, {
        previous: srcRes.data.previous || null,
        force: Boolean(req.body?.force),
      });
      if (outcome.cached) {
        const existing = await callBridge({ op: 'get_understanding', source_id: sourceId });
        res.json({ ...existing.data, cached: true });
        return;
      }
      const saveRes = await callBridge({
        op: 'upsert_understanding',
        source_id: sourceId,
        ...outcome.payload,
      });
      res.status(httpStatusForBridge(saveRes)).json({ ...saveRes.data, cached: false });
    } finally {
      inFlightUnderstandingLab.delete(sourceId);
    }
  });

  app.get('/api/understanding-lab/:sourceId', async (req, res) => {
    const sourceId = Number(req.params.sourceId);
    if (!Number.isInteger(sourceId) || sourceId <= 0) {
      res.status(400).json({ error: 'Invalid source id.', code: 'invalid_input' });
      return;
    }
    const result = await callBridge({ op: 'get_understanding', source_id: sourceId });
    res.status(httpStatusForBridge(result)).json(result.data);
  });

  // Stage 1I: Unified Processing Pipeline routes (Stages 1A–1H, stops before Stage 2)
  const pipelineDeps: PipelineDeps = {
    capturesDir: CAPTURES_DIR,
    mediaDir: MEDIA_DIR,
    mediaLabDir: MEDIA_LAB_DIR,
    visualLabDir: VISUAL_LAB_DIR,
    callBridge,
  };

  app.get('/api/pipeline', async (req, res) => {
    const result = await callBridge({
      op: 'list_pipeline_runs',
      status: typeof req.query.status === 'string' ? req.query.status : '',
      q: typeof req.query.q === 'string' ? req.query.q : '',
    });
    if (!result.ok) {
      res.status(httpStatusForBridge(result)).json(result.data);
      return;
    }
    res.json({
      ...result.data,
      stage_definitions: PIPELINE_STAGES,
      active_capture_ids: [...inFlightPipelineCaptures],
    });
  });

  app.get('/api/pipeline/runs/:runId', async (req, res) => {
    const runId = Number(req.params.runId);
    if (!Number.isInteger(runId) || runId <= 0) {
      res.status(400).json({ error: 'Invalid pipeline run id.', code: 'invalid_input' });
      return;
    }
    const result = await callBridge({ op: 'get_pipeline_run', run_id: runId });
    res.status(httpStatusForBridge(result)).json(result.data);
  });

  app.post('/api/pipeline/recover', async (_req, res) => {
    const out = await recoverStaleRuns(pipelineDeps);
    res.json({ ok: true, ...out });
  });

  async function runWithConcurrency<T>(
    items: T[],
    concurrency: number,
    worker: (item: T) => Promise<void>
  ): Promise<void> {
    if (items.length === 0) return;
    const limit = Math.max(1, Math.min(concurrency, items.length));
    let nextIdx = 0;
    const runners = Array.from({ length: limit }, async () => {
      while (true) {
        const current = nextIdx++;
        if (current >= items.length) break;
        await worker(items[current]);
      }
    });
    await Promise.allSettled(runners);
  }

  app.post('/api/pipeline/run-batch', (req, res) => {
    const rawIds: unknown[] = Array.isArray(req.body?.capture_ids) ? req.body.capture_ids : [];
    const force = Boolean(req.body?.force);
    const trigger = req.body?.trigger === 'batch' ? 'batch' : 'manual';
    const seen = new Set<number>();
    const validIds: number[] = [];
    for (const raw of rawIds) {
      const id = Number(raw);
      if (Number.isInteger(id) && id > 0 && !seen.has(id)) {
        seen.add(id);
        validIds.push(id);
      }
    }
    if (validIds.length === 0) {
      res.status(400).json({ error: 'Provide at least one valid capture_id.', code: 'invalid_input' });
      return;
    }

    const startedIds: number[] = [];
    const alreadyRunningIds: number[] = [];
    for (const cid of validIds) {
      if (inFlightPipelineCaptures.has(cid) || queuedPipelineCaptures.has(cid)) {
        alreadyRunningIds.push(cid);
        continue;
      }
      queuedPipelineCaptures.add(cid);
      startedIds.push(cid);
    }

    res.status(202).json({
      ok: true,
      started_ids: startedIds,
      already_running_ids: alreadyRunningIds,
      active_capture_ids: [...inFlightPipelineCaptures, ...queuedPipelineCaptures],
    });

    if (startedIds.length > 0) {
      const maxParallel = Math.min(3, startedIds.length);
      void runWithConcurrency(startedIds, maxParallel, async (captureId) => {
        queuedPipelineCaptures.delete(captureId);
        inFlightPipelineCaptures.add(captureId);
        try {
          await runUnifiedPipeline(pipelineDeps, captureId, {
            force,
            trigger,
          });
        } catch (err) {
          console.error(`[pipeline/run-batch] capture #${captureId} failed:`, err);
        } finally {
          inFlightPipelineCaptures.delete(captureId);
        }
      });
    }
  });

  app.post('/api/pipeline/run-all', async (req, res) => {
    const force = Boolean(req.body?.force);
    const mode = req.body?.mode === 'all' || force ? 'all' : 'pending';
    const listRes = await callBridge<{
      captures?: { capture_id: number; latest_run_status: string }[];
    }>({ op: 'list_pipeline_runs' });
    if (!listRes.ok) {
      res.status(httpStatusForBridge(listRes)).json(listRes.data);
      return;
    }
    const allCaps = listRes.data.captures || [];
    const targets =
      mode === 'all'
        ? allCaps
        : allCaps.filter((c) => c.latest_run_status === 'never_run' || c.latest_run_status === 'failed' || c.latest_run_status === 'blocked');

    let completed = 0;
    let partial = 0;
    let idempotent = 0;
    let failed = 0;
    let skippedBusy = 0;
    const runs: Record<string, unknown>[] = [];

    const maxParallel = Math.min(3, Math.max(1, targets.length));
    await runWithConcurrency(targets, maxParallel, async (c) => {
      if (inFlightPipelineCaptures.has(c.capture_id) || queuedPipelineCaptures.has(c.capture_id)) {
        skippedBusy += 1;
        return;
      }
      inFlightPipelineCaptures.add(c.capture_id);
      try {
        const out = await runUnifiedPipeline(pipelineDeps, c.capture_id, {
          force,
          trigger: 'batch',
        });
        if (out.run) runs.push(out.run);
        if (out.idempotent_hit) idempotent += 1;
        else if (!out.ok || out.run?.status === 'failed' || out.run?.status === 'blocked') failed += 1;
        else if (out.run?.status === 'partial') partial += 1;
        else completed += 1;
      } catch {
        failed += 1;
      } finally {
        inFlightPipelineCaptures.delete(c.capture_id);
      }
    });

    res.json({
      ok: true,
      mode,
      scanned: targets.length,
      completed,
      partial,
      idempotent,
      failed,
      skipped_busy: skippedBusy,
      runs,
    });
  });

  app.post('/api/pipeline/run/:captureId', async (req, res) => {
    const captureId = Number(req.params.captureId);
    if (!Number.isInteger(captureId) || captureId <= 0) {
      res.status(400).json({ error: 'Invalid capture id.', code: 'invalid_input' });
      return;
    }
    if (inFlightPipelineCaptures.has(captureId)) {
      res.status(409).json({ error: 'Pipeline is already running for this capture.', code: 'already_running' });
      return;
    }
    const headerKey = typeof req.headers['idempotency-key'] === 'string' ? req.headers['idempotency-key'] : null;
    const bodyKey = typeof req.body?.idempotency_key === 'string' ? req.body.idempotency_key : null;
    const idempotencyKey = (headerKey || bodyKey || '').trim().slice(0, 160) || null;
    const force = Boolean(req.body?.force);

    inFlightPipelineCaptures.add(captureId);
    try {
      const out = await runUnifiedPipeline(pipelineDeps, captureId, {
        force,
        trigger: 'manual',
        idempotencyKey,
      });
      if (!out.ok) {
        const statusCode = out.code === 'not_found' ? 404 : 500;
        res.status(statusCode).json({ ok: false, error: out.error, code: out.code });
        return;
      }
      res.status(out.idempotent_hit ? 200 : 201).json({
        ok: true,
        idempotent_hit: out.idempotent_hit,
        run: out.run,
      });
    } finally {
      inFlightPipelineCaptures.delete(captureId);
    }
  });

  app.post('/api/pipeline/runs/:runId/retry', async (req, res) => {
    const runId = Number(req.params.runId);
    if (!Number.isInteger(runId) || runId <= 0) {
      res.status(400).json({ error: 'Invalid pipeline run id.', code: 'invalid_input' });
      return;
    }
    const rawStage = typeof req.body?.stage === 'string' ? req.body.stage.trim() : '';
    let stage: PipelineStage | null = null;
    if (rawStage) {
      if (!(rawStage in STAGE_DEF_MAP)) {
        res.status(400).json({ error: `Unknown pipeline stage: ${rawStage}`, code: 'invalid_input' });
        return;
      }
      stage = rawStage as PipelineStage;
    }
    const existing = await callBridge<{ run?: { capture_id: number } }>({ op: 'get_pipeline_run', run_id: runId });
    if (!existing.ok || !existing.data.run) {
      res.status(httpStatusForBridge(existing)).json(existing.data);
      return;
    }
    const captureId = existing.data.run.capture_id;
    if (inFlightPipelineCaptures.has(captureId)) {
      res.status(409).json({ error: 'Pipeline is already running for this capture.', code: 'already_running' });
      return;
    }
    inFlightPipelineCaptures.add(captureId);
    try {
      const out = await retryPipelineRun(pipelineDeps, runId, {
        stage,
        force: Boolean(req.body?.force),
      });
      if (!out.ok) {
        res.status(out.code === 'not_found' ? 404 : 500).json({ ok: false, error: out.error, code: out.code });
        return;
      }
      res.json({ ok: true, run: out.run });
    } finally {
      inFlightPipelineCaptures.delete(captureId);
    }
  });

  app.post('/api/pipeline/runs/:runId/cancel', async (req, res) => {
    const runId = Number(req.params.runId);
    if (!Number.isInteger(runId) || runId <= 0) {
      res.status(400).json({ error: 'Invalid pipeline run id.', code: 'invalid_input' });
      return;
    }
    const out = await cancelPipelineRun(pipelineDeps, runId);
    if (!out.ok) {
      res.status(404).json({ ok: false, error: out.error || 'Pipeline run not found.', code: 'not_found' });
      return;
    }
    res.json({ ok: true, run_id: runId, cancelled_active: out.cancelled_active });
  });

  // Stage 2A: Explicit Resource Discovery Lab routes
  app.get('/api/discovery-lab', async (req, res) => {
    const result = await callBridge<Record<string, unknown>>({
      op: 'list_explicit_discoveries',
      status: typeof req.query.status === 'string' ? req.query.status : '',
      resource_type: typeof req.query.resource_type === 'string' ? req.query.resource_type : '',
      signal: typeof req.query.signal === 'string' ? req.query.signal : '',
      q: typeof req.query.q === 'string' ? req.query.q : '',
    });
    if (!result.ok) {
      res.status(httpStatusForBridge(result)).json(result.data);
      return;
    }
    res.json({
      ...result.data,
      diagnostics: getExplicitDiscoveryDiagnostics(),
    });
  });

  app.get('/api/discovery-lab/eligible', async (_req, res) => {
    const result = await callBridge<{
      ok?: boolean;
      items?: { bundle: DiscoverySignalBundle; previous: PreviousExplicitDiscovery | null }[];
      error?: string;
    }>({ op: 'list_sources_for_explicit_discovery', mode: 'all' });
    if (!result.ok) {
      res.status(httpStatusForBridge(result)).json(result.data);
      return;
    }
    const items = (result.data.items || []).map(({ bundle, previous }) => {
      const available_signals: string[] = [];
      if (bundle.capture_title || bundle.capture_notes || bundle.normalized_url) available_signals.push('capture');
      if (bundle.meta_title || bundle.meta_description || bundle.meta_author) available_signals.push('metadata');
      if (bundle.transcript) available_signals.push('transcript');
      if (bundle.ocr_text || bundle.visual_frames?.length) available_signals.push('ocr');
      if (bundle.web_clean_text || bundle.web_links?.length) available_signals.push('web_content');
      if (bundle.rd_kind === 'repository' && (bundle.rd_clean_text || bundle.rd_links?.length || bundle.rd_repo_full_name)) {
        available_signals.push('repository');
      } else if (bundle.rd_kind === 'document' && (bundle.rd_clean_text || bundle.rd_links?.length)) {
        available_signals.push('document');
      }
      if (bundle.ig_caption || bundle.ig_transcript || bundle.ig_ocr_text) available_signals.push('instagram_item');
      if (bundle.cu_mentioned_urls?.length) available_signals.push('understanding');
      return {
        source: {
          id: bundle.source_id,
          capture_id: bundle.capture_id,
          platform: bundle.platform,
          source_type: bundle.source_type,
          original_input: bundle.original_input,
          normalized_url: bundle.normalized_url,
          linked_shortcode: bundle.linked_shortcode,
          capture_title: bundle.capture_title,
          capture_original_filename: bundle.capture_original_filename,
        },
        available_signals,
        status: previous?.status ?? 'pending',
        resource_count: previous?.resource_count ?? 0,
        discovered_at: previous?.discovered_at ?? null,
      };
    });
    res.json({ ok: true, items, total: items.length });
  });

  app.get('/api/discovery-lab/resources', async (req, res) => {
    const rawSid = typeof req.query.source_id === 'string' ? req.query.source_id.trim() : '';
    let sourceId: number | null = null;
    if (rawSid) {
      const parsed = Number(rawSid);
      if (!Number.isInteger(parsed) || parsed <= 0) {
        res.status(400).json({ error: 'Invalid source_id filter.', code: 'invalid_input' });
        return;
      }
      sourceId = parsed;
    }
    const result = await callBridge({
      op: 'list_explicit_resources_flat',
      resource_type: typeof req.query.resource_type === 'string' ? req.query.resource_type : '',
      signal: typeof req.query.signal === 'string' ? req.query.signal : '',
      method: typeof req.query.method === 'string' ? req.query.method : '',
      source_id: sourceId,
      shared_only: req.query.shared_only === 'true' || req.query.shared_only === '1',
      q: typeof req.query.q === 'string' ? req.query.q : '',
    });
    res.status(httpStatusForBridge(result)).json(result.data);
  });

  app.post('/api/discovery-lab/discover-pending', async (req, res) => {
    const force = Boolean(req.body?.force);
    const mode = req.body?.mode === 'all' || force ? 'all' : 'pending';
    const useLocalNer = req.body?.use_local_ner !== false;
    const listRes = await callBridge<{
      ok?: boolean;
      items?: { bundle: DiscoverySignalBundle; previous: PreviousExplicitDiscovery | null }[];
      error?: string;
    }>({ op: 'list_sources_for_explicit_discovery', mode });
    if (!listRes.ok) {
      res.status(httpStatusForBridge(listRes)).json(listRes.data);
      return;
    }

    const entries = listRes.data.items || [];
    let completed = 0;
    let partial = 0;
    let noResources = 0;
    let cached = 0;
    let failed = 0;
    let skippedBusy = 0;
    const items: Record<string, unknown>[] = [];

    for (const entry of entries) {
      const sid = entry.bundle.source_id;
      if (inFlightDiscoveryLab.has(sid)) {
        skippedBusy += 1;
        continue;
      }
      inFlightDiscoveryLab.add(sid);
      try {
        const outcome = await runExplicitResourceDiscovery(entry.bundle, {
          previous: entry.previous,
          force,
          useLocalNer,
        });
        if (outcome.cached || !outcome.payload) {
          cached += 1;
          continue;
        }
        const saveRes = await callBridge<{ ok?: boolean; item?: Record<string, unknown> }>({
          op: 'upsert_explicit_discovery',
          source_id: sid,
          ...outcome.payload,
        });
        if (saveRes.ok && saveRes.data.item) items.push(saveRes.data.item);
        if (outcome.payload.status === 'completed') completed += 1;
        else if (outcome.payload.status === 'partial') partial += 1;
        else if (outcome.payload.status === 'no_resources') noResources += 1;
        else failed += 1;
      } finally {
        inFlightDiscoveryLab.delete(sid);
      }
    }

    res.json({
      ok: true,
      mode,
      scanned: entries.length,
      completed,
      partial,
      no_resources: noResources,
      cached,
      failed,
      skipped_busy: skippedBusy,
      items,
    });
  });

  app.post('/api/discovery-lab/:sourceId/discover', async (req, res) => {
    const sourceId = Number(req.params.sourceId);
    if (!Number.isInteger(sourceId) || sourceId <= 0) {
      res.status(400).json({ error: 'Invalid source id.', code: 'invalid_input' });
      return;
    }
    if (inFlightDiscoveryLab.has(sourceId)) {
      res.status(409).json({ error: 'Explicit resource discovery is already running for this source.', code: 'already_running' });
      return;
    }
    const srcRes = await callBridge<{
      ok?: boolean;
      bundle?: DiscoverySignalBundle;
      previous?: PreviousExplicitDiscovery | null;
      error?: string;
    }>({ op: 'get_source_for_explicit_discovery', source_id: sourceId });
    if (!srcRes.ok || !srcRes.data.bundle) {
      res.status(httpStatusForBridge(srcRes)).json(srcRes.data);
      return;
    }

    inFlightDiscoveryLab.add(sourceId);
    try {
      const outcome = await runExplicitResourceDiscovery(srcRes.data.bundle, {
        previous: srcRes.data.previous || null,
        force: Boolean(req.body?.force),
        useLocalNer: req.body?.use_local_ner !== false,
      });
      if (outcome.cached || !outcome.payload) {
        const existing = await callBridge({ op: 'get_explicit_discovery', source_id: sourceId });
        res.status(httpStatusForBridge(existing)).json({ ...existing.data, cached: true });
        return;
      }
      const saveRes = await callBridge({
        op: 'upsert_explicit_discovery',
        source_id: sourceId,
        ...outcome.payload,
      });
      res.status(httpStatusForBridge(saveRes)).json({ ...saveRes.data, cached: false });
    } finally {
      inFlightDiscoveryLab.delete(sourceId);
    }
  });

  app.get('/api/discovery-lab/:sourceId', async (req, res) => {
    const sourceId = Number(req.params.sourceId);
    if (!Number.isInteger(sourceId) || sourceId <= 0) {
      res.status(400).json({ error: 'Invalid source id.', code: 'invalid_input' });
      return;
    }
    const result = await callBridge({ op: 'get_explicit_discovery', source_id: sourceId });
    res.status(httpStatusForBridge(result)).json(result.data);
  });

  // Stage 2B: Entity Recognition, Normalization & Deduplication Lab routes
  app.get('/api/entity-lab', async (req, res) => {
    const result = await callBridge<Record<string, unknown>>({
      op: 'list_entity_recognitions',
      status: typeof req.query.status === 'string' ? req.query.status : '',
      category: typeof req.query.category === 'string' ? req.query.category : '',
      signal: typeof req.query.signal === 'string' ? req.query.signal : '',
      q: typeof req.query.q === 'string' ? req.query.q : '',
    });
    if (!result.ok) {
      res.status(httpStatusForBridge(result)).json(result.data);
      return;
    }
    res.json({
      ...result.data,
      diagnostics: getEntityRecognitionDiagnostics(),
    });
  });

  app.get('/api/entity-lab/eligible', async (_req, res) => {
    const result = await callBridge<{
      ok?: boolean;
      items?: { bundle: EntityRecognitionBundle; previous: PreviousEntityRun | null }[];
      error?: string;
    }>({ op: 'list_sources_for_entity_lab', mode: 'all' });
    if (!result.ok) {
      res.status(httpStatusForBridge(result)).json(result.data);
      return;
    }
    const items = (result.data.items || []).map(({ bundle, previous }) => {
      const available_signals: string[] = [];
      if (bundle.capture_title || bundle.capture_notes || bundle.normalized_url) available_signals.push('capture');
      if (bundle.meta_title || bundle.meta_description || bundle.meta_author || bundle.meta_site_name) available_signals.push('metadata');
      if (bundle.transcript) available_signals.push('transcript');
      if (bundle.ocr_text || bundle.visual_frames?.length) available_signals.push('ocr');
      if (bundle.web_clean_text || bundle.web_author || bundle.web_title) available_signals.push('web_content');
      if (bundle.rd_kind === 'repository' && (bundle.rd_clean_text || bundle.rd_owner_or_author || bundle.rd_repo_full_name)) {
        available_signals.push('repository');
      } else if (bundle.rd_kind === 'document' && (bundle.rd_clean_text || bundle.rd_title)) {
        available_signals.push('document');
      }
      if (bundle.ig_caption || bundle.ig_transcript || bundle.ig_ocr_text || bundle.ig_author) available_signals.push('instagram_item');
      if (bundle.explicit_resources?.length) available_signals.push('explicit_resource');
      if (
        bundle.cu_entities?.people?.length ||
        bundle.cu_entities?.organizations?.length ||
        bundle.cu_entities?.locations?.length
      ) {
        available_signals.push('understanding');
      }
      return {
        source: {
          id: bundle.source_id,
          capture_id: bundle.capture_id,
          platform: bundle.platform,
          source_type: bundle.source_type,
          original_input: bundle.original_input,
          normalized_url: bundle.normalized_url,
          linked_shortcode: bundle.linked_shortcode,
          capture_title: bundle.capture_title,
          capture_original_filename: bundle.capture_original_filename,
        },
        available_signals,
        status: previous?.status ?? 'pending',
        entity_count: previous?.entity_count ?? 0,
        recognized_at: previous?.recognized_at ?? null,
      };
    });
    res.json({ ok: true, items, total: items.length });
  });

  app.get('/api/entity-lab/canonical', async (req, res) => {
    const result = await callBridge({
      op: 'list_canonical_entities',
      category: typeof req.query.category === 'string' ? req.query.category : '',
      signal: typeof req.query.signal === 'string' ? req.query.signal : '',
      verification_status: typeof req.query.verification_status === 'string' ? req.query.verification_status : '',
      multi_source_only: req.query.multi_source_only === 'true' || req.query.multi_source_only === '1',
      q: typeof req.query.q === 'string' ? req.query.q : '',
    });
    res.status(httpStatusForBridge(result)).json(result.data);
  });

  app.get('/api/entity-lab/dedup-logs', async (req, res) => {
    const result = await callBridge({
      op: 'list_entity_dedup_logs',
      reason: typeof req.query.reason === 'string' ? req.query.reason : '',
      q: typeof req.query.q === 'string' ? req.query.q : '',
    });
    res.status(httpStatusForBridge(result)).json(result.data);
  });

  app.put('/api/entity-lab/canonical/:id', async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid canonical entity id.', code: 'invalid_input' });
      return;
    }
    const payload: Record<string, unknown> = { op: 'update_canonical_entity', id };
    if (typeof req.body?.verification_status === 'string') {
      payload.verification_status = req.body.verification_status.trim();
    }
    if (typeof req.body?.canonical_name === 'string') {
      payload.canonical_name = req.body.canonical_name.trim();
    }
    if (typeof req.body?.category === 'string') {
      payload.category = req.body.category.trim();
    }
    const result = await callBridge(payload);
    res.status(httpStatusForBridge(result)).json(result.data);
  });

  app.post('/api/entity-lab/canonical/merge', async (req, res) => {
    const sourceEntityId = Number(req.body?.source_entity_id);
    const targetEntityId = Number(req.body?.target_entity_id);
    if (!Number.isInteger(sourceEntityId) || sourceEntityId <= 0 || !Number.isInteger(targetEntityId) || targetEntityId <= 0) {
      res.status(400).json({ error: 'Valid source_entity_id and target_entity_id are required.', code: 'invalid_input' });
      return;
    }
    const result = await callBridge({
      op: 'merge_canonical_entities',
      source_entity_id: sourceEntityId,
      target_entity_id: targetEntityId,
    });
    res.status(httpStatusForBridge(result)).json(result.data);
  });

  app.post('/api/entity-lab/recognize-pending', async (req, res) => {
    const force = Boolean(req.body?.force);
    const mode = req.body?.mode === 'all' || force ? 'all' : 'pending';
    const listRes = await callBridge<{
      ok?: boolean;
      items?: { bundle: EntityRecognitionBundle; previous: PreviousEntityRun | null }[];
      error?: string;
    }>({ op: 'list_sources_for_entity_lab', mode });
    if (!listRes.ok) {
      res.status(httpStatusForBridge(listRes)).json(listRes.data);
      return;
    }

    const entries = listRes.data.items || [];
    let completed = 0;
    let partial = 0;
    let noEntities = 0;
    let cached = 0;
    let failed = 0;
    let skippedBusy = 0;
    const items: Record<string, unknown>[] = [];

    for (const entry of entries) {
      const sid = entry.bundle.source_id;
      if (inFlightEntityLab.has(sid)) {
        skippedBusy += 1;
        continue;
      }
      inFlightEntityLab.add(sid);
      try {
        const outcome = await runEntityRecognition(entry.bundle, {
          previous: entry.previous,
          force,
        });
        if (outcome.cached || !outcome.payload) {
          cached += 1;
          continue;
        }
        const saveRes = await callBridge<{ ok?: boolean; item?: Record<string, unknown> }>({
          op: 'upsert_entity_recognition',
          source_id: sid,
          ...outcome.payload,
        });
        if (saveRes.ok && saveRes.data.item) items.push(saveRes.data.item);
        if (outcome.payload.status === 'completed') completed += 1;
        else if (outcome.payload.status === 'partial') partial += 1;
        else if (outcome.payload.status === 'no_entities') noEntities += 1;
        else failed += 1;
      } finally {
        inFlightEntityLab.delete(sid);
      }
    }

    res.json({
      ok: true,
      mode,
      scanned: entries.length,
      completed,
      partial,
      no_entities: noEntities,
      cached,
      failed,
      skipped_busy: skippedBusy,
      items,
    });
  });

  app.post('/api/entity-lab/:sourceId/recognize', async (req, res) => {
    const sourceId = Number(req.params.sourceId);
    if (!Number.isInteger(sourceId) || sourceId <= 0) {
      res.status(400).json({ error: 'Invalid source id.', code: 'invalid_input' });
      return;
    }
    if (inFlightEntityLab.has(sourceId)) {
      res.status(409).json({ error: 'Entity recognition is already running for this source.', code: 'already_running' });
      return;
    }
    const srcRes = await callBridge<{
      ok?: boolean;
      bundle?: EntityRecognitionBundle;
      previous?: PreviousEntityRun | null;
      error?: string;
    }>({ op: 'get_source_for_entity_lab', source_id: sourceId });
    if (!srcRes.ok || !srcRes.data.bundle) {
      res.status(httpStatusForBridge(srcRes)).json(srcRes.data);
      return;
    }

    inFlightEntityLab.add(sourceId);
    try {
      const outcome = await runEntityRecognition(srcRes.data.bundle, {
        previous: srcRes.data.previous || null,
        force: Boolean(req.body?.force),
      });
      if (outcome.cached || !outcome.payload) {
        const existing = await callBridge({ op: 'get_entity_recognition', source_id: sourceId });
        res.status(httpStatusForBridge(existing)).json({ ...existing.data, cached: true });
        return;
      }
      const saveRes = await callBridge({
        op: 'upsert_entity_recognition',
        source_id: sourceId,
        ...outcome.payload,
      });
      res.status(httpStatusForBridge(saveRes)).json({ ...saveRes.data, cached: false });
    } finally {
      inFlightEntityLab.delete(sourceId);
    }
  });

  app.get('/api/entity-lab/:sourceId', async (req, res) => {
    const sourceId = Number(req.params.sourceId);
    if (!Number.isInteger(sourceId) || sourceId <= 0) {
      res.status(400).json({ error: 'Invalid source id.', code: 'invalid_input' });
      return;
    }
    const result = await callBridge({ op: 'get_entity_recognition', source_id: sourceId });
    res.status(httpStatusForBridge(result)).json(result.data);
  });

  // Stage 2C: Implicit Resource Discovery Lab routes
  app.get('/api/implicit-lab', async (req, res) => {
    const result = await callBridge<Record<string, unknown>>({
      op: 'list_implicit_discoveries',
      status: typeof req.query.status === 'string' ? req.query.status : '',
      inference_type: typeof req.query.inference_type === 'string' ? req.query.inference_type : '',
      resource_type: typeof req.query.resource_type === 'string' ? req.query.resource_type : '',
      q: typeof req.query.q === 'string' ? req.query.q : '',
    });
    if (!result.ok) {
      res.status(httpStatusForBridge(result)).json(result.data);
      return;
    }
    res.json({
      ...result.data,
      diagnostics: getImplicitDiscoveryDiagnostics(),
    });
  });

  app.get('/api/implicit-lab/eligible', async (_req, res) => {
    const result = await callBridge<{
      ok?: boolean;
      items?: { bundle: ImplicitDiscoveryBundle; previous: PreviousImplicitRun | null }[];
      error?: string;
    }>({ op: 'list_sources_for_implicit_lab', mode: 'all' });
    if (!result.ok) {
      res.status(httpStatusForBridge(result)).json(result.data);
      return;
    }
    const items = (result.data.items || []).map(({ bundle, previous }) => {
      const available_signals: string[] = [];
      if (bundle.recognized_entities?.length) available_signals.push('entity_graph');
      if (bundle.explicit_resources?.length) available_signals.push('explicit_resource');
      if (bundle.meta_title || bundle.meta_description || bundle.meta_author_url) available_signals.push('metadata');
      if (bundle.transcript) available_signals.push('transcript');
      if (bundle.ocr_text) available_signals.push('ocr');
      if (bundle.web_clean_text) available_signals.push('web_content');
      if (bundle.rd_kind === 'repository' && (bundle.rd_clean_text || bundle.rd_topics?.length || bundle.rd_manifests?.length)) {
        available_signals.push('repository');
      } else if (bundle.rd_kind === 'document' && bundle.rd_clean_text) {
        available_signals.push('document');
      }
      if (bundle.ig_caption || bundle.ig_transcript) available_signals.push('instagram_item');
      if (bundle.cu_brief_summary || bundle.cu_topics?.length) available_signals.push('understanding');
      return {
        source: {
          id: bundle.source_id,
          capture_id: bundle.capture_id,
          platform: bundle.platform,
          source_type: bundle.source_type,
          original_input: bundle.original_input,
          normalized_url: bundle.normalized_url,
          linked_shortcode: bundle.linked_shortcode,
          capture_title: bundle.capture_title,
          capture_original_filename: bundle.capture_original_filename,
        },
        available_signals,
        entity_count: bundle.recognized_entities?.length ?? 0,
        explicit_count: bundle.explicit_resources?.length ?? 0,
        status: previous?.status ?? 'pending',
        resource_count: previous?.resource_count ?? 0,
        discovered_at: previous?.discovered_at ?? null,
      };
    });
    res.json({ ok: true, items, total: items.length });
  });

  app.get('/api/implicit-lab/canonical', async (req, res) => {
    const result = await callBridge({
      op: 'list_implicit_canonical',
      inference_type: typeof req.query.inference_type === 'string' ? req.query.inference_type : '',
      resource_type: typeof req.query.resource_type === 'string' ? req.query.resource_type : '',
      curation_status: typeof req.query.curation_status === 'string' ? req.query.curation_status : '',
      multi_source_only: req.query.multi_source_only === 'true' || req.query.multi_source_only === '1',
      q: typeof req.query.q === 'string' ? req.query.q : '',
    });
    res.status(httpStatusForBridge(result)).json(result.data);
  });

  app.put('/api/implicit-lab/canonical/:id', async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid implicit resource id.', code: 'invalid_input' });
      return;
    }
    const curationStatus = typeof req.body?.curation_status === 'string' ? req.body.curation_status.trim() : '';
    if (!curationStatus) {
      res.status(400).json({ error: 'curation_status is required.', code: 'invalid_input' });
      return;
    }
    const result = await callBridge({
      op: 'update_implicit_canonical_curation',
      id,
      curation_status: curationStatus,
    });
    res.status(httpStatusForBridge(result)).json(result.data);
  });

  app.post('/api/implicit-lab/discover-pending', async (req, res) => {
    const force = Boolean(req.body?.force);
    const mode = req.body?.mode === 'all' || force ? 'all' : 'pending';
    const listRes = await callBridge<{
      ok?: boolean;
      items?: { bundle: ImplicitDiscoveryBundle; previous: PreviousImplicitRun | null }[];
      error?: string;
    }>({ op: 'list_sources_for_implicit_lab', mode });
    if (!listRes.ok) {
      res.status(httpStatusForBridge(listRes)).json(listRes.data);
      return;
    }

    const entries = listRes.data.items || [];
    let completed = 0;
    let partial = 0;
    let noImplicit = 0;
    let cached = 0;
    let failed = 0;
    let skippedBusy = 0;
    const items: Record<string, unknown>[] = [];

    for (const entry of entries) {
      const sid = entry.bundle.source_id;
      if (inFlightImplicitLab.has(sid)) {
        skippedBusy += 1;
        continue;
      }
      inFlightImplicitLab.add(sid);
      try {
        const outcome = await runImplicitDiscovery(entry.bundle, {
          previous: entry.previous,
          force,
        });
        if (outcome.cached || !outcome.payload) {
          cached += 1;
          continue;
        }
        const saveRes = await callBridge<{ ok?: boolean; item?: Record<string, unknown> }>({
          op: 'upsert_implicit_discovery',
          source_id: sid,
          ...outcome.payload,
        });
        if (saveRes.ok && saveRes.data.item) items.push(saveRes.data.item);
        if (outcome.payload.status === 'completed') completed += 1;
        else if (outcome.payload.status === 'partial') partial += 1;
        else if (outcome.payload.status === 'no_implicit') noImplicit += 1;
        else failed += 1;
      } finally {
        inFlightImplicitLab.delete(sid);
      }
    }

    res.json({
      ok: true,
      mode,
      scanned: entries.length,
      completed,
      partial,
      no_implicit: noImplicit,
      cached,
      failed,
      skipped_busy: skippedBusy,
      items,
    });
  });

  app.post('/api/implicit-lab/:sourceId/discover', async (req, res) => {
    const sourceId = Number(req.params.sourceId);
    if (!Number.isInteger(sourceId) || sourceId <= 0) {
      res.status(400).json({ error: 'Invalid source id.', code: 'invalid_input' });
      return;
    }
    if (inFlightImplicitLab.has(sourceId)) {
      res.status(409).json({ error: 'Implicit discovery is already running for this source.', code: 'already_running' });
      return;
    }
    const srcRes = await callBridge<{
      ok?: boolean;
      bundle?: ImplicitDiscoveryBundle;
      previous?: PreviousImplicitRun | null;
      error?: string;
    }>({ op: 'get_source_for_implicit_lab', source_id: sourceId });
    if (!srcRes.ok || !srcRes.data.bundle) {
      res.status(httpStatusForBridge(srcRes)).json(srcRes.data);
      return;
    }

    inFlightImplicitLab.add(sourceId);
    try {
      const outcome = await runImplicitDiscovery(srcRes.data.bundle, {
        previous: srcRes.data.previous || null,
        force: Boolean(req.body?.force),
      });
      if (outcome.cached || !outcome.payload) {
        const existing = await callBridge({ op: 'get_implicit_discovery', source_id: sourceId });
        res.status(httpStatusForBridge(existing)).json({ ...existing.data, cached: true });
        return;
      }
      const saveRes = await callBridge({
        op: 'upsert_implicit_discovery',
        source_id: sourceId,
        ...outcome.payload,
      });
      res.status(httpStatusForBridge(saveRes)).json({ ...saveRes.data, cached: false });
    } finally {
      inFlightImplicitLab.delete(sourceId);
    }
  });

  app.get('/api/implicit-lab/:sourceId', async (req, res) => {
    const sourceId = Number(req.params.sourceId);
    if (!Number.isInteger(sourceId) || sourceId <= 0) {
      res.status(400).json({ error: 'Invalid source id.', code: 'invalid_input' });
      return;
    }
    const result = await callBridge({ op: 'get_implicit_discovery', source_id: sourceId });
    res.status(httpStatusForBridge(result)).json(result.data);
  });

  // Stage 2D: Unified Resource Classification Lab routes
  app.get('/api/classification-lab', async (req, res) => {
    const result = await callBridge<Record<string, unknown>>({
      op: 'list_classification_runs',
      status: typeof req.query.status === 'string' ? req.query.status : '',
      origin_kind: typeof req.query.origin_kind === 'string' ? req.query.origin_kind : '',
      resource_type: typeof req.query.resource_type === 'string' ? req.query.resource_type : '',
      category: typeof req.query.category === 'string' ? req.query.category : '',
      q: typeof req.query.q === 'string' ? req.query.q : '',
    });
    if (!result.ok) {
      res.status(httpStatusForBridge(result)).json(result.data);
      return;
    }
    res.json({
      ...result.data,
      diagnostics: getClassificationDiagnostics(),
    });
  });

  app.get('/api/classification-lab/eligible', async (_req, res) => {
    const result = await callBridge<{
      ok?: boolean;
      items?: { bundle: ClassificationSourceBundle; previous: PreviousClassificationRun | null }[];
      error?: string;
    }>({ op: 'list_sources_for_classification_lab', mode: 'all' });
    if (!result.ok) {
      res.status(httpStatusForBridge(result)).json(result.data);
      return;
    }
    const items = (result.data.items || []).map(({ bundle, previous }) => ({
      source: {
        id: bundle.source_id,
        capture_id: bundle.capture_id,
        platform: bundle.platform,
        source_type: bundle.source_type,
        original_input: bundle.original_input,
        normalized_url: (bundle as unknown as { normalized_url?: string | null }).normalized_url ?? null,
        linked_shortcode: (bundle as unknown as { linked_shortcode?: string | null }).linked_shortcode ?? null,
        capture_title: bundle.capture_title,
        capture_original_filename: (bundle as unknown as { capture_original_filename?: string | null }).capture_original_filename ?? null,
      },
      explicit_count: bundle.explicit_items?.length ?? 0,
      implicit_count: bundle.implicit_items?.length ?? 0,
      total_resources: (bundle.explicit_items?.length ?? 0) + (bundle.implicit_items?.length ?? 0),
      status: previous?.status ?? 'pending',
      total_classified: previous?.total_classified ?? 0,
      classified_at: previous?.classified_at ?? null,
    }));
    res.json({ ok: true, items, total: items.length });
  });

  app.get('/api/classification-lab/resources', async (req, res) => {
    const result = await callBridge({
      op: 'list_classified_resources',
      origin_kind: typeof req.query.origin_kind === 'string' ? req.query.origin_kind : '',
      resource_type: typeof req.query.resource_type === 'string' ? req.query.resource_type : '',
      category: typeof req.query.category === 'string' ? req.query.category : '',
      subcategory: typeof req.query.subcategory === 'string' ? req.query.subcategory : '',
      method: typeof req.query.method === 'string' ? req.query.method : '',
      review_status: typeof req.query.review_status === 'string' ? req.query.review_status : '',
      q: typeof req.query.q === 'string' ? req.query.q : '',
    });
    res.status(httpStatusForBridge(result)).json(result.data);
  });

  app.put('/api/classification-lab/resources/:id', async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid classified resource id.', code: 'invalid_input' });
      return;
    }
    const action = typeof req.body?.action === 'string' ? req.body.action.trim().toLowerCase() : '';
    if (!action || !['verify', 'override', 'reset'].includes(action)) {
      res.status(400).json({ error: 'action must be verify, override, or reset.', code: 'invalid_input' });
      return;
    }
    const result = await callBridge({
      op: 'update_classified_resource',
      id,
      action,
      resource_type: typeof req.body?.resource_type === 'string' ? req.body.resource_type.trim() : '',
      category: typeof req.body?.category === 'string' ? req.body.category.trim() : '',
      subcategory: typeof req.body?.subcategory === 'string' ? req.body.subcategory.trim() : '',
      note: typeof req.body?.note === 'string' ? req.body.note.trim() : '',
    });
    res.status(httpStatusForBridge(result)).json(result.data);
  });

  app.post('/api/classification-lab/classify-pending', async (req, res) => {
    const force = Boolean(req.body?.force);
    const mode = req.body?.mode === 'all' || force ? 'all' : 'pending';
    const listRes = await callBridge<{
      ok?: boolean;
      items?: { bundle: ClassificationSourceBundle; previous: PreviousClassificationRun | null }[];
      error?: string;
    }>({ op: 'list_sources_for_classification_lab', mode });
    if (!listRes.ok) {
      res.status(httpStatusForBridge(listRes)).json(listRes.data);
      return;
    }

    const entries = listRes.data.items || [];
    let completed = 0;
    let partial = 0;
    let noResources = 0;
    let cached = 0;
    let failed = 0;
    let skippedBusy = 0;
    const items: Record<string, unknown>[] = [];

    for (const entry of entries) {
      const sid = entry.bundle.source_id;
      if (inFlightClassificationLab.has(sid)) {
        skippedBusy += 1;
        continue;
      }
      inFlightClassificationLab.add(sid);
      try {
        const outcome = await runResourceClassification(entry.bundle, {
          previous: entry.previous,
          force,
        });
        if (outcome.cached || !outcome.payload) {
          cached += 1;
          continue;
        }
        const saveRes = await callBridge<{ ok?: boolean; item?: Record<string, unknown> }>({
          op: 'upsert_resource_classifications',
          source_id: sid,
          ...outcome.payload,
        });
        if (saveRes.ok && saveRes.data.item) items.push(saveRes.data.item);
        if (outcome.payload.status === 'completed') completed += 1;
        else if (outcome.payload.status === 'partial') partial += 1;
        else if (outcome.payload.status === 'no_resources') noResources += 1;
        else failed += 1;
      } finally {
        inFlightClassificationLab.delete(sid);
      }
    }

    res.json({
      ok: true,
      mode,
      scanned: entries.length,
      completed,
      partial,
      no_resources: noResources,
      cached,
      failed,
      skipped_busy: skippedBusy,
      items,
    });
  });

  app.post('/api/classification-lab/:sourceId/classify', async (req, res) => {
    const sourceId = Number(req.params.sourceId);
    if (!Number.isInteger(sourceId) || sourceId <= 0) {
      res.status(400).json({ error: 'Invalid source id.', code: 'invalid_input' });
      return;
    }
    if (inFlightClassificationLab.has(sourceId)) {
      res.status(409).json({ error: 'Resource classification is already running for this source.', code: 'already_running' });
      return;
    }
    const srcRes = await callBridge<{
      ok?: boolean;
      bundle?: ClassificationSourceBundle;
      previous?: PreviousClassificationRun | null;
      error?: string;
    }>({ op: 'get_source_for_classification_lab', source_id: sourceId });
    if (!srcRes.ok || !srcRes.data.bundle) {
      res.status(httpStatusForBridge(srcRes)).json(srcRes.data);
      return;
    }

    inFlightClassificationLab.add(sourceId);
    try {
      const outcome = await runResourceClassification(srcRes.data.bundle, {
        previous: srcRes.data.previous || null,
        force: Boolean(req.body?.force),
      });
      if (outcome.cached || !outcome.payload) {
        const existing = await callBridge({ op: 'get_classification_run', source_id: sourceId });
        res.status(httpStatusForBridge(existing)).json({ ...existing.data, cached: true });
        return;
      }
      const saveRes = await callBridge({
        op: 'upsert_resource_classifications',
        source_id: sourceId,
        ...outcome.payload,
      });
      res.status(httpStatusForBridge(saveRes)).json({ ...saveRes.data, cached: false });
    } finally {
      inFlightClassificationLab.delete(sourceId);
    }
  });

  app.get('/api/classification-lab/:sourceId', async (req, res) => {
    const sourceId = Number(req.params.sourceId);
    if (!Number.isInteger(sourceId) || sourceId <= 0) {
      res.status(400).json({ error: 'Invalid source id.', code: 'invalid_input' });
      return;
    }
    const result = await callBridge({ op: 'get_classification_run', source_id: sourceId });
    res.status(httpStatusForBridge(result)).json(result.data);
  });

  // Stage 2E: Central Resource Registry Lab routes
  app.get('/api/registry-lab', async (req, res) => {
    const result = await callBridge<Record<string, unknown>>({
      op: 'list_central_registry',
      origin_scope: typeof req.query.origin_scope === 'string' ? req.query.origin_scope : '',
      resource_type: typeof req.query.resource_type === 'string' ? req.query.resource_type : '',
      category: typeof req.query.category === 'string' ? req.query.category : '',
      curation_status: typeof req.query.curation_status === 'string' ? req.query.curation_status : '',
      entity_linked_only: req.query.entity_linked_only === 'true' || req.query.entity_linked_only === '1',
      multi_source_only: req.query.multi_source_only === 'true' || req.query.multi_source_only === '1',
      q: typeof req.query.q === 'string' ? req.query.q : '',
    });
    if (!result.ok) {
      res.status(httpStatusForBridge(result)).json(result.data);
      return;
    }
    res.json({
      ...result.data,
      diagnostics: getRegistryDiagnostics(),
    });
  });

  app.post('/api/registry-lab/sync', async (req, res) => {
    if (inFlightRegistrySync) {
      res.status(409).json({ error: 'Central registry sync is already running.', code: 'already_running' });
      return;
    }
    inFlightRegistrySync = true;
    try {
      const force = Boolean(req.body?.force);
      const trigger = typeof req.body?.trigger === 'string' ? req.body.trigger.trim().slice(0, 32) : 'manual';
      const inputsRes = await callBridge<{ ok?: boolean; inputs?: RegistrySyncInputs; error?: string }>({
        op: 'get_registry_sync_inputs',
      });
      if (!inputsRes.ok || !inputsRes.data.inputs) {
        res.status(httpStatusForBridge(inputsRes)).json(inputsRes.data);
        return;
      }

      const syncInputs: RegistrySyncInputs = {
        ...inputsRes.data.inputs,
        last_run_input_hash: force ? null : inputsRes.data.inputs.last_run_input_hash,
      };
      const built = buildCentralRegistry(syncInputs);
      if (built.cached || !built.payload) {
        const current = await callBridge<Record<string, unknown>>({ op: 'list_central_registry' });
        res.status(httpStatusForBridge(current)).json({
          ...current.data,
          cached: true,
          input_hash: built.input_hash,
          diagnostics: getRegistryDiagnostics(),
        });
        return;
      }

      const saveRes = await callBridge<{ ok?: boolean; run?: Record<string, unknown>; error?: string }>({
        op: 'upsert_central_registry',
        trigger,
        ...built.payload,
      });
      if (!saveRes.ok) {
        res.status(httpStatusForBridge(saveRes)).json(saveRes.data);
        return;
      }

      const listRes = await callBridge<Record<string, unknown>>({ op: 'list_central_registry' });
      res.status(httpStatusForBridge(listRes)).json({
        ...listRes.data,
        cached: false,
        run: saveRes.data.run,
        diagnostics: getRegistryDiagnostics(),
      });
    } finally {
      inFlightRegistrySync = false;
    }
  });

  app.get('/api/registry-lab/items/:id', async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid canonical resource id.', code: 'invalid_input' });
      return;
    }
    const result = await callBridge({ op: 'get_central_registry_item', id });
    res.status(httpStatusForBridge(result)).json(result.data);
  });

  app.put('/api/registry-lab/items/:id', async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid canonical resource id.', code: 'invalid_input' });
      return;
    }
    const curationStatus = typeof req.body?.curation_status === 'string' ? req.body.curation_status.trim().toLowerCase() : '';
    if (curationStatus && !['active', 'verified', 'archived'].includes(curationStatus)) {
      res.status(400).json({ error: 'curation_status must be active, verified, or archived.', code: 'invalid_input' });
      return;
    }
    const canonicalName = typeof req.body?.canonical_name === 'string' ? req.body.canonical_name.trim() : '';
    const category = typeof req.body?.category === 'string' ? req.body.category.trim() : '';
    const resourceType = typeof req.body?.resource_type === 'string' ? req.body.resource_type.trim() : '';
    if (!curationStatus && !canonicalName && !category && !resourceType) {
      res.status(400).json({ error: 'Provide curation_status or fields to update.', code: 'invalid_input' });
      return;
    }
    const result = await callBridge({
      op: 'update_central_registry_status',
      id,
      curation_status: curationStatus,
      canonical_name: canonicalName,
      category,
      resource_type: resourceType,
    });
    res.status(httpStatusForBridge(result)).json(result.data);
  });

  app.post('/api/registry-lab/merge', async (req, res) => {
    const targetId = Number(req.body?.target_id);
    const rawSources = Array.isArray(req.body?.source_ids) ? req.body.source_ids : [];
    const sourceIds = rawSources
      .map((x: unknown) => Number(x))
      .filter((x: number) => Number.isInteger(x) && x > 0);
    if (!Number.isInteger(targetId) || targetId <= 0 || sourceIds.length === 0) {
      res.status(400).json({ error: 'Valid target_id and non-empty source_ids array are required.', code: 'invalid_input' });
      return;
    }
    if (sourceIds.includes(targetId)) {
      res.status(400).json({ error: 'Cannot merge a canonical resource into itself.', code: 'invalid_input' });
      return;
    }
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 160) : 'manual_safe_merge';
    const result = await callBridge({
      op: 'safe_merge_central_resources',
      target_id: targetId,
      source_ids: sourceIds,
      reason,
    });
    res.status(httpStatusForBridge(result)).json(result.data);
  });

  app.post('/api/registry-lab/split', async (req, res) => {
    const mergeId = Number(req.body?.merge_id);
    if (!Number.isInteger(mergeId) || mergeId <= 0) {
      res.status(400).json({ error: 'Valid merge_id is required.', code: 'invalid_input' });
      return;
    }
    const result = await callBridge({
      op: 'split_central_resource',
      merge_id: mergeId,
    });
    res.status(httpStatusForBridge(result)).json(result.data);
  });

  app.post('/api/registry-lab/candidates/:id/dismiss', async (req, res) => {
    const candidateId = Number(req.params.id);
    if (!Number.isInteger(candidateId) || candidateId <= 0) {
      res.status(400).json({ error: 'Invalid merge candidate id.', code: 'invalid_input' });
      return;
    }
    const result = await callBridge({
      op: 'dismiss_registry_merge_candidate',
      candidate_id: candidateId,
    });
    res.status(httpStatusForBridge(result)).json(result.data);
  });

  // Stage 2F: Evidence Mapping Lab routes
  app.get('/api/evidence-lab', async (req, res) => {
    const result = await callBridge<Record<string, unknown>>({
      op: 'list_evidence_map',
      registry_id: req.query.registry_id ? Number(req.query.registry_id) : undefined,
      source_id: req.query.source_id ? Number(req.query.source_id) : undefined,
      stage_origin: typeof req.query.stage_origin === 'string' ? req.query.stage_origin : '',
      mention_kind: typeof req.query.mention_kind === 'string' ? req.query.mention_kind : '',
      status: typeof req.query.status === 'string' ? req.query.status : '',
      quality_flag: typeof req.query.quality_flag === 'string' ? req.query.quality_flag : '',
      conflicts_only: req.query.conflicts_only === 'true' || req.query.conflicts_only === '1',
      q: typeof req.query.q === 'string' ? req.query.q : '',
    });
    if (!result.ok) {
      res.status(httpStatusForBridge(result)).json(result.data);
      return;
    }
    res.json({
      ...result.data,
      diagnostics: getEvidenceDiagnostics(),
    });
  });

  app.post('/api/evidence-lab/sync', async (req, res) => {
    if (inFlightEvidenceSync) {
      res.status(409).json({ error: 'Evidence mapping sync is already running.', code: 'already_running' });
      return;
    }
    inFlightEvidenceSync = true;
    try {
      const force = Boolean(req.body?.force);
      const trigger = typeof req.body?.trigger === 'string' ? req.body.trigger.trim().slice(0, 32) : 'manual';
      const inputsRes = await callBridge<{ ok?: boolean; inputs?: EvidenceSyncInputs; error?: string }>({
        op: 'get_evidence_sync_inputs',
      });
      if (!inputsRes.ok || !inputsRes.data.inputs) {
        res.status(httpStatusForBridge(inputsRes)).json(inputsRes.data);
        return;
      }

      const syncInputs: EvidenceSyncInputs = {
        ...inputsRes.data.inputs,
        last_run_input_hash: force ? null : inputsRes.data.inputs.last_run_input_hash,
      };
      const built = buildEvidenceMapping(syncInputs, { force });
      if (built.cached || !built.payload) {
        const current = await callBridge<Record<string, unknown>>({ op: 'list_evidence_map' });
        res.status(httpStatusForBridge(current)).json({
          ...current.data,
          cached: true,
          input_hash: built.input_hash,
          diagnostics: getEvidenceDiagnostics(),
        });
        return;
      }

      const saveRes = await callBridge<{ ok?: boolean; run?: Record<string, unknown>; error?: string }>({
        op: 'upsert_evidence_mapping',
        trigger,
        input_hash: built.input_hash,
        ...built.payload,
      });
      if (!saveRes.ok) {
        res.status(httpStatusForBridge(saveRes)).json(saveRes.data);
        return;
      }

      const listRes = await callBridge<Record<string, unknown>>({ op: 'list_evidence_map' });
      res.status(httpStatusForBridge(listRes)).json({
        ...listRes.data,
        cached: false,
        input_hash: built.input_hash,
        run: saveRes.data.run,
        diagnostics: getEvidenceDiagnostics(),
      });
    } finally {
      inFlightEvidenceSync = false;
    }
  });

  app.get('/api/evidence-lab/resources/:id', async (req, res) => {
    const registryId = Number(req.params.id);
    if (!Number.isInteger(registryId) || registryId <= 0) {
      res.status(400).json({ error: 'Invalid central resource id.', code: 'invalid_input' });
      return;
    }
    const result = await callBridge({ op: 'get_resource_evidence_detail', registry_id: registryId });
    res.status(httpStatusForBridge(result)).json(result.data);
  });

  app.post('/api/evidence-lab/evidence/:id/status', async (req, res) => {
    const evidenceId = Number(req.params.id);
    if (!Number.isInteger(evidenceId) || evidenceId <= 0) {
      res.status(400).json({ error: 'Invalid evidence id.', code: 'invalid_input' });
      return;
    }
    const status = typeof req.body?.status === 'string' ? req.body.status.trim() : '';
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : 'Manual status change';
    const result = await callBridge({
      op: 'update_evidence_status',
      evidence_id: evidenceId,
      status,
      reason,
    });
    res.status(httpStatusForBridge(result)).json(result.data);
  });

  app.post('/api/evidence-lab/evidence/:id/annotation', async (req, res) => {
    const evidenceId = Number(req.params.id);
    if (!Number.isInteger(evidenceId) || evidenceId <= 0) {
      res.status(400).json({ error: 'Invalid evidence id.', code: 'invalid_input' });
      return;
    }
    const note = typeof req.body?.curator_note === 'string' ? req.body.curator_note.trim() : '';
    const result = await callBridge({
      op: 'add_evidence_annotation',
      evidence_id: evidenceId,
      curator_note: note,
    });
    res.status(httpStatusForBridge(result)).json(result.data);
  });

  app.post('/api/evidence-lab/conflicts/:id/resolve', async (req, res) => {
    const conflictId = Number(req.params.id);
    if (!Number.isInteger(conflictId) || conflictId <= 0) {
      res.status(400).json({ error: 'Invalid conflict id.', code: 'invalid_input' });
      return;
    }
    const choice = typeof req.body?.resolution_choice === 'string' ? req.body.resolution_choice.trim() : '';
    const note = typeof req.body?.resolution_note === 'string' ? req.body.resolution_note.trim() : '';
    const action = req.body?.action === 'dismiss' ? 'dismiss' : req.body?.action === 'reopen' ? 'reopen' : 'resolve';
    const result = await callBridge({
      op: 'resolve_evidence_conflict',
      conflict_id: conflictId,
      resolution_choice: choice,
      resolution_note: note,
      action,
    });
    res.status(httpStatusForBridge(result)).json(result.data);
  });

  // ------------------------------------------------------------------
  // Stage 2G: Resource Management Lab routes
  // ------------------------------------------------------------------
  app.get('/api/management-lab', async (req, res) => {
    const result = await callBridge<Record<string, unknown>>({
      op: 'mgmt_list_resources',
      lifecycle: typeof req.query.lifecycle === 'string' ? req.query.lifecycle : 'all',
      origin_scope: typeof req.query.origin_scope === 'string' ? req.query.origin_scope : '',
      created_by: typeof req.query.created_by === 'string' ? req.query.created_by : '',
      resource_type: typeof req.query.resource_type === 'string' ? req.query.resource_type : '',
      category: typeof req.query.category === 'string' ? req.query.category : '',
      tag: typeof req.query.tag === 'string' ? req.query.tag : '',
      q: typeof req.query.q === 'string' ? req.query.q : '',
      sort: typeof req.query.sort === 'string' ? req.query.sort : 'updated_desc',
      limit: req.query.limit ? Number(req.query.limit) : 500,
      offset: req.query.offset ? Number(req.query.offset) : 0,
    });
    if (!result.ok) {
      res.status(httpStatusForBridge(result)).json(result.data);
      return;
    }
    res.json({ ...result.data, diagnostics: getManagementDiagnostics() });
  });

  app.get('/api/management-lab/resources/:id', async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid resource id.', code: 'invalid_input' });
      return;
    }
    const result = await callBridge({ op: 'mgmt_get_resource', id });
    res.status(httpStatusForBridge(result)).json(result.data);
  });

  app.post('/api/management-lab/resources', async (req, res) => {
    const parsed = CreateResourceSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message || 'Invalid resource payload.',
        code: 'validation_error',
        issues: parsed.error.issues,
      });
      return;
    }
    const data = parsed.data;
    const urlInfo = normalizeSafeUrl(data.canonical_url);
    if (data.canonical_url && !urlInfo.normalized_url) {
      res.status(400).json({ error: 'URL must be a valid http:// or https:// address.', code: 'invalid_url' });
      return;
    }

    // Check fuzzy duplicates unless force_duplicate=true
    if (!data.force_duplicate) {
      const idxRes = await callBridge<{ items?: Array<{ id: number; canonical_name: string; normalized_url: string | null; curation_status: string; deleted_at?: number | null }> }>({
        op: 'mgmt_list_dup_index',
      });
      if (idxRes.ok && Array.isArray(idxRes.data.items)) {
        const matches = findFuzzyDuplicateMatches(data.canonical_name, urlInfo.canonical_url, idxRes.data.items);
        if (matches.length > 0 && matches[0].similarity >= 0.9) {
          res.status(409).json({
            error: `Possible duplicate of "${matches[0].canonical_name}" (${Math.round(matches[0].similarity * 100)}% match). Confirm to create anyway.`,
            code: 'duplicate_warning',
            duplicates: matches,
          });
          return;
        }
      }
    }

    const result = await callBridge({
      op: 'mgmt_create_resource',
      registry_key: buildManualRegistryKey(data.canonical_name, urlInfo.normalized_url),
      canonical_name: data.canonical_name,
      canonical_url: urlInfo.canonical_url,
      normalized_url: urlInfo.normalized_url,
      domain: urlInfo.domain,
      resource_type: data.resource_type,
      category: data.category,
      subcategory: data.subcategory,
      origin_scope: data.origin_scope,
      curation_status: data.curation_status,
      confidence: data.confidence,
      is_pinned: data.is_pinned,
      curator_notes: data.curator_notes,
      user_tags: data.user_tags,
      aliases: data.aliases,
      created_by: 'manual',
    });
    res.status(result.ok ? 201 : httpStatusForBridge(result)).json(result.data);
  });

  app.put('/api/management-lab/resources/:id', async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid resource id.', code: 'invalid_input' });
      return;
    }
    const parsed = UpdateResourceSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message || 'Invalid update payload.',
        code: 'validation_error',
        issues: parsed.error.issues,
      });
      return;
    }
    const data = parsed.data;
    const beforeRes = await callBridge<{ item?: Record<string, unknown> }>({ op: 'mgmt_get_resource', id });
    if (!beforeRes.ok || !beforeRes.data.item) {
      res.status(httpStatusForBridge(beforeRes)).json(beforeRes.data);
      return;
    }
    const before = beforeRes.data.item;

    const payload: Record<string, unknown> = { op: 'mgmt_update_resource', id, reason: data.reason };
    if (data.expected_version !== undefined) payload.expected_version = data.expected_version;
    if (data.canonical_name !== undefined) payload.canonical_name = data.canonical_name;
    if (data.canonical_url !== undefined) {
      if (data.canonical_url === null || data.canonical_url === '') {
        payload.canonical_url = null;
        payload.normalized_url = null;
        payload.domain = null;
      } else {
        const urlInfo = normalizeSafeUrl(data.canonical_url);
        if (!urlInfo.normalized_url) {
          res.status(400).json({ error: 'Invalid http:// or https:// URL.', code: 'invalid_url' });
          return;
        }
        payload.canonical_url = urlInfo.canonical_url;
        payload.normalized_url = urlInfo.normalized_url;
        payload.domain = urlInfo.domain;
      }
    }
    if (data.resource_type !== undefined) payload.resource_type = data.resource_type;
    if (data.category !== undefined) payload.category = data.category;
    if (data.subcategory !== undefined) payload.subcategory = data.subcategory;
    if (data.curation_status !== undefined) payload.curation_status = data.curation_status;
    if (data.confidence !== undefined) payload.confidence = data.confidence;
    if (data.is_pinned !== undefined) payload.is_pinned = data.is_pinned;
    if (data.curator_notes !== undefined) payload.curator_notes = data.curator_notes;
    if (data.user_tags !== undefined) payload.user_tags = data.user_tags;

    const comparableKeys = ['canonical_name', 'canonical_url', 'normalized_url', 'domain', 'resource_type', 'category', 'subcategory', 'curation_status', 'confidence', 'is_pinned', 'curator_notes', 'user_tags'];
    const beforeSnap: Record<string, unknown> = {};
    const afterSnap: Record<string, unknown> = {};
    for (const k of comparableKeys) {
      beforeSnap[k] = before[k] ?? null;
      afterSnap[k] = k in payload ? payload[k] : (before[k] ?? null);
    }
    payload.patch = computeJsonPatch(beforeSnap, afterSnap);

    const result = await callBridge(payload);
    res.status(httpStatusForBridge(result)).json(result.data);
  });

  app.post('/api/management-lab/resources/:id/archive', async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid resource id.', code: 'invalid_input' });
      return;
    }
    const parsed = ArchiveResourceSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid archive payload.', code: 'validation_error' });
      return;
    }
    const result = await callBridge({ op: 'mgmt_archive_resource', id, archived: parsed.data.archived, reason: parsed.data.reason });
    res.status(httpStatusForBridge(result)).json(result.data);
  });

  app.delete('/api/management-lab/resources/:id', async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid resource id.', code: 'invalid_input' });
      return;
    }
    const parsed = DeleteResourceSchema.safeParse({
      reason: req.body?.reason ?? (typeof req.query.reason === 'string' ? req.query.reason : undefined),
      permanent: req.body?.permanent ?? (req.query.permanent === 'true'),
      confirm_permanent: req.body?.confirm_permanent ?? (req.query.confirm_permanent === 'true'),
      force_permanent: req.body?.force_permanent ?? (req.query.force_permanent === 'true'),
    });
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid delete payload.', code: 'validation_error' });
      return;
    }
    const result = await callBridge({ op: 'mgmt_delete_resource', id, ...parsed.data });
    res.status(httpStatusForBridge(result)).json(result.data);
  });

  app.post('/api/management-lab/resources/:id/restore', async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid resource id.', code: 'invalid_input' });
      return;
    }
    const result = await callBridge({ op: 'mgmt_restore_resource', id });
    res.status(httpStatusForBridge(result)).json(result.data);
  });

  app.post('/api/management-lab/resources/:id/aliases', async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid resource id.', code: 'invalid_input' });
      return;
    }
    const parsed = AddAliasSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid alias payload.', code: 'validation_error' });
      return;
    }
    const result = await callBridge({ op: 'mgmt_add_alias', registry_id: id, ...parsed.data });
    res.status(result.ok ? 201 : httpStatusForBridge(result)).json(result.data);
  });

  app.delete('/api/management-lab/aliases/:aliasId', async (req, res) => {
    const aliasId = Number(req.params.aliasId);
    if (!Number.isInteger(aliasId) || aliasId <= 0) {
      res.status(400).json({ error: 'Invalid alias id.', code: 'invalid_input' });
      return;
    }
    const result = await callBridge({ op: 'mgmt_remove_alias', alias_id: aliasId });
    res.status(httpStatusForBridge(result)).json(result.data);
  });

  app.post('/api/management-lab/aliases/:aliasId/primary', async (req, res) => {
    const aliasId = Number(req.params.aliasId);
    if (!Number.isInteger(aliasId) || aliasId <= 0) {
      res.status(400).json({ error: 'Invalid alias id.', code: 'invalid_input' });
      return;
    }
    const result = await callBridge({ op: 'mgmt_set_primary_alias', alias_id: aliasId });
    res.status(httpStatusForBridge(result)).json(result.data);
  });

  app.post('/api/management-lab/bulk', async (req, res) => {
    const parsed = BulkActionSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message || 'Invalid bulk action payload.',
        code: 'validation_error',
        issues: parsed.error.issues,
      });
      return;
    }
    const result = await callBridge({
      op: 'mgmt_bulk_action',
      ...parsed.data,
      batch_id: generateBatchId(),
    });
    res.status(httpStatusForBridge(result)).json(result.data);
  });

  app.post('/api/management-lab/merge', async (req, res) => {
    const parsed = MergeResourcesSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid merge payload.', code: 'validation_error' });
      return;
    }
    const result = await callBridge({
      op: 'safe_merge_central_resources',
      target_id: parsed.data.target_id,
      source_ids: parsed.data.source_ids,
      reason: parsed.data.reason,
    });
    res.status(httpStatusForBridge(result)).json(result.data);
  });

  app.post('/api/management-lab/split', async (req, res) => {
    const mergeId = Number(req.body?.merge_id);
    if (!Number.isInteger(mergeId) || mergeId <= 0) {
      res.status(400).json({ error: 'Valid merge_id is required.', code: 'invalid_input' });
      return;
    }
    const result = await callBridge({ op: 'split_central_resource', merge_id: mergeId });
    res.status(httpStatusForBridge(result)).json(result.data);
  });

  app.post('/api/management-lab/audit/:auditId/rollback', async (req, res) => {
    const auditId = Number(req.params.auditId);
    if (!Number.isInteger(auditId) || auditId <= 0) {
      res.status(400).json({ error: 'Invalid audit id.', code: 'invalid_input' });
      return;
    }
    const result = await callBridge({ op: 'mgmt_rollback_audit', audit_id: auditId });
    res.status(httpStatusForBridge(result)).json(result.data);
  });

  app.post('/api/management-lab/maintenance', async (req, res) => {
    const parsed = MaintenanceActionSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid maintenance action.', code: 'validation_error' });
      return;
    }
    const result = await callBridge({ op: 'mgmt_maintenance_run', action: parsed.data.action });
    res.status(httpStatusForBridge(result)).json(result.data);
  });

  app.post('/api/management-lab/resources/:id/enrich-preview', async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid resource id.', code: 'invalid_input' });
      return;
    }
    const resItem = await callBridge<{ item?: { canonical_url?: string | null } }>({ op: 'mgmt_get_resource', id });
    if (!resItem.ok || !resItem.data.item) {
      res.status(httpStatusForBridge(resItem)).json(resItem.data);
      return;
    }
    const candidateUrl = typeof req.body?.url === 'string' && req.body.url.trim() ? req.body.url.trim() : resItem.data.item.canonical_url;
    const preview = await previewPublicApiEnrichment(candidateUrl);
    res.json({ ok: true, ...preview });
  });

  app.post('/api/management-lab/resources/:id/enrich-apply', async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid resource id.', code: 'invalid_input' });
      return;
    }
    const parsed = EnrichApplySchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid enrichment payload.', code: 'validation_error' });
      return;
    }
    const meta = parsed.data.metadata;
    const applyUpdates: Record<string, unknown> = {};
    for (const field of parsed.data.apply_fields) {
      if (field === 'canonical_name' && typeof meta.title === 'string') applyUpdates.canonical_name = meta.title;
      if (field === 'canonical_url' && typeof meta.homepage === 'string' && /^https?:\/\//i.test(meta.homepage)) {
        const ui = normalizeSafeUrl(meta.homepage);
        if (ui.normalized_url) {
          applyUpdates.canonical_url = ui.canonical_url;
          applyUpdates.normalized_url = ui.normalized_url;
          applyUpdates.domain = ui.domain;
        }
      }
      if (field === 'curator_notes') {
        const desc = typeof meta.description === 'string' ? meta.description : typeof meta.summary === 'string' ? meta.summary : null;
        if (desc) applyUpdates.curator_notes = desc;
      }
      if (field === 'user_tags') {
        const rawTags = Array.isArray(meta.topics) ? meta.topics : Array.isArray(meta.keywords) ? meta.keywords : [];
        applyUpdates.user_tags = rawTags.filter((t): t is string => typeof t === 'string' && /^[\w\s./:+#-]+$/.test(t)).slice(0, 8);
      }
      if (field === 'category' && parsed.data.provider === 'crossref') {
        applyUpdates.category = 'Research & Publications';
      }
    }
    const result = await callBridge({
      op: 'mgmt_apply_enrichment',
      id,
      provider: parsed.data.provider,
      metadata: meta,
      apply_updates: applyUpdates,
    });
    res.status(httpStatusForBridge(result)).json(result.data);
  });

  app.get('/api/management-lab/export', async (req, res) => {
    const format = req.query.format === 'csv' ? 'csv' : 'json';
    const includeDeleted = req.query.include_deleted === 'true';
    const result = await callBridge<{ items?: Record<string, unknown>[]; count?: number; exported_at?: number }>({
      op: 'mgmt_export_data',
      include_deleted: includeDeleted,
    });
    if (!result.ok) {
      res.status(httpStatusForBridge(result)).json(result.data);
      return;
    }
    const items = Array.isArray(result.data.items) ? result.data.items : [];
    if (format === 'csv') {
      const csv = resourcesToSafeCsv(items);
      const checksum = computeChecksum(csv);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="hikidashi-resources-export.csv"');
      res.setHeader('X-Export-SHA256', checksum);
      res.send(csv);
      return;
    }
    const jsonPayload = JSON.stringify({ exported_at: result.data.exported_at, count: items.length, items }, null, 2);
    const checksum = computeChecksum(jsonPayload);
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="hikidashi-resources-export.json"');
    res.setHeader('X-Export-SHA256', checksum);
    res.send(jsonPayload);
  });

  app.post('/api/management-lab/import', async (req, res) => {
    const parsed = ImportResourcesSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid import payload.', code: 'validation_error' });
      return;
    }
    const idxRes = await callBridge<{ items?: Array<{ id: number; canonical_name: string; normalized_url: string | null; curation_status: string; deleted_at?: number | null }> }>({
      op: 'mgmt_list_dup_index',
    });
    const existing = idxRes.ok && Array.isArray(idxRes.data.items) ? [...idxRes.data.items] : [];
    const batchId = generateBatchId();
    const created: number[] = [];
    const skipped: Array<{ canonical_name: string; reason: string }> = [];

    for (const entry of parsed.data.items) {
      const urlInfo = normalizeSafeUrl(entry.canonical_url);
      if (parsed.data.skip_duplicates) {
        const dups = findFuzzyDuplicateMatches(entry.canonical_name, urlInfo.canonical_url, existing);
        if (dups.length > 0 && dups[0].similarity >= 0.92) {
          skipped.push({ canonical_name: entry.canonical_name, reason: `Matches existing "${dups[0].canonical_name}"` });
          continue;
        }
      }
      const cRes = await callBridge<{ item?: { id: number; canonical_name: string; normalized_url: string | null; curation_status: string } }>({
        op: 'mgmt_create_resource',
        registry_key: buildManualRegistryKey(entry.canonical_name, urlInfo.normalized_url),
        canonical_name: entry.canonical_name,
        canonical_url: urlInfo.canonical_url,
        normalized_url: urlInfo.normalized_url,
        domain: urlInfo.domain,
        resource_type: entry.resource_type,
        category: entry.category,
        subcategory: entry.subcategory,
        origin_scope: 'manual',
        curation_status: 'active',
        curator_notes: entry.curator_notes,
        user_tags: entry.user_tags,
        aliases: entry.aliases,
        created_by: 'import',
        batch_id: batchId,
      });
      if (cRes.ok && cRes.data.item) {
        created.push(cRes.data.item.id);
        existing.push(cRes.data.item);
      } else {
        skipped.push({ canonical_name: entry.canonical_name, reason: 'Insert failed' });
      }
    }
    res.status(201).json({ ok: true, batch_id: batchId, created_count: created.length, created_ids: created, skipped });
  });

  app.get('/api/management-lab/audit', async (req, res) => {
    const result = await callBridge({
      op: 'mgmt_list_audit',
      registry_id: req.query.registry_id ? Number(req.query.registry_id) : undefined,
      action: typeof req.query.action === 'string' ? req.query.action : '',
      limit: req.query.limit ? Number(req.query.limit) : 100,
    });
    res.status(httpStatusForBridge(result)).json(result.data);
  });

  // ── Batch 3A & 3B: Research Lab (3A Enrichment, 3B Inspection, 3C Repo Intelligence, 3D Resource Research) ──
  const inFlightResearch3A = new Set<number>();
  const inFlightResearch3B = new Set<string>();
  const inFlightResearch3C = new Set<string>();
  const inFlightResearch3D = new Set<string>();

  app.get('/api/research-lab', async (_req, res) => {
    const [result, r34, r3e, r3f, r3g] = await Promise.all([
      callBridge({ op: 'research_overview' }),
      callBridge<{
        ok?: boolean;
        repos?: unknown[];
        counts_3c?: Record<string, number>;
        research?: unknown[];
        counts_3d?: Record<string, number>;
      }>({ op: 'research_3c3d_overview' }),
      callBridge<{
        ok?: boolean;
        counts?: Record<string, unknown>;
      }>({ op: 'claims_overview', include_synthetic: true }),
      callBridge<{
        ok?: boolean;
        counts?: Record<string, unknown>;
      }>({ op: 'trust_overview' }),
      callBridge<{
        ok?: boolean;
        counts?: Record<string, unknown>;
      }>({ op: 'history_overview' }),
    ]);
    if (!result.ok) {
      res.status(httpStatusForBridge(result)).json(result.data);
      return;
    }
    res.json({
      ...result.data,
      repos: r34.ok ? (r34.data?.repos ?? []) : [],
      counts_3c: r34.ok ? (r34.data?.counts_3c ?? null) : null,
      research: r34.ok ? (r34.data?.research ?? []) : [],
      counts_3d: r34.ok ? (r34.data?.counts_3d ?? null) : null,
      counts_3e: r3e.ok ? (r3e.data?.counts ?? null) : null,
      counts_3f: r3f.ok ? (r3f.data?.counts ?? null) : null,
      counts_3g: r3g.ok ? (r3g.data?.counts ?? null) : null,
      dependencies: ADOPTED_BATCH_3D_DEPENDENCIES,
      safeguards: [
        'Public HTTP/HTTPS URLs only; loopback, RFC1918 private, CGNAT, link-local, and metadata hosts are blocked before every request.',
        'Redirects are handled manually (max 5 hops) with full host and IP safety validation on each hop.',
        'Response bodies are capped (1.2 MB HTML, 512 KB API JSON, 220 KB README/manifests, 128 KB robots.txt) with 9s timeouts.',
        'Failed, blocked, rate-limited, or empty fetches preserve previously cached valid records instead of erasing them.',
        'Enriched fields are never silently applied to canonical resources; curators must explicitly choose fields to apply (audited via RFC 6902 patch history).',
        'Repository README and manifest parsing runs locally with zero-dependency AST/config parsers (marked, smol-toml, yaml) and no HTML injection.',
        'Claim verification runs 100% offline using MiniSearch, compromise, and fastest-levenshtein; repetition and same-origin echoes never count as independent verification.',
        'Source trust scoring decomposes into 6 explainable factors, citations sanitize all URLs before BibTeX/CSL-JSON/RIS/APA export, and contradiction decisions remain reversible.',
        'Research history versions track RFC 6902 structural diffs via fast-json-patch and croner offline schedules, preserving prior valid snapshots when offline or unreachable.',
      ],
    });
  });

  app.get('/api/research-lab/3c3d', async (_req, res) => {
    const result = await callBridge({ op: 'research_3c3d_overview' });
    res.status(httpStatusForBridge(result)).json(result.data);
  });

  app.post('/api/research-lab/3a/enrich/:id', async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid resource id.', code: 'invalid_input' });
      return;
    }
    const parsed = EnrichSingleSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid enrichment request.', code: 'validation_error' });
      return;
    }
    if (inFlightResearch3A.has(id)) {
      res.status(409).json({ error: 'Enrichment is already running for this resource.', code: 'already_running' });
      return;
    }
    inFlightResearch3A.add(id);
    try {
      const fetchRes = await callBridge<{
        ok?: boolean;
        resource?: CentralResourceForEnrich;
        previous?: Partial<Stage3AEnrichmentRecord> | null;
      }>({ op: 'research_get_resource_for_enrich', id });
      if (!fetchRes.ok || !fetchRes.data.resource) {
        res.status(httpStatusForBridge(fetchRes)).json(fetchRes.data);
        return;
      }
      const { cached, record } = await enrichCentralResource(
        fetchRes.data.resource,
        fetchRes.data.previous ?? null,
        { force: parsed.data.force }
      );
      if (cached) {
        res.json({ ok: true, cached: true, enrichment: record });
        return;
      }
      const saveRes = await callBridge({
        op: 'research_save_enrichment',
        registry_id: id,
        target_label: fetchRes.data.resource.canonical_name,
        summary: `Enriched (${record.status}) via ${record.enrichment_source}${record.preserved_previous ? ' · preserved previous' : ''}`,
        enrichment: record,
      });
      res.status(httpStatusForBridge(saveRes)).json({ ...saveRes.data, cached: false });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err), code: 'enrichment_error' });
    } finally {
      inFlightResearch3A.delete(id);
    }
  });

  app.post('/api/research-lab/3a/enrich-batch', async (req, res) => {
    const parsed = EnrichBatchSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid batch request.', code: 'validation_error' });
      return;
    }
    const t0 = Date.now();
    let targetIds: number[] = parsed.data.ids || [];
    if (targetIds.length === 0) {
      const ov = await callBridge<{
        resources?: Array<{ id: number; canonical_url: string | null; enrichment: { status: string } | null }>;
      }>({ op: 'research_overview' });
      if (!ov.ok || !Array.isArray(ov.data.resources)) {
        res.status(httpStatusForBridge(ov)).json(ov.data);
        return;
      }
      const candidates = ov.data.resources.filter((r) => {
        if (!r.canonical_url) return false;
        if (parsed.data.only_pending) {
          return !r.enrichment || r.enrichment.status === 'failed';
        }
        return true;
      });
      targetIds = candidates.slice(0, parsed.data.limit).map((r) => r.id);
    } else {
      targetIds = targetIds.slice(0, 15);
    }

    const results: Array<{ id: number; status: string; cached: boolean; source?: string; error?: string | null }> = [];
    for (const id of targetIds) {
      if (inFlightResearch3A.has(id)) {
        results.push({ id, status: 'skipped_busy', cached: false });
        continue;
      }
      inFlightResearch3A.add(id);
      try {
        const fetchRes = await callBridge<{
          resource?: CentralResourceForEnrich;
          previous?: Partial<Stage3AEnrichmentRecord> | null;
        }>({ op: 'research_get_resource_for_enrich', id });
        if (!fetchRes.ok || !fetchRes.data.resource) {
          results.push({ id, status: 'not_found', cached: false });
          continue;
        }
        const { cached, record } = await enrichCentralResource(
          fetchRes.data.resource,
          fetchRes.data.previous ?? null,
          { force: parsed.data.force }
        );
        if (!cached) {
          await callBridge({
            op: 'research_save_enrichment',
            registry_id: id,
            target_label: fetchRes.data.resource.canonical_name,
            summary: `Batch enrichment ${record.status} via ${record.enrichment_source}`,
            enrichment: record,
          });
        }
        results.push({ id, status: record.status, cached, source: record.enrichment_source, error: record.last_error });
      } catch (err) {
        results.push({ id, status: 'failed', cached: false, error: err instanceof Error ? err.message : String(err) });
      } finally {
        inFlightResearch3A.delete(id);
      }
    }

    const summary = `Processed ${results.length} resource(s): ${results.filter((r) => r.status === 'enriched' || r.status === 'partial').length} enriched/partial, ${results.filter((r) => r.cached).length} cached, ${results.filter((r) => r.status === 'failed' || r.status === 'unavailable').length} failed/unavailable.`;
    await callBridge({
      op: 'research_log_run',
      stage: '3A',
      target_label: `batch (${results.length})`,
      status: 'completed',
      summary,
      duration_ms: Date.now() - t0,
    });
    res.json({ ok: true, count: results.length, summary, results });
  });

  app.post('/api/research-lab/3a/apply/:id', async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid resource id.', code: 'invalid_input' });
      return;
    }
    const parsed = ApplyEnrichmentSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid apply request.', code: 'validation_error' });
      return;
    }
    const fetchRes = await callBridge<{
      resource?: CentralResourceForEnrich;
      previous?: Partial<Stage3AEnrichmentRecord> | null;
    }>({ op: 'research_get_resource_for_enrich', id });
    if (!fetchRes.ok || !fetchRes.data.resource || !fetchRes.data.previous) {
      res.status(404).json({ error: 'Enrichment record not found. Run enrichment first.', code: 'not_found' });
      return;
    }
    const enr = fetchRes.data.previous;
    const updates: Record<string, unknown> = {};
    for (const f of parsed.data.apply_fields) {
      if (f === 'canonical_name' && enr.official_title) {
        updates.canonical_name = enr.official_title.slice(0, 180);
      }
      if (f === 'canonical_url' && enr.canonical_url && /^https?:\/\//i.test(enr.canonical_url)) {
        const ui = normalizeSafeUrl(enr.canonical_url);
        if (ui.normalized_url) {
          updates.canonical_url = ui.canonical_url;
          updates.normalized_url = ui.normalized_url;
          updates.domain = ui.domain;
        }
      }
      if (f === 'curator_notes' && enr.description) {
        updates.curator_notes = enr.description.slice(0, 4000);
      }
      if (f === 'user_tags' && Array.isArray(enr.tags) && enr.tags.length > 0) {
        const merged = new Set(fetchRes.data.resource.user_tags || []);
        for (const t of enr.tags) {
          const clean = String(t).trim();
          if (clean && /^[\w\s./:+#-]+$/.test(clean) && merged.size < 25) merged.add(clean.slice(0, 48));
        }
        updates.user_tags = Array.from(merged);
      }
    }
    const applyRes = await callBridge({
      op: 'research_apply_enrichment',
      registry_id: id,
      apply_fields: parsed.data.apply_fields,
      updates,
    });
    res.status(httpStatusForBridge(applyRes)).json(applyRes.data);
  });

  app.post('/api/research-lab/3b/inspect', async (req, res) => {
    const parsed = InspectWebsiteSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid inspection request.', code: 'validation_error' });
      return;
    }
    let targetUrl = (parsed.data.url || '').trim();
    const registryId = parsed.data.registry_id ?? null;
    if (!targetUrl && registryId) {
      const rRes = await callBridge<{ resource?: { canonical_url?: string | null } }>({
        op: 'research_get_resource_for_enrich',
        id: registryId,
      });
      if (!rRes.ok || !rRes.data.resource?.canonical_url) {
        res.status(404).json({ error: 'Selected resource has no public URL to inspect.', code: 'no_url' });
        return;
      }
      targetUrl = rRes.data.resource.canonical_url;
    }
    const cacheKey = normalizeCacheKeyUrl(targetUrl) || targetUrl;
    if (inFlightResearch3B.has(cacheKey)) {
      res.status(409).json({ error: 'Inspection is already running for this URL.', code: 'already_running' });
      return;
    }
    inFlightResearch3B.add(cacheKey);
    try {
      const prevRes = await callBridge<{ inspection?: Partial<WebsiteInspectionRecord> | null }>({
        op: 'research_get_inspection',
        normalized_url: cacheKey,
      });
      const prev = prevRes.ok ? (prevRes.data.inspection ?? null) : null;
      const { cached, record } = await inspectWebsite(targetUrl, prev, {
        registryId,
        force: parsed.data.force,
        checkRobots: parsed.data.check_robots,
      });
      if (cached) {
        res.json({ ok: true, cached: true, inspection: record });
        return;
      }
      // Do not pollute saved inspections cache if URL itself was syntactically invalid
      if (record.error_kind === 'invalid_url') {
        res.status(400).json({ ok: false, error: record.error_message, code: 'invalid_url', inspection: record });
        return;
      }
      const saveRes = await callBridge({
        op: 'research_save_inspection',
        summary: `Inspection ${record.status}${record.http_status ? ` (HTTP ${record.http_status})` : ''}${record.preserved_previous ? ' · preserved previous' : ''}`,
        inspection: record,
      });
      res.status(httpStatusForBridge(saveRes)).json({ ...saveRes.data, cached: false });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err), code: 'inspection_error' });
    } finally {
      inFlightResearch3B.delete(cacheKey);
    }
  });

  app.post('/api/research-lab/3b/inspect-batch', async (req, res) => {
    const parsed = InspectBatchSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid batch inspect request.', code: 'validation_error' });
      return;
    }
    const t0 = Date.now();
    const results: Array<{ id: number; url: string | null; status: string; cached: boolean; error?: string | null }> = [];
    for (const rid of parsed.data.ids.slice(0, 10)) {
      const rRes = await callBridge<{ resource?: { canonical_url?: string | null } }>({
        op: 'research_get_resource_for_enrich',
        id: rid,
      });
      const url = rRes.data?.resource?.canonical_url || null;
      if (!url) {
        results.push({ id: rid, url: null, status: 'unavailable', cached: false, error: 'No URL' });
        continue;
      }
      const cacheKey = normalizeCacheKeyUrl(url) || url;
      if (inFlightResearch3B.has(cacheKey)) {
        results.push({ id: rid, url, status: 'skipped_busy', cached: false });
        continue;
      }
      inFlightResearch3B.add(cacheKey);
      try {
        const prevRes = await callBridge<{ inspection?: Partial<WebsiteInspectionRecord> | null }>({
          op: 'research_get_inspection',
          normalized_url: cacheKey,
        });
        const { cached, record } = await inspectWebsite(url, prevRes.data?.inspection ?? null, {
          registryId: rid,
          force: parsed.data.force,
          checkRobots: parsed.data.check_robots,
        });
        if (!cached && record.error_kind !== 'invalid_url') {
          await callBridge({
            op: 'research_save_inspection',
            summary: `Batch inspection ${record.status}`,
            inspection: record,
          });
        }
        results.push({ id: rid, url, status: record.status, cached, error: record.error_message });
      } catch (err) {
        results.push({ id: rid, url, status: 'failed', cached: false, error: err instanceof Error ? err.message : String(err) });
      } finally {
        inFlightResearch3B.delete(cacheKey);
      }
    }
    const summary = `Inspected ${results.length} URL(s): ${results.filter((r) => r.status === 'inspected' || r.status === 'partial').length} succeeded, ${results.filter((r) => r.cached).length} cached, ${results.filter((r) => r.status === 'failed' || r.status === 'blocked').length} failed/blocked.`;
    await callBridge({
      op: 'research_log_run',
      stage: '3B',
      target_label: `batch (${results.length})`,
      status: 'completed',
      summary,
      duration_ms: Date.now() - t0,
    });
    res.json({ ok: true, count: results.length, summary, results });
  });

  app.get('/api/research-lab/3b/inspections/:id', async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid inspection id.', code: 'invalid_input' });
      return;
    }
    const result = await callBridge({ op: 'research_get_inspection', id });
    res.status(httpStatusForBridge(result)).json(result.data);
  });

  app.delete('/api/research-lab/3b/inspections/:id', async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid inspection id.', code: 'invalid_input' });
      return;
    }
    const result = await callBridge({ op: 'research_delete_inspection', id });
    res.status(httpStatusForBridge(result)).json(result.data);
  });

  // ── Stage 3C: Repository Intelligence ──
  app.post('/api/research-lab/3c/analyze', async (req, res) => {
    const parsed = AnalyzeRepoSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid repository analysis request.', code: 'validation_error' });
      return;
    }
    let rawUrl = parsed.data.url || '';
    const regId = parsed.data.registry_id ?? null;
    if (!rawUrl && regId) {
      const rRes = await callBridge<{ resource?: { canonical_url?: string | null } }>({
        op: 'research_get_resource_for_enrich',
        id: regId,
      });
      rawUrl = rRes.data?.resource?.canonical_url || '';
      if (!rawUrl) {
        res.status(404).json({ error: 'Selected resource has no public repository URL.', code: 'no_url' });
        return;
      }
    }
    const target = parseRepositoryTarget(rawUrl);
    if (!target) {
      const { record } = await analyzeRepository(rawUrl, null, { registryId: regId, force: true });
      res.status(400).json({ ok: false, cached: false, repo: record, error: record.error_message, code: record.error_kind || 'unsupported_host' });
      return;
    }
    if (inFlightResearch3C.has(target.canonical_key)) {
      res.status(409).json({ error: 'Repository analysis is already running for this repo.', code: 'already_running' });
      return;
    }
    inFlightResearch3C.add(target.canonical_key);
    try {
      const prevRes = await callBridge<{ repo?: Partial<RepoIntelligenceRecord> | null }>({
        op: 'repo_intel_get',
        canonical_key: target.canonical_key,
      });
      const { cached, record } = await analyzeRepository(rawUrl, prevRes.data?.repo ?? null, {
        registryId: regId,
        force: parsed.data.force,
      });
      let saved = record;
      if (!cached) {
        const saveRes = await callBridge<{ repo?: RepoIntelligenceRecord }>({
          op: 'repo_intel_save',
          summary: `${record.canonical_key}: ${record.status}${record.stars !== null ? ` (${record.stars} stars, ${record.manifests.length} manifests, ${record.releases.length} releases)` : ''}`,
          repo: record,
        });
        if (!saveRes.ok) {
          res.status(httpStatusForBridge(saveRes)).json(saveRes.data);
          return;
        }
        saved = saveRes.data?.repo || record;
      }
      res.json({ ok: true, cached, repo: saved });
    } finally {
      inFlightResearch3C.delete(target.canonical_key);
    }
  });

  app.delete('/api/research-lab/3c/repos/:id', async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid repository analysis id.', code: 'invalid_input' });
      return;
    }
    const result = await callBridge({ op: 'repo_intel_delete', id });
    res.status(httpStatusForBridge(result)).json(result.data);
  });

  // ── Stage 3D: Modular Resource Research ──
  app.post('/api/research-lab/3d/research', async (req, res) => {
    const parsed = ResearchResourceSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid resource research request.', code: 'validation_error' });
      return;
    }
    const regId = parsed.data.registry_id ?? null;
    let vaultContext: VaultContextSnapshot | null = null;
    if (regId) {
      const vcRes = await callBridge<{ found?: boolean; context?: VaultContextSnapshot | null }>({
        op: 'resource_research_vault_context',
        registry_id: regId,
      });
      vaultContext = vcRes.data?.context ?? null;
    }
    const rawUrl = parsed.data.url || vaultContext?.canonical_url || null;
    const lockKey = (rawUrl ? normalizeCacheKeyUrl(rawUrl) || rawUrl : regId ? `registry:${regId}` : parsed.data.name || 'unknown');
    if (inFlightResearch3D.has(lockKey)) {
      res.status(409).json({ error: 'Resource research is already running for this target.', code: 'already_running' });
      return;
    }
    inFlightResearch3D.add(lockKey);
    try {
      const prevRes = await callBridge<{ research?: Partial<ResourceResearchRecord> | null }>({
        op: 'resource_research_get',
        research_key: lockKey,
      });
      let existingRepoIntel: Partial<RepoIntelligenceRecord> | null = null;
      if (rawUrl) {
        const repoTarget = parseRepositoryTarget(rawUrl);
        if (repoTarget) {
          const riRes = await callBridge<{ repo?: Partial<RepoIntelligenceRecord> | null }>({
            op: 'repo_intel_get',
            canonical_key: repoTarget.canonical_key,
          });
          existingRepoIntel = riRes.data?.repo ?? null;
        }
      }
      const { cached, record } = await researchResource({
        registryId: regId,
        url: rawUrl,
        name: parsed.data.name || vaultContext?.canonical_name || null,
        vaultContext,
        prev: prevRes.data?.research ?? null,
        existingRepoIntel,
        force: parsed.data.force,
        offlineOnly: parsed.data.offline_only,
      });
      if (record.error_kind === 'invalid_url') {
        res.status(400).json({ ok: false, cached: false, research: record, error: record.error_message, code: 'invalid_url' });
        return;
      }
      let saved = record;
      if (!cached) {
        const saveRes = await callBridge<{ research?: ResourceResearchRecord }>({
          op: 'resource_research_save',
          summary: `${record.canonical_name} (${record.resource_kind}): ${record.status} · ${record.sources.length} adapter(s), ${record.key_facts.length} fact(s)`,
          research: record,
        });
        if (!saveRes.ok) {
          res.status(httpStatusForBridge(saveRes)).json(saveRes.data);
          return;
        }
        saved = saveRes.data?.research || record;
      }
      res.json({ ok: true, cached, research: saved });
    } finally {
      inFlightResearch3D.delete(lockKey);
    }
  });

  app.delete('/api/research-lab/3d/research/:id', async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid resource research id.', code: 'invalid_input' });
      return;
    }
    const result = await callBridge({ op: 'resource_research_delete', id });
    res.status(httpStatusForBridge(result)).json(result.data);
  });

  // ── Stage 3E: Claim Extraction & Verification (100% local & offline) ──
  app.get('/api/research-lab/3e', async (req, res) => {
    const includeSynthetic = String(req.query.include_synthetic ?? 'true') !== 'false';
    const result = await callBridge({ op: 'claims_overview', include_synthetic: includeSynthetic });
    res.status(httpStatusForBridge(result)).json(result.data);
  });

  app.post('/api/research-lab/3e/extract', async (req, res) => {
    const parsed = ExtractClaimsRequestSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid extraction options.', code: 'validation_error' });
      return;
    }
    const t0 = Date.now();
    const corpusRes = await callBridge<{ corpus?: VaultCorpusRaw }>({ op: 'claims_evidence_corpus' });
    if (!corpusRes.ok || !corpusRes.data?.corpus) {
      res.status(httpStatusForBridge(corpusRes)).json(corpusRes.data);
      return;
    }
    const drafts = extractClaimsFromCorpus(corpusRes.data.corpus, {
      includeEvidenceMap: parsed.data.include_evidence_map,
      maxClaims: parsed.data.max_claims,
    });
    const saveRes = await callBridge<{ inserted?: number; updated?: number; total?: number; ids?: number[] }>({
      op: 'claims_upsert_batch',
      claims: drafts,
    });
    if (!saveRes.ok) {
      res.status(httpStatusForBridge(saveRes)).json(saveRes.data);
      return;
    }
    await callBridge({
      op: 'research_log_run',
      stage: '3E',
      target_label: 'extract-claims',
      status: 'completed',
      summary: `Extracted ${drafts.length} claim(s) (+${saveRes.data.inserted ?? 0} new, ${saveRes.data.updated ?? 0} updated)`,
      duration_ms: Date.now() - t0,
    });
    const overview = await callBridge({ op: 'claims_overview', include_synthetic: true });
    res.json({
      ok: true,
      extracted: drafts.length,
      inserted: saveRes.data.inserted ?? 0,
      updated: saveRes.data.updated ?? 0,
      total: saveRes.data.total ?? 0,
      duration_ms: Date.now() - t0,
      ...(overview.ok ? overview.data : {}),
    });
  });

  app.post('/api/research-lab/3e/claims', async (req, res) => {
    const parsed = CustomClaimSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid claim input.', code: 'validation_error' });
      return;
    }
    const rawUrl = parsed.data.source_url?.trim() || null;
    const safeUrl = rawUrl ? normalizeSafeClaimUrl(rawUrl) : null;
    if (rawUrl && !safeUrl) {
      res.status(400).json({ error: 'Only valid public http/https source URLs are allowed.', code: 'invalid_url' });
      return;
    }
    const { claimType: autoType, slot } = classifyClaimTypeAndSlot(parsed.data.claim_text);
    const claimType = parsed.data.claim_type ?? autoType;
    const polarity = detectPolarity(parsed.data.claim_text);
    const exactSource = parsed.data.exact_source_text || parsed.data.claim_text;
    const now = Math.floor(Date.now() / 1000);
    const claimKey = crypto
      .createHash('sha256')
      .update(`${parsed.data.is_synthetic ? 'synth' : 'manual'}|${parsed.data.subject_name.toLowerCase()}|${normalizeClaimText(parsed.data.claim_text)}`)
      .digest('hex')
      .slice(0, 32);
    const indGroup = parsed.data.independence_group?.trim()
      || deriveIndependenceGroup({
        sourceUrl: safeUrl,
        sourceKind: parsed.data.is_synthetic ? 'synthetic_fixture' : 'manual_input',
        subjectName: parsed.data.subject_name,
      });

    const upsertRes = await callBridge<{ ids?: number[] }>({
      op: 'claims_upsert_batch',
      claims: [{
        claim_key: claimKey,
        registry_id: null,
        subject_name: parsed.data.subject_name,
        claim_text: parsed.data.claim_text,
        exact_source_text: exactSource,
        claim_type: claimType,
        polarity,
        source_kind: parsed.data.is_synthetic ? 'manual_input' : 'manual_input',
        source_table: parsed.data.is_synthetic ? 'synthetic_fixture' : 'manual_entry',
        source_record_id: claimKey.slice(0, 12),
        source_url: safeUrl,
        independence_group: indGroup,
        location_context: parsed.data.location_context || 'manual_entry',
        extraction_method: parsed.data.is_synthetic ? 'synthetic_fixture' : 'manual_entry',
        extraction_confidence: 1.0,
        structured_slot: slot,
        provenance: {
          stage: '3E',
          manual: true,
          synthetic_fixture: parsed.data.is_synthetic,
        },
        is_synthetic: parsed.data.is_synthetic,
        extracted_at: now,
      }],
    });
    if (!upsertRes.ok || !upsertRes.data.ids?.length) {
      res.status(httpStatusForBridge(upsertRes)).json(upsertRes.data);
      return;
    }
    const cid = upsertRes.data.ids[0];
    const detailRes = await callBridge({ op: 'claim_get', id: cid });
    res.status(201).json({ ok: true, id: cid, ...(detailRes.ok ? detailRes.data : {}) });
  });

  app.get('/api/research-lab/3e/claims/:id', async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid claim ID.', code: 'invalid_id' });
      return;
    }
    const result = await callBridge({ op: 'claim_get', id });
    if (!result.ok || !(result.data as { claim?: unknown })?.claim) {
      res.status(404).json({ error: 'Claim not found.', code: 'not_found' });
      return;
    }
    res.json(result.data);
  });

  app.post('/api/research-lab/3e/claims/:id/verify', async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid claim ID.', code: 'invalid_id' });
      return;
    }
    const parsed = VerifyClaimRequestSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid verify request.', code: 'validation_error' });
      return;
    }
    const t0 = Date.now();
    const [claimRes, corpusRes] = await Promise.all([
      callBridge<{ claim?: ClaimRecord | null }>({ op: 'claim_get', id }),
      callBridge<{ corpus?: VaultCorpusRaw }>({ op: 'claims_evidence_corpus' }),
    ]);
    const claim = claimRes.data?.claim;
    if (!claimRes.ok || !claim) {
      res.status(404).json({ error: 'Claim not found.', code: 'not_found' });
      return;
    }
    if (!corpusRes.ok || !corpusRes.data?.corpus) {
      res.status(httpStatusForBridge(corpusRes)).json(corpusRes.data);
      return;
    }
    const corpus = buildEvidenceCorpus(corpusRes.data.corpus);
    const now = Math.floor(Date.now() / 1000);
    const expectedKey = crypto
      .createHash('sha256')
      .update(`${normalizeClaimText(claim.subject_name)}|${normalizeClaimText(claim.claim_text)}|${claim.structured_slot?.normalized ?? ''}|${claim.independence_group}|${computeCorpusSignature(corpus)}`)
      .digest('hex')
      .slice(0, 24);

    if (
      !parsed.data.force &&
      claim.latest_verification &&
      claim.latest_verification.cache_key === expectedKey &&
      typeof claim.latest_verification.cache_expires_at === 'number' &&
      claim.latest_verification.cache_expires_at > now
    ) {
      res.json({ ok: true, cached: true, claim, verification: claim.latest_verification });
      return;
    }

    const verif = verifyClaimAgainstCorpus(claim, corpus);
    const saveRes = await callBridge({
      op: 'claim_save_verification',
      claim_id: id,
      verification: verif,
    });
    if (!saveRes.ok) {
      res.status(httpStatusForBridge(saveRes)).json(saveRes.data);
      return;
    }
    await callBridge({
      op: 'research_log_run',
      stage: '3E',
      target_label: `verify-claim:${id}`,
      status: verif.verdict,
      summary: `${claim.subject_name}: ${verif.verdict} (+${verif.supporting_groups}/-${verif.contradicting_groups}, echoes=${verif.same_origin_count}, dups=${verif.duplicate_count})`,
      duration_ms: Date.now() - t0,
    });
    res.json({ ok: true, cached: false, ...saveRes.data });
  });

  app.post('/api/research-lab/3e/verify-all', async (req, res) => {
    const force = Boolean(req.body?.force);
    const t0 = Date.now();
    const [overviewRes, corpusRes] = await Promise.all([
      callBridge<{ claims?: ClaimRecord[] }>({ op: 'claims_overview', include_synthetic: true }),
      callBridge<{ corpus?: VaultCorpusRaw }>({ op: 'claims_evidence_corpus' }),
    ]);
    if (!overviewRes.ok || !corpusRes.ok || !corpusRes.data?.corpus) {
      res.status(500).json({ error: 'Failed to load claims or evidence corpus.', code: 'load_error' });
      return;
    }
    const claims = overviewRes.data.claims || [];
    const corpus = buildEvidenceCorpus(corpusRes.data.corpus);
    const index = buildMiniSearchIndex(corpus);
    const corpusSig = computeCorpusSignature(corpus);
    const now = Math.floor(Date.now() / 1000);
    let verifiedCount = 0;
    let cachedCount = 0;
    const tally: Record<string, number> = { supported: 0, contradicted: 0, mixed: 0, insufficient_evidence: 0 };

    for (const claim of claims) {
      const expectedKey = crypto
        .createHash('sha256')
        .update(`${normalizeClaimText(claim.subject_name)}|${normalizeClaimText(claim.claim_text)}|${claim.structured_slot?.normalized ?? ''}|${claim.independence_group}|${corpusSig}`)
        .digest('hex')
        .slice(0, 24);
      if (
        !force &&
        claim.latest_verification &&
        claim.latest_verification.cache_key === expectedKey &&
        typeof claim.latest_verification.cache_expires_at === 'number' &&
        claim.latest_verification.cache_expires_at > now
      ) {
        cachedCount++;
        tally[claim.latest_verification.verdict] = (tally[claim.latest_verification.verdict] ?? 0) + 1;
        continue;
      }
      const verif = verifyClaimAgainstCorpus(claim, corpus, index);
      await callBridge({ op: 'claim_save_verification', claim_id: claim.id, verification: verif });
      verifiedCount++;
      tally[verif.verdict] = (tally[verif.verdict] ?? 0) + 1;
    }

    await callBridge({
      op: 'research_log_run',
      stage: '3E',
      target_label: 'verify-all-claims',
      status: 'completed',
      summary: `Verified ${verifiedCount} claim(s) (${cachedCount} cached) across ${corpus.length} evidence records`,
      duration_ms: Date.now() - t0,
    });
    const refreshed = await callBridge({ op: 'claims_overview', include_synthetic: true });
    res.json({
      ok: true,
      verified_count: verifiedCount,
      cached_count: cachedCount,
      corpus_size: corpus.length,
      tally,
      duration_ms: Date.now() - t0,
      ...(refreshed.ok ? refreshed.data : {}),
    });
  });

  app.delete('/api/research-lab/3e/claims/:id', async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid claim ID.', code: 'invalid_id' });
      return;
    }
    const result = await callBridge({ op: 'claim_delete', id });
    res.status(httpStatusForBridge(result)).json(result.data);
  });

  app.delete('/api/research-lab/3e/synthetic', async (_req, res) => {
    const result = await callBridge({ op: 'claims_clear_synthetic' });
    res.status(httpStatusForBridge(result)).json(result.data);
  });

  // ── Batch 3D: Stage 3F Trust Assessment, Citations & Contradiction Handling ──

  async function recomputeAndSaveTrustBatch() {
    const corpusRes = await callBridge<TrustCorpusRaw & { ok?: boolean }>({ op: 'trust_corpus' });
    if (!corpusRes.ok || !corpusRes.data) {
      return { ok: false as const, error: 'Failed to load trust corpus from SQLite.' };
    }
    const citations = buildCitationsFromVault(corpusRes.data);
    const conflicts = buildConflictItems(corpusRes.data);
    const assessments = computeTrustAssessments(corpusRes.data, citations, conflicts);
    const saveRes = await callBridge<{ ok?: boolean; assessments?: number; citations?: number; conflicts?: number }>({
      op: 'trust_save_assessment_batch',
      assessments,
      citations,
      conflicts,
    });
    if (!saveRes.ok) {
      return { ok: false as const, error: 'Failed to persist trust assessments and citations.' };
    }
    return {
      ok: true as const,
      saved: saveRes.data,
    };
  }

  app.get('/api/research-lab/3f', async (_req, res) => {
    const result = await callBridge({ op: 'trust_overview' });
    res.status(httpStatusForBridge(result)).json(result.data);
  });

  app.post('/api/research-lab/3f/reassess', async (_req, res) => {
    const t0 = Date.now();
    const out = await recomputeAndSaveTrustBatch();
    if (!out.ok) {
      res.status(500).json({ error: out.error, code: 'trust_reassess_failed' });
      return;
    }
    const overview = await callBridge<{ counts?: Record<string, unknown> }>({ op: 'trust_overview' });
    const counts = overview.data?.counts || {};
    await callBridge({
      op: 'research_log_run',
      stage: '3F',
      target_label: 'trust-reassess',
      status: 'completed',
      summary: `Assessed ${out.saved?.assessments ?? 0} source(s), compiled ${out.saved?.citations ?? 0} citation(s), tracked ${out.saved?.conflicts ?? 0} conflict(s)`,
      duration_ms: Date.now() - t0,
    });
    res.json({
      ok: true,
      duration_ms: Date.now() - t0,
      saved: out.saved,
      counts,
      ...(overview.ok ? overview.data : {}),
    });
  });

  app.post('/api/research-lab/3f/resolve', async (req, res) => {
    const parsed = ResolveConflictSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid resolution input.', code: 'validation_error' });
      return;
    }
    const t0 = Date.now();
    const result = await callBridge<{ ok?: boolean; conflict?: Record<string, unknown> }>({
      op: 'conflict_resolve',
      id: parsed.data.id,
      resolution_status: parsed.data.resolution_status,
      preferred_source: parsed.data.preferred_source ?? null,
      rationale: parsed.data.rationale ?? null,
    });
    if (!result.ok) {
      res.status(httpStatusForBridge(result)).json(result.data);
      return;
    }
    // Re-score affected trust assessments so resolved/unresolved contradiction state updates immediately
    await recomputeAndSaveTrustBatch();
    const overview = await callBridge({ op: 'trust_overview' });
    await callBridge({
      op: 'research_log_run',
      stage: '3F',
      target_label: `conflict:${parsed.data.id}`,
      status: parsed.data.resolution_status,
      summary: `Updated contradiction #${parsed.data.id} -> ${parsed.data.resolution_status}`,
      duration_ms: Date.now() - t0,
    });
    res.json({
      ok: true,
      conflict: result.data?.conflict ?? null,
      ...(overview.ok ? overview.data : {}),
    });
  });

  app.get('/api/research-lab/3f/export', async (req, res) => {
    const rawFmt = String(req.query.format || 'bibtex').trim().toLowerCase();
    const fmt = (rawFmt === 'csl' || rawFmt === 'csl-json' || rawFmt === 'json'
      ? 'csl'
      : rawFmt === 'ris'
        ? 'ris'
        : rawFmt === 'apa' || rawFmt === 'text'
          ? 'apa'
          : 'bibtex') as 'bibtex' | 'csl' | 'ris' | 'apa';
    const citRes = await callBridge<{ ok?: boolean; citations?: Array<Record<string, unknown>> }>({ op: 'citations_export' });
    if (!citRes.ok) {
      res.status(httpStatusForBridge(citRes)).json(citRes.data);
      return;
    }
    const citations = citRes.data?.citations ?? [];
    const formatted = formatCitationsExport(citations, fmt);
    if (String(req.query.download || '') === '1') {
      res.setHeader('Content-Disposition', `attachment; filename="hikidashi-citations.${formatted.ext}"`);
    }
    res.setHeader('Content-Type', formatted.mime);
    res.send(formatted.body);
  });

  // ── Batch 3D: Stage 3G Research History, RFC 6902 Diffs & Croner Schedules ──

  app.get('/api/research-lab/3g', async (_req, res) => {
    const result = await callBridge({ op: 'history_overview' });
    res.status(httpStatusForBridge(result)).json(result.data);
  });

  app.post('/api/research-lab/3g/capture-snapshots', async (req, res) => {
    const t0 = Date.now();
    const triggerKind = typeof req.body?.trigger_kind === 'string' && req.body.trigger_kind.trim()
      ? req.body.trigger_kind.trim().slice(0, 40)
      : 'manual';
    const recordUnchanged = Boolean(req.body?.record_unchanged);

    const rawRes = await callBridge<HistoryRawInput & Record<string, unknown>>({ op: 'history_targets_raw' });
    if (!rawRes.ok || !rawRes.data) {
      res.status(httpStatusForBridge(rawRes)).json(rawRes.data);
      return;
    }
    const drafts = buildNormalizedTargetSnapshots(rawRes.data, triggerKind);
    const saveRes = await callBridge<{ ok?: boolean; created?: number; changed?: number; skipped_unchanged?: number }>({
      op: 'history_save_snapshots',
      snapshots: drafts,
      record_unchanged: recordUnchanged,
    });
    if (!saveRes.ok) {
      res.status(httpStatusForBridge(saveRes)).json(saveRes.data);
      return;
    }
    const overview = await callBridge({ op: 'history_overview' });
    await callBridge({
      op: 'research_log_run',
      stage: '3G',
      target_label: 'capture-snapshots',
      status: 'completed',
      summary: `Evaluated ${drafts.length} target(s): ${saveRes.data?.created ?? 0} saved (${saveRes.data?.changed ?? 0} changed, ${saveRes.data?.skipped_unchanged ?? 0} unchanged)`,
      duration_ms: Date.now() - t0,
    });
    res.json({
      ok: true,
      evaluated_targets: drafts.length,
      ...(saveRes.data || {}),
      ...(overview.ok ? overview.data : {}),
    });
  });

  app.get('/api/research-lab/3g/history/:targetKey', async (req, res) => {
    const targetKey = decodeURIComponent(String(req.params.targetKey || '')).trim();
    const targetType = typeof req.query.target_type === 'string' ? req.query.target_type.trim() : '';
    if (!targetKey) {
      res.status(400).json({ error: 'Target key is required.', code: 'validation_error' });
      return;
    }
    const result = await callBridge({ op: 'history_target_versions', target_key: targetKey, target_type: targetType });
    res.status(httpStatusForBridge(result)).json(result.data);
  });

  app.post('/api/research-lab/3g/schedules', async (req, res) => {
    const parsed = UpsertScheduleSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid schedule configuration.', code: 'validation_error' });
      return;
    }
    const urlCheck = validateSafePublicScheduleUrl(parsed.data.target_url);
    if (!urlCheck.safe) {
      res.status(400).json({ error: urlCheck.reason || 'Unsafe schedule target URL.', code: 'unsafe_url' });
      return;
    }
    const cronExpr =
      parsed.data.cadence_label === 'custom'
        ? (parsed.data.cron_expr || '').trim()
        : (parsed.data.cron_expr?.trim() || CADENCE_TO_CRON[parsed.data.cadence_label]);
    if (!cronExpr) {
      res.status(400).json({ error: 'Cron expression is required when using custom cadence.', code: 'invalid_cron' });
      return;
    }
    const cronRes = validateAndComputeNextRun(cronExpr);
    if (!cronRes.valid || cronRes.next_run_at === null) {
      res.status(400).json({ error: cronRes.error || 'Invalid cron expression.', code: 'invalid_cron' });
      return;
    }
    const scheduleKey = `${parsed.data.target_type}:${parsed.data.target_key}`.slice(0, 220);
    const saveRes = await callBridge({
      op: 'schedules_upsert',
      schedule: {
        schedule_key: scheduleKey,
        target_type: parsed.data.target_type,
        target_key: parsed.data.target_key,
        target_label: parsed.data.target_label,
        target_url: urlCheck.url,
        registry_id: parsed.data.registry_id ?? null,
        cron_expr: cronExpr,
        cadence_label: parsed.data.cadence_label,
        enabled: parsed.data.enabled,
        offline_policy: parsed.data.offline_policy,
        next_run_at: cronRes.next_run_at,
      },
    });
    if (!saveRes.ok) {
      res.status(httpStatusForBridge(saveRes)).json(saveRes.data);
      return;
    }
    res.status(201).json({
      ok: true,
      next_runs_preview: cronRes.next_runs_preview,
      ...(saveRes.data || {}),
    });
  });

  app.patch('/api/research-lab/3g/schedules/:id', async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid schedule ID.', code: 'invalid_id' });
      return;
    }
    const parsed = PatchScheduleSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid patch payload.', code: 'validation_error' });
      return;
    }
    const curRes = await callBridge<{ schedule?: Record<string, unknown> | null }>({ op: 'schedule_get', id });
    if (!curRes.ok || !curRes.data?.schedule) {
      res.status(404).json({ error: 'Schedule not found.', code: 'not_found' });
      return;
    }
    const cur = curRes.data.schedule;
    let cronExpr = String(cur.cron_expr || '0 2 * * 0');
    const cadence = parsed.data.cadence_label || (String(cur.cadence_label) as 'hourly' | 'daily' | 'weekly' | 'monthly' | 'custom');
    if (parsed.data.cron_expr) {
      cronExpr = parsed.data.cron_expr.trim();
    } else if (parsed.data.cadence_label && parsed.data.cadence_label !== 'custom') {
      cronExpr = CADENCE_TO_CRON[parsed.data.cadence_label];
    }
    const cronRes = validateAndComputeNextRun(cronExpr);
    if (!cronRes.valid || cronRes.next_run_at === null) {
      res.status(400).json({ error: cronRes.error || 'Invalid cron expression.', code: 'invalid_cron' });
      return;
    }
    const result = await callBridge({
      op: 'schedule_patch',
      id,
      enabled: parsed.data.enabled,
      cron_expr: cronExpr,
      cadence_label: cadence,
      next_run_at: cronRes.next_run_at,
      offline_policy: parsed.data.offline_policy,
    });
    res.status(httpStatusForBridge(result)).json({
      ...(result.data || {}),
      next_runs_preview: cronRes.next_runs_preview,
    });
  });

  app.post('/api/research-lab/3g/schedules/:id/run', async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid schedule ID.', code: 'invalid_id' });
      return;
    }
    const t0 = Date.now();
    const mode = String(req.body?.mode || 'auto').trim().toLowerCase();
    const schedRes = await callBridge<{ schedule?: Record<string, unknown> | null }>({ op: 'schedule_get', id });
    if (!schedRes.ok || !schedRes.data?.schedule) {
      res.status(404).json({ error: 'Schedule not found.', code: 'not_found' });
      return;
    }
    const sched = schedRes.data.schedule;
    const cronRes = validateAndComputeNextRun(String(sched.cron_expr || '0 2 * * 0'));
    const nextRunAt = cronRes.next_run_at ?? Math.floor(Date.now() / 1000) + 86400;

    const rawRes = await callBridge<HistoryRawInput & Record<string, unknown>>({ op: 'history_targets_raw' });
    if (!rawRes.ok || !rawRes.data) {
      res.status(500).json({ error: 'Failed to inspect vault state for schedule run.', code: 'load_error' });
      return;
    }

    const targetType = String(sched.target_type || '');
    const targetKey = String(sched.target_key || '');
    const prevKey = `${targetType}|${targetKey}`;
    const prevSnap = rawRes.data.latest_by_key?.[prevKey];
    let lastStatus = 'unchanged';
    let lastError: string | null = null;
    let savedSnapshotResult: Record<string, unknown> | null = null;

    if (mode === 'offline_preserve') {
      // Explicit offline policy preservation: verify existing valid snapshot remains untouched & record audit preservation
      const preservedPayload = prevSnap?.snapshot ?? { target_key: targetKey, note: 'No prior network fetch cached yet' };
      const savePres = await callBridge<Record<string, unknown>>({
        op: 'history_save_snapshots',
        record_unchanged: true,
        snapshots: [
          {
            target_type: targetType,
            target_key: targetKey,
            target_label: String(sched.target_label || targetKey),
            registry_id: sched.registry_id ?? null,
            content_digest: prevSnap?.content_digest || 'offline-preserved',
            trigger_kind: 'scheduled',
            status: 'offline_preserved',
            snapshot: preservedPayload,
            diff_patch: [],
            change_summary: 'Offline/local-only run — prior valid research snapshot preserved without network loss',
            changes_count: 0,
            provenance: { mode: 'offline_preserve', cron_expr: sched.cron_expr, offline_policy: sched.offline_policy },
            captured_at: Math.floor(Date.now() / 1000),
          },
        ],
      });
      lastStatus = 'offline_preserved';
      savedSnapshotResult = savePres.data || null;
    } else {
      // Local state comparison (or live safe check when mode === 'live_refresh')
      if (mode === 'live_refresh' && sched.target_url) {
        const urlCheck = validateSafePublicScheduleUrl(String(sched.target_url));
        if (!urlCheck.safe) {
          lastStatus = 'failed_preserved';
          lastError = urlCheck.reason || 'Blocked unsafe URL';
        } else {
          try {
            if (targetType === 'inspection') {
              await inspectWebsite(urlCheck.url!, null, { checkRobots: true });
            } else if (targetType === 'repository') {
              await analyzeRepository(urlCheck.url!, null, {});
            } else if (targetType === 'resource_research') {
              await researchResource({ url: urlCheck.url! });
            } else if (targetType === 'enrichment' && sched.registry_id) {
              const regRes = await callBridge<{ resources?: CentralResourceForEnrich[] }>({ op: 'research_overview' });
              const found = regRes.data?.resources?.find((r) => r.id === Number(sched.registry_id));
              if (found) await enrichCentralResource(found, {}, {});
            }
          } catch (err) {
            lastStatus = 'failed_preserved';
            lastError = err instanceof Error ? err.message : 'Network unavailable';
          }
        }
      }

      if (lastStatus !== 'failed_preserved') {
        const freshRaw = mode === 'live_refresh'
          ? await callBridge<HistoryRawInput & Record<string, unknown>>({ op: 'history_targets_raw' })
          : rawRes;
        const drafts = freshRaw.ok && freshRaw.data ? buildNormalizedTargetSnapshots(freshRaw.data, 'scheduled') : [];
        const match = drafts.find((d) => d.target_type === targetType && d.target_key === targetKey);
        if (match) {
          const saveOne = await callBridge<Record<string, unknown>>({
            op: 'history_save_snapshots',
            snapshots: [match],
            record_unchanged: false,
          });
          savedSnapshotResult = saveOne.data || null;
          lastStatus = match.status === 'changed' || (saveOne.data?.changed as number) > 0
            ? 'changed'
            : (saveOne.data?.created as number) > 0
              ? 'recorded'
              : 'unchanged';
        } else {
          lastStatus = 'offline_preserved';
          lastError = 'Target not currently present in research tables; existing history preserved.';
        }
      } else if (prevSnap?.snapshot) {
        await callBridge({
          op: 'history_save_snapshots',
          record_unchanged: true,
          snapshots: [
            {
              target_type: targetType,
              target_key: targetKey,
              target_label: String(sched.target_label || targetKey),
              registry_id: sched.registry_id ?? null,
              content_digest: prevSnap.content_digest || 'failed-preserved',
              trigger_kind: 'scheduled',
              status: 'failed_preserved',
              snapshot: prevSnap.snapshot,
              diff_patch: [],
              change_summary: `Refresh failed (${lastError || 'offline'}) — prior valid snapshot preserved`,
              changes_count: 0,
              provenance: { mode, error: lastError },
              captured_at: Math.floor(Date.now() / 1000),
            },
          ],
        });
      }
    }

    const recRes = await callBridge<{ schedule?: Record<string, unknown> }>({
      op: 'schedule_record_run',
      id,
      last_status: lastStatus,
      last_error: lastError,
      next_run_at: nextRunAt,
    });
    await callBridge({
      op: 'research_log_run',
      stage: '3G',
      target_label: `schedule:${id}:${targetKey}`,
      status: lastStatus,
      summary: `${String(sched.target_label || targetKey)}: ${lastStatus}${lastError ? ` (${lastError})` : ''}`,
      duration_ms: Date.now() - t0,
    });
    res.json({
      ok: true,
      run_status: lastStatus,
      error_detail: lastError,
      snapshot_result: savedSnapshotResult,
      schedule: recRes.data?.schedule ?? null,
      next_runs_preview: cronRes.next_runs_preview,
    });
  });

  app.post('/api/research-lab/3g/run-due', async (req, res) => {
    const t0 = Date.now();
    const includeAllEnabled = Boolean(req.body?.run_all_enabled);
    const histRes = await callBridge<{ schedules?: Array<Record<string, unknown>> }>({ op: 'history_overview' });
    const rawRes = await callBridge<HistoryRawInput & { ok?: boolean }>({ op: 'history_targets_raw' });
    if (!histRes.ok || !rawRes.ok || !rawRes.data) {
      res.status(500).json({ error: 'Failed to inspect schedules and targets.', code: 'load_error' });
      return;
    }
    const now = Math.floor(Date.now() / 1000);
    const schedules = (histRes.data?.schedules || []).filter(
      (s) => Boolean(s.enabled) && (includeAllEnabled || Number(s.next_run_at || 0) <= now),
    );
    const drafts = buildNormalizedTargetSnapshots(rawRes.data, 'scheduled');
    const executed: Array<{ id: number; target: string; status: string }> = [];

    for (const sched of schedules) {
      const sid = Number(sched.id);
      const ttype = String(sched.target_type || '');
      const tkey = String(sched.target_key || '');
      const cronRes = validateAndComputeNextRun(String(sched.cron_expr || '0 2 * * 0'));
      const nextRunAt = cronRes.next_run_at ?? now + 86400;
      const match = drafts.find((d) => d.target_type === ttype && d.target_key === tkey);
      let runStatus = 'unchanged';
      if (match) {
        const sv = await callBridge<{ changed?: number; created?: number }>({
          op: 'history_save_snapshots',
          snapshots: [match],
          record_unchanged: false,
        });
        if ((sv.data?.changed ?? 0) > 0) runStatus = 'changed';
        else if ((sv.data?.created ?? 0) > 0) runStatus = 'recorded';
      }
      await callBridge({
        op: 'schedule_record_run',
        id: sid,
        last_status: runStatus,
        last_error: null,
        next_run_at: nextRunAt,
      });
      executed.push({ id: sid, target: String(sched.target_label || tkey), status: runStatus });
    }

    const overview = await callBridge({ op: 'history_overview' });
    await callBridge({
      op: 'research_log_run',
      stage: '3G',
      target_label: 'run-due-schedules',
      status: 'completed',
      summary: `Executed ${executed.length} schedule(s)`,
      duration_ms: Date.now() - t0,
    });
    res.json({
      ok: true,
      executed_count: executed.length,
      executed,
      ...(overview.ok ? overview.data : {}),
    });
  });

  app.delete('/api/research-lab/3g/schedules/:id', async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid schedule ID.', code: 'invalid_id' });
      return;
    }
    const result = await callBridge({ op: 'schedule_delete', id });
    res.status(httpStatusForBridge(result)).json(result.data);
  });

  app.post('/api/research-lab/verify/:substage', async (req, res) => {
    const substage = String(req.params.substage || '').trim().toUpperCase();
    if (
      substage !== '3A' &&
      substage !== '3B' &&
      substage !== '3C' &&
      substage !== '3D' &&
      substage !== '3E' &&
      substage !== '3F' &&
      substage !== '3G'
    ) {
      res.status(400).json({ error: 'Only 3A–3G verification is supported (Stages 4–6 remain planned).', code: 'invalid_substage' });
      return;
    }
    const t0 = Date.now();
    const dbStatsRes = await callBridge<{
      ok?: boolean;
      integrity?: string;
      enrich_total?: number;
      enrich_ok?: number;
      insp_total?: number;
      insp_ok?: number;
      repo_total?: number;
      repo_ok?: number;
      repo_dups?: number;
      rr_total?: number;
      rr_ok?: number;
      rr_dups?: number;
      claims_total?: number;
      claims_verified?: number;
      claims_dups?: number;
      verifications_total?: number;
      trust_total?: number;
      trust_dups?: number;
      citations_total?: number;
      citations_dups?: number;
      conflicts_total?: number;
      conflicts_resolved?: number;
      snapshots_total?: number;
      schedules_total?: number;
    }>({ op: 'research_stats' });
    const stats = {
      ok: Boolean(dbStatsRes.ok && dbStatsRes.data?.ok),
      integrity: dbStatsRes.data?.integrity,
      enrich_total: dbStatsRes.data?.enrich_total,
      enrich_ok: dbStatsRes.data?.enrich_ok,
      insp_total: dbStatsRes.data?.insp_total,
      insp_ok: dbStatsRes.data?.insp_ok,
      repo_total: dbStatsRes.data?.repo_total,
      repo_ok: dbStatsRes.data?.repo_ok,
      repo_dups: dbStatsRes.data?.repo_dups,
      rr_total: dbStatsRes.data?.rr_total,
      rr_ok: dbStatsRes.data?.rr_ok,
      rr_dups: dbStatsRes.data?.rr_dups,
    };
    let checks: Array<{ name: string; ok?: boolean; passed?: boolean; detail: string }>;
    if (substage === '3A') checks = await runStage3AVerificationChecks(stats);
    else if (substage === '3B') checks = await runStage3BVerificationChecks(stats);
    else if (substage === '3C') checks = await runStage3CVerificationChecks(stats);
    else if (substage === '3D') checks = await runStage3DVerificationChecks(stats);
    else if (substage === '3E') {
      const r3e = runStage3EVerificationChecks({
        integrity: dbStatsRes.data?.integrity || 'unknown',
        claims_total: dbStatsRes.data?.claims_total ?? 0,
        claims_verified: dbStatsRes.data?.claims_verified ?? 0,
        claims_dups: dbStatsRes.data?.claims_dups ?? 0,
        verifications_total: dbStatsRes.data?.verifications_total ?? 0,
      });
      checks = r3e.checks.map((c) => ({ name: c.name, ok: c.passed, detail: c.detail }));
    } else if (substage === '3F') {
      const r3f = runStage3FVerificationChecks({
        integrity: dbStatsRes.data?.integrity || 'unknown',
        trust_total: dbStatsRes.data?.trust_total ?? 0,
        trust_dups: dbStatsRes.data?.trust_dups ?? 0,
        citations_total: dbStatsRes.data?.citations_total ?? 0,
        citations_dups: dbStatsRes.data?.citations_dups ?? 0,
        conflicts_total: dbStatsRes.data?.conflicts_total ?? 0,
        conflicts_resolved: dbStatsRes.data?.conflicts_resolved ?? 0,
      });
      checks = r3f.checks.map((c) => ({ name: c.name, ok: c.passed, detail: c.detail }));
    } else {
      const r3g = runStage3GVerificationChecks({
        integrity: dbStatsRes.data?.integrity || 'unknown',
        snapshots_total: dbStatsRes.data?.snapshots_total ?? 0,
        schedules_total: dbStatsRes.data?.schedules_total ?? 0,
      });
      checks = r3g.checks.map((c) => ({ name: c.name, ok: c.passed, detail: c.detail }));
    }
    const passed = checks.filter((c) => c.ok ?? c.passed).length;
    const status = passed === checks.length ? 'passed' : passed > 0 ? 'partial' : 'failed';
    await callBridge({
      op: 'research_log_run',
      stage: substage,
      target_label: `verify-${substage}`,
      status,
      summary: `${passed}/${checks.length} live checks passed`,
      duration_ms: Date.now() - t0,
    });
    res.json({
      ok: true,
      substage,
      status,
      passed,
      total: checks.length,
      checks,
      stats: {
        ...stats,
        claims_total: dbStatsRes.data?.claims_total,
        claims_verified: dbStatsRes.data?.claims_verified,
        claims_dups: dbStatsRes.data?.claims_dups,
        verifications_total: dbStatsRes.data?.verifications_total,
        trust_total: dbStatsRes.data?.trust_total,
        citations_total: dbStatsRes.data?.citations_total,
        conflicts_total: dbStatsRes.data?.conflicts_total,
        conflicts_resolved: dbStatsRes.data?.conflicts_resolved,
        snapshots_total: dbStatsRes.data?.snapshots_total,
        schedules_total: dbStatsRes.data?.schedules_total,
      },
    });
  });

  // ── Stage 4 Batch 4A: Relationship Engine (4A, 4B, 4C) ───────────────────

  app.get('/api/relationship-lab', async (req, res) => {
    const scope = typeof req.query.scope === 'string' ? req.query.scope : '';
    const status = typeof req.query.status === 'string' ? req.query.status : '';
    const relationshipType = typeof req.query.relationship_type === 'string' ? req.query.relationship_type : '';
    const q = typeof req.query.q === 'string' ? req.query.q : '';

    const [ovRes, statsRes] = await Promise.all([
      callBridge<{
        ok?: boolean;
        relationships?: PersistedRelationship[];
        all_relationships?: PersistedRelationship[];
        audit_logs?: Record<string, unknown>[];
        build_runs?: Record<string, unknown>[];
      }>({ op: 'rel_overview', scope, status, relationship_type: relationshipType, q }),
      callBridge<{ ok?: boolean } & RelVerificationStats>({ op: 'rel_stats' }),
    ]);

    if (!ovRes.ok) {
      res.status(httpStatusForBridge(ovRes)).json(ovRes.data);
      return;
    }

    const allRels = (ovRes.data.all_relationships || []) as PersistedRelationship[];
    const graphMetrics = computeGraphSummary(allRels);
    res.json({
      ok: true,
      relationships: ovRes.data.relationships || [],
      audit_logs: ovRes.data.audit_logs || [],
      build_runs: ovRes.data.build_runs || [],
      stats: statsRes.data || {},
      graph_metrics: graphMetrics,
      dependencies: [...ADOPTED_BATCH_4A_DEPENDENCIES, ...ADOPTED_BATCH_4B_DEPENDENCIES],
    });
  });

  app.post('/api/relationship-lab/build', async (req, res) => {
    const parsed = BuildRelationshipsSchema.safeParse(req.body || {});
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid build scope.', code: 'validation_error' });
      return;
    }
    const t0 = Date.now();
    const corpusRes = await callBridge<Record<string, unknown>>({ op: 'rel_corpus_raw' });
    if (!corpusRes.ok || !corpusRes.data?.ok) {
      res.status(httpStatusForBridge(corpusRes)).json(corpusRes.data);
      return;
    }

    const built = buildRelationshipDrafts(corpusRes.data as unknown as RawCorpus, parsed.data.scope);
    const durationMs = Date.now() - t0;
    const saveRes = await callBridge<{
      ok?: boolean;
      inserted?: number;
      updated?: number;
      deduped?: number;
      skipped_edited?: number;
    }>({
      op: 'rel_save_batch',
      scope: parsed.data.scope,
      relationships: built.relationships,
      scanned_records: built.scanned_records,
      duration_ms: durationMs,
    });

    if (!saveRes.ok) {
      res.status(httpStatusForBridge(saveRes)).json(saveRes.data);
      return;
    }

    res.json({
      ok: true,
      scope: parsed.data.scope,
      scanned_records: built.scanned_records,
      raw_candidates: built.raw_candidates,
      dedup_collapsed: built.dedup_collapsed + (saveRes.data.deduped || 0),
      inserted: saveRes.data.inserted || 0,
      updated: saveRes.data.updated || 0,
      skipped_edited: saveRes.data.skipped_edited || 0,
      duration_ms: durationMs,
    });
  });

  app.get('/api/relationship-lab/path', async (req, res) => {
    const fromKey = typeof req.query.from === 'string' ? req.query.from.trim() : '';
    const toKey = typeof req.query.to === 'string' ? req.query.to.trim() : '';
    if (!fromKey) {
      res.status(400).json({ error: 'Query parameter "from" (node_type:node_id) is required.', code: 'validation_error' });
      return;
    }
    const ovRes = await callBridge<{ ok?: boolean; all_relationships?: PersistedRelationship[] }>({
      op: 'rel_overview',
    });
    if (!ovRes.ok) {
      res.status(httpStatusForBridge(ovRes)).json(ovRes.data);
      return;
    }
    const allRels = (ovRes.data.all_relationships || []) as PersistedRelationship[];
    const result = findShortestPathAndNeighborhood(allRels, fromKey, toKey || undefined);
    res.json(result);
  });

  app.get('/api/relationship-lab/trace/:id', async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid relationship ID.', code: 'invalid_id' });
      return;
    }
    const traceRes = await callBridge({ op: 'rel_trace_context', id });
    res.status(httpStatusForBridge(traceRes)).json(traceRes.data);
  });

  app.post('/api/relationship-lab/relationships', async (req, res) => {
    const parsed = CreateManualRelationshipSchema.safeParse(req.body || {});
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid relationship input.', code: 'validation_error' });
      return;
    }
    const d = parsed.data;
    if (d.source_node_type === d.target_node_type && d.source_node_id === d.target_node_id) {
      res.status(400).json({ error: 'Source and target nodes cannot be identical.', code: 'validation_error' });
      return;
    }
    const createRes = await callBridge({ op: 'rel_create_manual', relationship: d });
    res.status(httpStatusForBridge(createRes)).json(createRes.data);
  });

  app.patch('/api/relationship-lab/relationships/:id', async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid relationship ID.', code: 'invalid_id' });
      return;
    }
    const parsed = PatchRelationshipSchema.safeParse(req.body || {});
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid update payload.', code: 'validation_error' });
      return;
    }
    const d = parsed.data;
    const updRes = await callBridge({
      op: 'rel_update',
      id,
      action: d.action,
      ...(d.relationship_type !== undefined ? { relationship_type: d.relationship_type } : {}),
      ...(d.confidence !== undefined ? { confidence: d.confidence } : {}),
      ...(d.is_directional !== undefined ? { is_directional: d.is_directional } : {}),
      ...(d.inverse_label !== undefined ? { inverse_label: d.inverse_label } : {}),
      ...(d.status !== undefined ? { status: d.status } : {}),
      ...(d.curator_note !== undefined ? { curator_note: d.curator_note } : {}),
      ...(d.note !== undefined ? { note: d.note } : {}),
    });
    res.status(httpStatusForBridge(updRes)).json(updRes.data);
  });

  app.post('/api/relationship-lab/relationships/:id/revert', async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid relationship ID.', code: 'invalid_id' });
      return;
    }
    const revRes = await callBridge({ op: 'rel_revert', id });
    res.status(httpStatusForBridge(revRes)).json(revRes.data);
  });

  // ── Stage 4D: Semantic Embeddings ────────────────────────────────────────

  app.get('/api/relationship-lab/4d', async (req, res) => {
    const nodeType = typeof req.query.node_type === 'string' ? req.query.node_type : '';
    const q = typeof req.query.q === 'string' ? req.query.q : '';
    const [embRes, statsRes] = await Promise.all([
      callBridge<{ ok?: boolean; embeddings?: StoredEmbeddingRecord[] }>({
        op: 'sem_list_embeddings',
        include_vectors: false,
        node_type: nodeType,
        q,
      }),
      callBridge<{ ok?: boolean } & Stage4BStats>({ op: 'rel_stats' }),
    ]);
    if (!embRes.ok) {
      res.status(httpStatusForBridge(embRes)).json(embRes.data);
      return;
    }
    const items = embRes.data.embeddings || [];
    const byType: Record<string, number> = {};
    for (const item of items) byType[item.node_type] = (byType[item.node_type] || 0) + 1;
    res.json({
      ok: true,
      embeddings: items,
      by_node_type: byType,
      diagnostics: getStage4EmbeddingDiagnostics(),
      stats: statsRes.data || {},
    });
  });

  app.post('/api/relationship-lab/4d/index', async (req, res) => {
    const parsed = IndexEmbeddingsSchema.safeParse(req.body || {});
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid indexing payload.', code: 'validation_error' });
      return;
    }
    const t0 = Date.now();
    const [corpusRes, existingRes] = await Promise.all([
      callBridge<Record<string, unknown>>({ op: 'rel_corpus_raw' }),
      callBridge<{ ok?: boolean; embeddings?: StoredEmbeddingRecord[] }>({
        op: 'sem_list_embeddings',
        include_vectors: false,
      }),
    ]);
    if (!corpusRes.ok || !corpusRes.data?.ok) {
      res.status(httpStatusForBridge(corpusRes)).json(corpusRes.data);
      return;
    }

    let docs = buildCorpusEmbeddingDocuments(corpusRes.data as unknown as RawCorpus);
    if (parsed.data.node_types && parsed.data.node_types.length > 0) {
      const allowed = new Set(parsed.data.node_types);
      docs = docs.filter((d) => allowed.has(d.node_type));
    }

    const existingMap = new Map<string, StoredEmbeddingRecord>(
      (existingRes.data?.embeddings || []).map((e) => [e.entity_key, e])
    );
    const encoded = await generateEmbeddingItemsForDocs(docs, existingMap, parsed.data.force);
    let inserted = 0;
    let updated = 0;
    let skipped = encoded.skipped_unchanged;

    if (encoded.to_upsert.length > 0) {
      const saveRes = await callBridge<{ ok?: boolean; inserted?: number; updated?: number; skipped?: number }>({
        op: 'sem_upsert_embeddings',
        force: parsed.data.force,
        items: encoded.to_upsert,
      });
      if (!saveRes.ok) {
        res.status(httpStatusForBridge(saveRes)).json(saveRes.data);
        return;
      }
      inserted = saveRes.data?.inserted ?? 0;
      updated = saveRes.data?.updated ?? 0;
      skipped += saveRes.data?.skipped ?? 0;
    }

    res.json({
      ok: true,
      scanned_docs: docs.length,
      inserted,
      updated,
      skipped_unchanged: skipped,
      model_used: encoded.model_used,
      dimensions: 384,
      duration_ms: Date.now() - t0,
    });
  });

  app.post('/api/relationship-lab/4d/search', async (req, res) => {
    const parsed = SemanticSearchSchema.safeParse(req.body || {});
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Query is required.', code: 'validation_error' });
      return;
    }
    const embRes = await callBridge<{ ok?: boolean; embeddings?: StoredEmbeddingRecord[] }>({
      op: 'sem_list_embeddings',
      include_vectors: true,
    });
    if (!embRes.ok) {
      res.status(httpStatusForBridge(embRes)).json(embRes.data);
      return;
    }
    const embeddings = embRes.data.embeddings || [];
    if (embeddings.length === 0) {
      res.json({ ok: true, model_used: getStage4EmbeddingDiagnostics().model_name, results: [], empty_index: true });
      return;
    }
    const searchOut = await searchEmbeddingsByQuery(
      parsed.data.query,
      embeddings,
      parsed.data.node_type || undefined,
      parsed.data.top_k
    );
    res.json({ ok: true, ...searchOut });
  });

  // ── Stage 4E: Explainable Hybrid Similarity ──────────────────────────────

  app.get('/api/relationship-lab/4e', async (req, res) => {
    const minScore = Number(req.query.min_score || 0);
    const entityKey = typeof req.query.entity_key === 'string' ? req.query.entity_key : '';
    const q = typeof req.query.q === 'string' ? req.query.q : '';
    const limit = Number(req.query.limit || 120);
    const [pairsRes, statsRes] = await Promise.all([
      callBridge<{ ok?: boolean; pairs?: HybridPairRecord[] }>({
        op: 'sim_list_pairs',
        min_score: Number.isFinite(minScore) ? minScore : 0,
        entity_key: entityKey,
        q,
        limit: Number.isFinite(limit) ? limit : 120,
      }),
      callBridge<{ ok?: boolean } & Stage4BStats>({ op: 'rel_stats' }),
    ]);
    if (!pairsRes.ok) {
      res.status(httpStatusForBridge(pairsRes)).json(pairsRes.data);
      return;
    }
    res.json({
      ok: true,
      pairs: pairsRes.data.pairs || [],
      stats: statsRes.data || {},
    });
  });

  app.post('/api/relationship-lab/4e/compute', async (req, res) => {
    const parsed = ComputeSimilaritySchema.safeParse(req.body || {});
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid similarity weights.', code: 'validation_error' });
      return;
    }
    const t0 = Date.now();
    const [embRes, ovRes] = await Promise.all([
      callBridge<{ ok?: boolean; embeddings?: StoredEmbeddingRecord[] }>({
        op: 'sem_list_embeddings',
        include_vectors: true,
      }),
      callBridge<{ ok?: boolean; all_relationships?: PersistedRelationship[] }>({ op: 'rel_overview' }),
    ]);
    if (!embRes.ok) {
      res.status(httpStatusForBridge(embRes)).json(embRes.data);
      return;
    }
    let embeddings = embRes.data.embeddings || [];
    if (embeddings.length < 2) {
      res.status(400).json({
        error: 'Index at least 2 entities in Stage 4D Semantic Embeddings before computing hybrid similarity.',
        code: 'empty_embeddings',
      });
      return;
    }
    const allRels = (ovRes.data?.all_relationships || []) as PersistedRelationship[];
    const computed = computeHybridSimilarityPairs(embeddings, allRels, parsed.data);
    const saveRes = await callBridge<{ ok?: boolean; inserted?: number; updated?: number }>({
      op: 'sim_save_pairs',
      pairs: computed.pairs,
    });
    if (!saveRes.ok) {
      res.status(httpStatusForBridge(saveRes)).json(saveRes.data);
      return;
    }
    res.json({
      ok: true,
      evaluated_pairs: computed.evaluated_pairs,
      stored_pairs: computed.pairs.length,
      inserted: saveRes.data?.inserted ?? 0,
      updated: saveRes.data?.updated ?? 0,
      weights: computed.weights,
      duration_ms: Date.now() - t0,
    });
  });

  app.post('/api/relationship-lab/4e/compare', async (req, res) => {
    const parsed = CompareSimilaritySchema.safeParse(req.body || {});
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid comparison query.', code: 'validation_error' });
      return;
    }
    const [embRes, ovRes] = await Promise.all([
      callBridge<{ ok?: boolean; embeddings?: StoredEmbeddingRecord[] }>({
        op: 'sem_list_embeddings',
        include_vectors: true,
      }),
      callBridge<{ ok?: boolean; all_relationships?: PersistedRelationship[] }>({ op: 'rel_overview' }),
    ]);
    if (!embRes.ok) {
      res.status(httpStatusForBridge(embRes)).json(embRes.data);
      return;
    }
    const embeddings = embRes.data.embeddings || [];
    if (embeddings.length === 0) {
      res.status(400).json({ error: 'Run Stage 4D embedding indexing first.', code: 'empty_embeddings' });
      return;
    }
    const allRels = (ovRes.data?.all_relationships || []) as PersistedRelationship[];
    const result = await compareHybridSimilarity(parsed.data.query_or_entity_key, embeddings, allRels, {
      weights: parsed.data.weights,
      top_k: parsed.data.top_k,
    });
    res.json({ ok: true, ...result });
  });

  // ── Stage 4F: Unified Knowledge Graph Snapshot (Louvain + ForceAtlas2) ───

  app.get('/api/relationship-lab/4f', async (_req, res) => {
    const [kgRes, statsRes] = await Promise.all([
      callBridge<{ ok?: boolean; snapshot?: KnowledgeGraphSnapshotData | null }>({
        op: 'kg_get_latest',
        snapshot_key: 'latest',
      }),
      callBridge<{ ok?: boolean } & Stage4BStats>({ op: 'rel_stats' }),
    ]);
    if (!kgRes.ok) {
      res.status(httpStatusForBridge(kgRes)).json(kgRes.data);
      return;
    }
    res.json({
      ok: true,
      snapshot: kgRes.data.snapshot || null,
      stats: statsRes.data || {},
    });
  });

  app.post('/api/relationship-lab/4f/build', async (_req, res) => {
    const t0 = Date.now();
    const ovRes = await callBridge<{ ok?: boolean; all_relationships?: PersistedRelationship[] }>({
      op: 'rel_overview',
    });
    if (!ovRes.ok) {
      res.status(httpStatusForBridge(ovRes)).json(ovRes.data);
      return;
    }
    const allRels = (ovRes.data?.all_relationships || []) as PersistedRelationship[];
    const built = buildKnowledgeGraphSnapshot(allRels);
    const saveRes = await callBridge<{ ok?: boolean; snapshot_id?: number; computed_at?: number }>({
      op: 'kg_save_snapshot',
      snapshot_key: 'latest',
      nodes_count: built.nodes_count,
      edges_count: built.edges_count,
      communities_count: built.communities_count,
      modularity: built.modularity,
      density: built.density,
      components_count: built.components_count,
      graph: built.graph,
    });
    if (!saveRes.ok) {
      res.status(httpStatusForBridge(saveRes)).json(saveRes.data);
      return;
    }
    res.json({
      ok: true,
      snapshot: { ...built, computed_at: saveRes.data?.computed_at },
      duration_ms: Date.now() - t0,
    });
  });

  // ── Stage 4G: Automatic Relationship Discovery & Promotion Workflow ───────

  app.get('/api/relationship-lab/4g', async (req, res) => {
    const status = typeof req.query.status === 'string' ? req.query.status : '';
    const method = typeof req.query.method === 'string' ? req.query.method : '';
    const minConf = Number(req.query.min_confidence || 0);
    const q = typeof req.query.q === 'string' ? req.query.q : '';
    const [discRes, statsRes] = await Promise.all([
      callBridge<{ ok?: boolean; candidates?: DiscoveredCandidateRecord[] }>({
        op: 'disc_list_candidates',
        status,
        method,
        min_confidence: Number.isFinite(minConf) ? minConf : 0,
        q,
      }),
      callBridge<{ ok?: boolean } & Stage4BStats>({ op: 'rel_stats' }),
    ]);
    if (!discRes.ok) {
      res.status(httpStatusForBridge(discRes)).json(discRes.data);
      return;
    }
    res.json({
      ok: true,
      candidates: discRes.data.candidates || [],
      stats: statsRes.data || {},
    });
  });

  app.post('/api/relationship-lab/4g/discover', async (req, res) => {
    const parsed = DiscoverRelationshipsSchema.safeParse(req.body || {});
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid discovery parameters.', code: 'validation_error' });
      return;
    }
    const t0 = Date.now();
    const [embRes, simRes, ovRes, kgRes] = await Promise.all([
      callBridge<{ ok?: boolean; embeddings?: StoredEmbeddingRecord[] }>({
        op: 'sem_list_embeddings',
        include_vectors: true,
      }),
      callBridge<{ ok?: boolean; pairs?: HybridPairRecord[] }>({
        op: 'sim_list_pairs',
        min_score: 0.2,
        limit: 200,
      }),
      callBridge<{ ok?: boolean; all_relationships?: PersistedRelationship[] }>({ op: 'rel_overview' }),
      callBridge<{ ok?: boolean; snapshot?: KnowledgeGraphSnapshotData | null }>({
        op: 'kg_get_latest',
        snapshot_key: 'latest',
      }),
    ]);

    const embeddings = embRes.data?.embeddings || [];
    const pairs = simRes.data?.pairs || [];
    const allRels = (ovRes.data?.all_relationships || []) as PersistedRelationship[];
    const snapshot = kgRes.data?.snapshot || buildKnowledgeGraphSnapshot(allRels);

    const candidates = discoverCandidateRelationships(embeddings, pairs, allRels, snapshot, parsed.data);
    const saveRes = await callBridge<{
      ok?: boolean;
      inserted?: number;
      updated?: number;
      skipped_curated?: number;
    }>({
      op: 'disc_save_candidates',
      candidates,
    });
    if (!saveRes.ok) {
      res.status(httpStatusForBridge(saveRes)).json(saveRes.data);
      return;
    }
    res.json({
      ok: true,
      generated: candidates.length,
      inserted: saveRes.data?.inserted ?? 0,
      updated: saveRes.data?.updated ?? 0,
      skipped_curated: saveRes.data?.skipped_curated ?? 0,
      duration_ms: Date.now() - t0,
    });
  });

  app.post('/api/relationship-lab/4g/candidates/:id/:action', async (req, res) => {
    const id = Number(req.params.id);
    const action = String(req.params.action || '').trim().toLowerCase();
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid candidate ID.', code: 'invalid_id' });
      return;
    }
    if (!['promote', 'dismiss', 'restore', 'revert'].includes(action)) {
      res.status(400).json({ error: 'Action must be promote, dismiss, restore, or revert.', code: 'invalid_action' });
      return;
    }
    const parsed = MutateCandidateSchema.safeParse(req.body || {});
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid note.', code: 'validation_error' });
      return;
    }
    const mutRes = await callBridge({
      op: 'disc_mutate_candidate',
      id,
      action,
      note: parsed.data.note ?? undefined,
    });
    res.status(httpStatusForBridge(mutRes)).json(mutRes.data);
  });

  // ── Stage 4H: Interactive Knowledge Graph Explorer & Multi-Mode Pathfinder ─

  app.get('/api/relationship-lab/4h/explore', async (req, res) => {
    const scope = typeof req.query.scope === 'string' ? req.query.scope : '';
    const nodeType = typeof req.query.node_type === 'string' ? req.query.node_type : '';
    const relType = typeof req.query.relationship_type === 'string' ? req.query.relationship_type : '';
    const commParam = typeof req.query.community === 'string' && req.query.community.trim() !== ''
      ? Number(req.query.community)
      : null;
    const minConf = Number(req.query.min_confidence || 0);
    const q = typeof req.query.q === 'string' ? req.query.q : '';
    const includeRejected = req.query.include_rejected === '1' || req.query.include_rejected === 'true';
    const focusKey = typeof req.query.focus === 'string' ? req.query.focus.trim() : '';
    const fromKey = typeof req.query.from === 'string' ? req.query.from.trim() : '';
    const toKey = typeof req.query.to === 'string' ? req.query.to.trim() : '';
    const rawPathMode = typeof req.query.path_mode === 'string' ? req.query.path_mode : 'undirected';
    const pathMode: 'undirected' | 'directed' | 'all_paths' =
      rawPathMode === 'directed' || rawPathMode === 'all_paths' ? rawPathMode : 'undirected';

    const [kgRes, ovRes, embRes] = await Promise.all([
      callBridge<{ ok?: boolean; snapshot?: KnowledgeGraphSnapshotData | null }>({
        op: 'kg_get_latest',
        snapshot_key: 'latest',
      }),
      callBridge<{ ok?: boolean; all_relationships?: PersistedRelationship[] }>({ op: 'rel_overview' }),
      callBridge<{ ok?: boolean; embeddings?: StoredEmbeddingRecord[] }>({
        op: 'sem_list_embeddings',
        include_vectors: true,
      }),
    ]);

    const allRels = (ovRes.data?.all_relationships || []) as PersistedRelationship[];
    const snapshot = kgRes.data?.snapshot || buildKnowledgeGraphSnapshot(allRels);
    const embeddings = embRes.data?.embeddings || [];

    const explored = exploreKnowledgeGraph(snapshot, allRels, embeddings, {
      scope,
      node_type: nodeType,
      relationship_type: relType,
      community: commParam,
      min_confidence: Number.isFinite(minConf) ? minConf : 0,
      q,
      include_rejected: includeRejected,
      focus_key: focusKey || undefined,
      from_key: fromKey || undefined,
      to_key: toKey || undefined,
      path_mode: pathMode,
    });

    res.json({
      ok: true,
      snapshot_meta: {
        nodes_count: snapshot.nodes_count,
        edges_count: snapshot.edges_count,
        communities_count: snapshot.communities_count,
        modularity: snapshot.modularity,
        density: snapshot.density,
        components_count: snapshot.components_count,
        computed_at: snapshot.computed_at || null,
      },
      ...explored,
    });
  });

  app.post('/api/relationship-lab/verify/:substage', async (req, res) => {
    const substage = String(req.params.substage || '').trim().toUpperCase();
    const allowedSubs = ['4A', '4B', '4C', '4D', '4E', '4F', '4G', '4H'];
    if (!allowedSubs.includes(substage)) {
      res.status(400).json({
        error: 'Substage verification supports 4A–4H in Relationship Lab.',
        code: 'invalid_substage',
      });
      return;
    }
    const t0 = Date.now();
    const [statsRes, ovRes] = await Promise.all([
      callBridge<{ ok?: boolean } & Stage4BStats>({ op: 'rel_stats' }),
      callBridge<{ ok?: boolean; all_relationships?: PersistedRelationship[] }>({ op: 'rel_overview' }),
    ]);

    const stats: Stage4BStats = {
      integrity: statsRes.data?.integrity || 'unknown',
      total: statsRes.data?.total ?? 0,
      count_4a: statsRes.data?.count_4a ?? 0,
      count_4b: statsRes.data?.count_4b ?? 0,
      count_4c: statsRes.data?.count_4c ?? 0,
      count_4g: statsRes.data?.count_4g ?? 0,
      verified: statsRes.data?.verified ?? 0,
      rejected: statsRes.data?.rejected ?? 0,
      manual: statsRes.data?.manual ?? 0,
      edited: statsRes.data?.edited ?? 0,
      dups: statsRes.data?.dups ?? 0,
      audit_count: statsRes.data?.audit_count ?? 0,
      runs_count: statsRes.data?.runs_count ?? 0,
      emb_total: statsRes.data?.emb_total ?? 0,
      emb_dups: statsRes.data?.emb_dups ?? 0,
      sim_pairs_total: statsRes.data?.sim_pairs_total ?? 0,
      kg_snapshots_total: statsRes.data?.kg_snapshots_total ?? 0,
      disc_total: statsRes.data?.disc_total ?? 0,
      disc_candidate: statsRes.data?.disc_candidate ?? 0,
      disc_promoted: statsRes.data?.disc_promoted ?? 0,
      disc_dismissed: statsRes.data?.disc_dismissed ?? 0,
      disc_dups: statsRes.data?.disc_dups ?? 0,
    };
    const allRels = (ovRes.data?.all_relationships || []) as PersistedRelationship[];
    const scopeKey = substage.toLowerCase();
    const scoped = allRels.filter((r) => r.scope === scopeKey);

    let checks: Array<{ name: string; ok: boolean; detail: string }>;
    if (substage === '4A') {
      checks = runStage4AVerificationChecks(stats, scoped.slice(0, 20));
    } else if (substage === '4B') {
      const gm = computeGraphSummary(allRels);
      checks = runStage4BVerificationChecks(stats, scoped.slice(0, 30), gm);
    } else if (substage === '4C') {
      checks = runStage4CVerificationChecks(stats, scoped.slice(0, 30));
    } else if (substage === '4D') {
      const embRes = await callBridge<{ ok?: boolean; embeddings?: StoredEmbeddingRecord[] }>({
        op: 'sem_list_embeddings',
        include_vectors: true,
      });
      checks = await runStage4DVerificationChecks(stats, embRes.data?.embeddings || []);
    } else if (substage === '4E') {
      const [simRes, embRes] = await Promise.all([
        callBridge<{ ok?: boolean; pairs?: HybridPairRecord[] }>({ op: 'sim_list_pairs', limit: 60 }),
        callBridge<{ ok?: boolean; embeddings?: StoredEmbeddingRecord[] }>({ op: 'sem_list_embeddings', include_vectors: false }),
      ]);
      checks = runStage4EVerificationChecks(stats, simRes.data?.pairs || [], embRes.data?.embeddings || []);
    } else if (substage === '4F') {
      const kgRes = await callBridge<{ ok?: boolean; snapshot?: KnowledgeGraphSnapshotData | null }>({
        op: 'kg_get_latest',
        snapshot_key: 'latest',
      });
      checks = runStage4FVerificationChecks(stats, kgRes.data?.snapshot || null);
    } else if (substage === '4G') {
      const discRes = await callBridge<{ ok?: boolean; candidates?: DiscoveredCandidateRecord[] }>({
        op: 'disc_list_candidates',
      });
      checks = runStage4GVerificationChecks(stats, discRes.data?.candidates || [], allRels);
    } else {
      const [kgRes, embRes] = await Promise.all([
        callBridge<{ ok?: boolean; snapshot?: KnowledgeGraphSnapshotData | null }>({ op: 'kg_get_latest', snapshot_key: 'latest' }),
        callBridge<{ ok?: boolean; embeddings?: StoredEmbeddingRecord[] }>({ op: 'sem_list_embeddings', include_vectors: true }),
      ]);
      checks = runStage4HVerificationChecks(stats, kgRes.data?.snapshot || null, allRels, embRes.data?.embeddings || []);
    }

    const passed = checks.filter((c) => c.ok).length;
    const status = passed === checks.length ? 'passed' : passed > 0 ? 'partial' : 'failed';
    await callBridge({
      op: 'research_log_run',
      stage: substage,
      target_label: `verify-${substage}`,
      status,
      summary: `${passed}/${checks.length} live checks passed`,
      duration_ms: Date.now() - t0,
    });

    res.json({
      ok: true,
      substage,
      status,
      passed,
      total: checks.length,
      checks,
      stats,
    });
  });

  // ── Stage 1 Error Observatory API ─────────────────────────────────────────
  const STAGE1_CODE_TO_PIPELINE: Record<string, PipelineStage> = {
    '1A': 'capture',
    '1B': 'classify',
    '1C': 'metadata',
    '1D': 'media',
    '1E': 'visual',
    '1F': 'web',
    '1G': 'repo_doc',
    '1H': 'understanding',
  };

  app.get('/api/error-observatory', async (req, res) => {
    const includeSynthetic = req.query.include_synthetic !== '0' && req.query.include_synthetic !== 'false';
    const [summaryRes, listRes] = await Promise.all([
      callBridge<Record<string, unknown>>({
        op: 'err_summary',
        include_synthetic: includeSynthetic,
      }),
      callBridge<{ ok?: boolean; total?: number; events?: Stage1ErrorRecord[] }>({
        op: 'err_list_events',
        q: typeof req.query.q === 'string' ? req.query.q : '',
        stage: typeof req.query.stage === 'string' ? req.query.stage : '',
        category: typeof req.query.category === 'string' ? req.query.category : '',
        severity: typeof req.query.severity === 'string' ? req.query.severity : '',
        outcome_kind: typeof req.query.outcome_kind === 'string' ? req.query.outcome_kind : '',
        resolution_status: typeof req.query.resolution_status === 'string' ? req.query.resolution_status : '',
        source_id: typeof req.query.source_id === 'string' ? req.query.source_id : undefined,
        capture_id: typeof req.query.capture_id === 'string' ? req.query.capture_id : undefined,
        include_synthetic: includeSynthetic,
        limit: Number(req.query.limit || 120),
        offset: Number(req.query.offset || 0),
      }),
    ]);
    if (!summaryRes.ok || !listRes.ok) {
      res.status(500).json({ ok: false, error: 'Failed to load Stage 1 Error Observatory data.' });
      return;
    }
    res.json({
      ok: true,
      summary: summaryRes.data,
      total: listRes.data.total ?? 0,
      events: listRes.data.events ?? [],
      runtime: getActiveRuntimeState(),
      resource_budget: checkResourceBudget(),
      fallback_buffer: getFallbackBufferSnapshot(),
      fallback_strategies: STAGE1_FALLBACK_STRATEGIES,
    });
  });

  app.get('/api/error-observatory/export', async (req, res) => {
    const format = String(req.query.format || 'json').trim().toLowerCase() === 'csv' ? 'csv' : 'json';
    const includeSynthetic = req.query.include_synthetic !== '0' && req.query.include_synthetic !== 'false';
    const filters = {
      q: typeof req.query.q === 'string' ? req.query.q : '',
      stage: typeof req.query.stage === 'string' ? req.query.stage : '',
      category: typeof req.query.category === 'string' ? req.query.category : '',
      severity: typeof req.query.severity === 'string' ? req.query.severity : '',
      outcome_kind: typeof req.query.outcome_kind === 'string' ? req.query.outcome_kind : '',
      resolution_status: typeof req.query.resolution_status === 'string' ? req.query.resolution_status : '',
      source_id: typeof req.query.source_id === 'string' ? req.query.source_id : undefined,
      capture_id: typeof req.query.capture_id === 'string' ? req.query.capture_id : undefined,
      include_synthetic: includeSynthetic,
    };

    const [summaryRes, listRes] = await Promise.all([
      callBridge<Record<string, unknown>>({
        op: 'err_summary',
        include_synthetic: includeSynthetic,
      }),
      callBridge<{ ok?: boolean; total?: number; events?: Stage1ErrorRecord[] }>({
        op: 'err_list_events',
        ...filters,
        limit: 300,
        offset: 0,
      }),
    ]);

    if (!summaryRes.ok || !listRes.ok) {
      res.status(500).json({ ok: false, error: 'Failed to export Stage 1 Error Observatory data.' });
      return;
    }

    const events = listRes.data.events ?? [];
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);

    if (format === 'csv') {
      const csvCell = (val: unknown): string => {
        let s = val === null || val === undefined ? '' : String(val);
        if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
        return `"${s.replace(/"/g, '""')}"`;
      };
      const headers = [
        'id',
        'occurred_at_iso',
        'is_synthetic',
        'stage',
        'module_name',
        'operation',
        'error_code',
        'category',
        'outcome_kind',
        'severity',
        'resolution_status',
        'retryable',
        'attempt_number',
        'capture_id',
        'source_id',
        'run_id',
        'root_cause',
        'original_message',
        'actionable_hint',
        'affected_output',
        'recovery_actions_count',
      ];
      const lines = [
        headers.join(','),
        ...events.map((ev) =>
          [
            ev.id,
            ev.occurred_at ? new Date(ev.occurred_at * 1000).toISOString() : '',
            ev.is_synthetic ? 'true' : 'false',
            ev.stage,
            ev.module_name,
            ev.operation,
            ev.error_code,
            ev.category,
            ev.outcome_kind,
            ev.severity,
            ev.resolution_status,
            ev.retryable ? 'true' : 'false',
            ev.attempt_number,
            ev.capture_id ?? '',
            ev.source_id ?? '',
            ev.run_id ?? '',
            ev.root_cause,
            ev.original_message,
            ev.actionable_hint,
            ev.affected_output ?? '',
            Array.isArray(ev.recovery_actions) ? ev.recovery_actions.length : 0,
          ]
            .map(csvCell)
            .join(',')
        ),
      ];
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="stage1-error-observatory-${stamp}.csv"`);
      res.send(lines.join('\r\n'));
      return;
    }

    const payload = {
      exported_at: new Date().toISOString(),
      filters,
      total_matching: listRes.data.total ?? events.length,
      exported_count: events.length,
      production_health: summaryRes.data.production_health ?? null,
      synthetic_summary: summaryRes.data.synthetic_summary ?? null,
      integrity: summaryRes.data.integrity ?? null,
      root_cause_groups: summaryRes.data.root_cause_groups ?? [],
      events,
    };
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="stage1-error-observatory-${stamp}.json"`);
    res.send(JSON.stringify(payload, null, 2));
  });

  app.get('/api/error-observatory/:id', async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid error event id.', code: 'invalid_input' });
      return;
    }
    const evRes = await callBridge<{ ok?: boolean; event?: Stage1ErrorRecord; error?: string }>({
      op: 'err_get_event',
      id,
    });
    if (!evRes.ok || !evRes.data.event) {
      res.status(httpStatusForBridge(evRes)).json(evRes.data);
      return;
    }
    res.json({ ok: true, event: evRes.data.event });
  });

  app.post('/api/error-observatory/:id/status', async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid error event id.', code: 'invalid_input' });
      return;
    }
    const parsed = ObservatoryStatusActionSchema.safeParse(req.body || {});
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid status action.', code: 'validation_error' });
      return;
    }
    const targetResolution =
      parsed.data.action === 'mark_resolved'
        ? 'recovered'
        : parsed.data.action === 'mark_ignored'
          ? 'ignored'
          : 'open';
    const updated = await recordStage1Recovery(callBridge, {
      error_event_id: id,
      action_type: parsed.data.action,
      status: 'succeeded',
      detail: parsed.data.detail || `Updated status via Error Observatory (${parsed.data.action}).`,
      new_resolution: targetResolution,
    });
    if (!updated) {
      res.status(404).json({ ok: false, error: 'Error event not found.', code: 'not_found' });
      return;
    }
    res.json({ ok: true, event: updated });
  });

  app.post('/api/error-observatory/:id/retry', async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid error event id.', code: 'invalid_input' });
      return;
    }
    const evRes = await callBridge<{ ok?: boolean; event?: Stage1ErrorRecord }>({
      op: 'err_get_event',
      id,
    });
    if (!evRes.ok || !evRes.data.event) {
      res.status(404).json({ ok: false, error: 'Error event not found.', code: 'not_found' });
      return;
    }
    const ev = evRes.data.event;
    if (ev.is_synthetic) {
      const updated = await recordStage1Recovery(callBridge, {
        error_event_id: id,
        action_type: 'manual_retry',
        status: ev.retryable ? 'succeeded' : 'skipped',
        attempt_number: ev.attempt_number + 1,
        detail: ev.retryable
          ? 'Simulated manual retry succeeded for synthetic test event.'
          : 'Event is classified non-retryable; skipped automated replay safely.',
        new_resolution: ev.retryable ? 'recovered' : ev.resolution_status,
      });
      res.json({ ok: true, simulated: true, event: updated });
      return;
    }
    if (!ev.run_id && !ev.capture_id) {
      res.status(400).json({ ok: false, error: 'This error event is not linked to a retryable capture or pipeline run.', code: 'not_retryable' });
      return;
    }
    const stageTarget = STAGE1_CODE_TO_PIPELINE[ev.stage] || null;
    await recordStage1Recovery(callBridge, {
      error_event_id: id,
      action_type: 'manual_retry',
      status: 'attempted',
      attempt_number: ev.attempt_number + 1,
      detail: `Manual retry triggered for ${ev.stage}${ev.run_id ? ` (run #${ev.run_id})` : ` (capture #${ev.capture_id})`}.`,
      new_resolution: 'retrying',
    });

    if (ev.run_id) {
      const out = await retryPipelineRun(pipelineDeps, ev.run_id, {
        stage: stageTarget,
        force: Boolean(req.body?.force),
      });
      const succeeded = out.ok && (out.run?.status === 'completed' || out.run?.status === 'partial');
      const finalEvent = await recordStage1Recovery(callBridge, {
        error_event_id: id,
        action_type: 'manual_retry',
        status: succeeded ? 'succeeded' : 'failed',
        attempt_number: ev.attempt_number + 1,
        detail: out.ok
          ? `Retry run #${ev.run_id} finished with status "${String(out.run?.status || 'unknown')}".`
          : `Retry failed: ${out.error || 'unknown error'}`,
        new_resolution: succeeded ? 'recovered' : 'unresolved',
      });
      res.json({ ok: out.ok, run: out.run, event: finalEvent });
      return;
    }

    const out = await runUnifiedPipeline(pipelineDeps, ev.capture_id!, {
      force: Boolean(req.body?.force),
      trigger: 'error_observatory_retry',
    });
    const succeeded = out.ok && (out.run?.status === 'completed' || out.run?.status === 'partial');
    const finalEvent = await recordStage1Recovery(callBridge, {
      error_event_id: id,
      action_type: 'manual_retry',
      status: succeeded ? 'succeeded' : 'failed',
      attempt_number: ev.attempt_number + 1,
      detail: out.ok
        ? `Pipeline retry for capture #${ev.capture_id} finished with status "${String(out.run?.status || 'unknown')}".`
        : `Retry failed: ${out.error || 'unknown error'}`,
      new_resolution: succeeded ? 'recovered' : 'unresolved',
    });
    res.json({ ok: out.ok, run: out.run, event: finalEvent });
  });

  app.post('/api/error-observatory/audit', async (req, res) => {
    const parsed = ObservatoryAuditSchema.safeParse(req.body || {});
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid audit options.', code: 'validation_error' });
      return;
    }
    const auditRes = await callBridge<Record<string, unknown>>({
      op: 'err_detect_silent_and_stuck',
      stale_after_seconds: parsed.data.stale_after_seconds,
      captures_dir: CAPTURES_DIR,
    });
    let recovered: { recovered_count: number; recovered_run_ids: number[] } | null = null;
    if (parsed.data.auto_recover_stale) {
      recovered = await recoverStaleRuns(pipelineDeps);
    }
    res.status(httpStatusForBridge(auditRes)).json({
      ...auditRes.data,
      stale_recovery: recovered,
    });
  });

  app.post('/api/error-observatory/inject-tests', async (req, res) => {
    const parsed = ObservatoryInjectSchema.safeParse(req.body || {});
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid test injection payload.', code: 'validation_error' });
      return;
    }
    const report = await runStage1ErrorInjectionSuite(callBridge, {
      stages: parsed.data.stages as Stage1Code[] | undefined,
      persist: parsed.data.persist,
    });
    res.json(report);
  });

  app.post('/api/error-observatory/reclassify', async (req, res) => {
    const includeSynthetic = Boolean(req.body?.include_synthetic);
    const report = await reclassifyExistingStage1Events(callBridge, {
      include_synthetic: includeSynthetic,
    });
    res.status(report.ok ? 200 : 500).json(report);
  });

  app.delete('/api/error-observatory/synthetic', async (_req, res) => {
    const delRes = await callBridge<{ ok?: boolean; deleted?: number }>({ op: 'err_clear_synthetic' });
    res.status(httpStatusForBridge(delRes)).json(delRes.data);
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
  let viteServer: Awaited<ReturnType<typeof createViteServer>> | null = null;
  if (isProd) {
    const distDir = path.join(ROOT, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    viteServer = await createViteServer({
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
    app.use(viteServer.middlewares);
  }

  const httpServer = app.listen(PORT, '0.0.0.0', () => {
    console.log(`Hikidashi listening on http://localhost:${PORT} (DB: ${DB_PATH}, Python: ${PYTHON_BIN})`);
    // Automatically recover any runs interrupted during a previous shutdown/crash
    void recoverStaleRuns(pipelineDeps)
      .then((res) => {
        if (res.recovered_count > 0) {
          console.log(`[hikidashi] recovered ${res.recovered_count} stale pipeline run(s): ${res.recovered_run_ids.join(', ')}`);
        }
      })
      .catch((err) => {
        console.error('[hikidashi] recoverStaleRuns failed:', err instanceof Error ? err.message : String(err));
      });
  });

  httpServer.on('error', (err: NodeJS.ErrnoException) => {
    console.error(`[hikidashi] HTTP server error on port ${PORT}:`, err.code || err.message);
    process.exit(1);
  });

  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[hikidashi] received ${signal}, shutting down cleanly...`);
    const forceTimer = setTimeout(() => process.exit(0), 4000);
    forceTimer.unref();
    httpServer.close(() => {
      const done = () => {
        clearTimeout(forceTimer);
        process.exit(0);
      };
      if (viteServer) {
        void viteServer.close().finally(done);
      } else {
        done();
      }
    });
  };
  process.once('SIGTERM', () => shutdown('SIGTERM'));
  process.once('SIGINT', () => shutdown('SIGINT'));
}

start().catch((err) => {
  console.error('[hikidashi] fatal startup error:', err);
  process.exit(1);
});
