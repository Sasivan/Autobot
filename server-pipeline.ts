import fs from 'node:fs';
import { resolveConfinedCapturePath } from './server-capture.ts';
import {
  classifyCaptureRecord,
  collectExternalMediaLinks,
  computeDetectedModalities,
  type CaptureLike,
} from './server-source-classifier.ts';
import { extractSourceMetadata, type MetadataPayload, type SourceForMetadata } from './server-metadata-extractor.ts';
import { didCloudFallbackRunRecently } from './server-cloud-fallback.ts';
import {
  buildMediaManifestFromUrls,
  createEmptyMediaManifest,
  mergeMediaManifests,
  readMediaManifestFromRecord,
  type DiscoveredMediaManifest,
} from './server-media-manifest.ts';
import {
  processMediaIntelligence,
  type PreviousMediaAnalysis,
  type SourceForMediaLab,
} from './server-media-lab.ts';
import {
  processVisualIntelligence,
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
  type PreviousUnderstanding,
  type SourceSignalsBundle,
} from './server-content-understanding.ts';
import {
  acquireCaptureLock,
  cancelActiveRun,
  checkResourceBudget,
  clearRunAbortController,
  computeBackoffMs,
  recordStage1Error,
  recordStage1Recovery,
  registerRunAbortController,
  releaseCaptureLock,
  validateStage1Output,
  withTimeoutAndAbort,
  type Stage1Code,
  type Stage1ErrorCategory,
  type Stage1ErrorSeverity,
  type Stage1OutcomeKind,
  type Stage1ResolutionStatus,
} from './server-error-engine.ts';

export type PipelineStage =
  | 'capture'
  | 'classify'
  | 'metadata'
  | 'media'
  | 'visual'
  | 'web'
  | 'repo_doc'
  | 'understanding';

export type PipelineRunStatus = 'queued' | 'running' | 'completed' | 'partial' | 'blocked' | 'failed' | 'cancelled';
export type PipelineStageStatus =
  | 'pending'
  | 'running'
  | 'completed'
  | 'partial'
  | 'cached'
  | 'skipped'
  | 'blocked'
  | 'unavailable'
  | 'failed'
  | 'cancelled';

const STAGE_TIMEOUT_MS: Record<PipelineStage, number> = {
  capture: 15_000,
  classify: 15_000,
  metadata: 135_000,
  media: 120_000,
  visual: 120_000,
  web: 135_000,
  repo_doc: 60_000,
  understanding: 90_000,
};

const HEAVY_STAGES = new Set<PipelineStage>(['media', 'visual', 'understanding']);

export interface PipelineStageDefinition {
  stage: PipelineStage;
  code: string;
  label: string;
  depends_on: PipelineStage[];
  max_retries: number;
}

export const PIPELINE_STAGES: PipelineStageDefinition[] = [
  { stage: 'capture', code: '1A', label: 'Capture Check', depends_on: [], max_retries: 1 },
  { stage: 'classify', code: '1B', label: 'Source Classify', depends_on: ['capture'], max_retries: 1 },
  { stage: 'metadata', code: '1C', label: 'Metadata', depends_on: ['classify'], max_retries: 1 },
  { stage: 'web', code: '1F', label: 'Web & Social', depends_on: ['metadata'], max_retries: 1 },
  { stage: 'media', code: '1D', label: 'Media / ASR', depends_on: ['classify'], max_retries: 1 },
  { stage: 'visual', code: '1E', label: 'Visual / OCR', depends_on: ['classify'], max_retries: 1 },
  { stage: 'repo_doc', code: '1G', label: 'Repo & Document', depends_on: ['classify'], max_retries: 2 },
  {
    stage: 'understanding',
    code: '1H',
    label: 'Understanding',
    depends_on: ['metadata', 'web', 'media', 'visual', 'repo_doc'],
    max_retries: 2,
  },
];

export const STAGE_DEF_MAP: Record<PipelineStage, PipelineStageDefinition> = Object.fromEntries(
  PIPELINE_STAGES.map((d) => [d.stage, d])
) as Record<PipelineStage, PipelineStageDefinition>;

export interface BridgeLikeResult<T = Record<string, unknown>> {
  ok: boolean;
  code: number;
  data: T;
}

export interface PipelineDeps {
  capturesDir: string;
  mediaDir: string;
  mediaLabDir: string;
  visualLabDir: string;
  callBridge: <T = Record<string, unknown>>(payload: Record<string, unknown>) => Promise<BridgeLikeResult<T>>;
}

interface SourceInfo {
  id: number;
  capture_id: number;
  platform: string;
  source_type: string;
  original_input: string;
  normalized_url: string | null;
  linked_shortcode: string | null;
}

interface StageExecResult {
  status: PipelineStageStatus;
  is_applicable: boolean;
  input_hash?: string | null;
  output_summary: string;
  error_message?: string | null;
  retryable?: boolean;
  source_id?: number | null;
  http_status?: number | null;
  error_code?: string;
  category?: Stage1ErrorCategory;
  outcome_kind?: Stage1OutcomeKind;
  severity?: Stage1ErrorSeverity;
  resolution_status?: Stage1ResolutionStatus;
  provider?: string | null;
  manifest?: DiscoveredMediaManifest | null;
  mediaAcquiredVisual?: boolean;
  hybridSignals?: {
    hasProduct?: boolean;
    wordCount?: number;
    linksCount?: number;
    hasVideo?: boolean;
    hasAudio?: boolean;
    hasImages?: boolean;
    hasDocument?: boolean;
    hasRepo?: boolean;
  };
}

const IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif', '.bmp', '.avif']);
const AV_EXTS = new Set(['.mp4', '.mov', '.webm', '.mkv', '.mp3', '.wav', '.m4a', '.ogg', '.flac', '.aac']);
const DOC_EXTS = new Set(['.pdf', '.txt', '.md', '.markdown', '.csv', '.tsv', '.json', '.docx', '.xlsx', '.pptx', '.epub', '.rtf']);

function fileExtLower(name: string | null | undefined): string {
  if (!name) return '';
  const idx = name.lastIndexOf('.');
  return idx >= 0 ? name.slice(idx).toLowerCase() : '';
}

export function isStageApplicable(
  stage: PipelineStage,
  cap: CaptureLike & { file_ext?: string | null },
  source: SourceInfo | null,
  manifest?: DiscoveredMediaManifest | null,
  opts?: { mediaAcquiredVisual?: boolean }
): { applicable: boolean; reason: string } {
  if (stage === 'capture' || stage === 'classify' || stage === 'metadata' || stage === 'understanding') {
    return { applicable: true, reason: 'Applies to every captured source.' };
  }
  if (!source) {
    return { applicable: false, reason: 'Waiting for classification (Stage 1B).' };
  }
  const st = (source.source_type || '').toLowerCase();
  const plat = (source.platform || '').toLowerCase();
  const ext = (cap.file_ext || fileExtLower(cap.original_filename)).toLowerCase();
  const isLocalFile = cap.input_kind === 'file';
  const targetUrl = (source.normalized_url || source.original_input || '').toLowerCase();

  const VIDEO_ONLY_PLATFORMS = new Set([
    'youtube', 'vimeo', 'dailymotion', 'twitch', 'soundcloud', 'bilibili', 'rumble', 'peertube',
  ]);
  const VIDEO_OR_MIXED_SOCIAL_PLATFORMS = new Set([
    'youtube', 'vimeo', 'tiktok', 'instagram', 'facebook', 'threads', 'x', 'bluesky',
    'reddit', 'linkedin', 'dailymotion', 'twitch', 'soundcloud', 'bilibili', 'rumble', 'peertube',
  ]);
  const isPostShareOrVideoUrl =
    st === 'social_post' ||
    st === 'video' ||
    st === 'audio' ||
    /\/(?:video|videos|watch|reel|reels|shorts|post|posts|status|comments|clip|clips|share|t|p)\b/i.test(targetUrl);

  if (stage === 'web') {
    const isBinaryExt = isLocalFile || AV_EXTS.has(ext) || IMAGE_EXTS.has(ext) || DOC_EXTS.has(ext);
    const yes =
      !isLocalFile &&
      !isBinaryExt &&
      st !== 'repository' &&
      st !== 'video' &&
      st !== 'audio' &&
      st !== 'image' &&
      plat !== 'github' &&
      !VIDEO_ONLY_PLATFORMS.has(plat);
    return {
      applicable: yes,
      reason: yes ? 'Non-local webpage or social post eligible for Stage 1F.' : `Not applicable for ${plat}/${st}.`,
    };
  }

  if (stage === 'media') {
    const yes =
      Boolean(manifest?.hasVideo || manifest?.hasAudio) ||
      st === 'video' ||
      st === 'audio' ||
      (isLocalFile && AV_EXTS.has(ext)) ||
      (VIDEO_OR_MIXED_SOCIAL_PLATFORMS.has(plat) && (VIDEO_ONLY_PLATFORMS.has(plat) || isPostShareOrVideoUrl));
    return {
      applicable: yes,
      reason: yes ? 'Audio/video or mixed-social media candidate eligible for Stage 1D.' : `No video/audio signal for ${plat}/${st}.`,
    };
  }

  if (stage === 'visual') {
    const yes =
      Boolean(opts?.mediaAcquiredVisual) ||
      Boolean(manifest?.hasVideo || manifest?.hasImages) ||
      st === 'video' ||
      st === 'image' ||
      (isLocalFile && (AV_EXTS.has(ext) || IMAGE_EXTS.has(ext))) ||
      VIDEO_ONLY_PLATFORMS.has(plat);
    return {
      applicable: yes,
      reason: yes ? 'Visual/video/image asset eligible for Stage 1E.' : `No visual asset signal for ${plat}/${st}.`,
    };
  }

  if (stage === 'repo_doc') {
    const yes =
      Boolean(manifest?.hasDocument) ||
      st === 'repository' ||
      st === 'document' ||
      plat === 'github' ||
      (isLocalFile && DOC_EXTS.has(ext));
    return {
      applicable: yes,
      reason: yes ? 'Repository or document eligible for Stage 1G.' : `No document/repository signal for ${plat}/${st}.`,
    };
  }

  return { applicable: true, reason: 'Default' };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function nowSec(): number {
  return Math.floor(Date.now() / 1000);
}

function getDownstreamStages(targets: Set<PipelineStage>): Set<PipelineStage> {
  const result = new Set<PipelineStage>(targets);
  let changed = true;
  while (changed) {
    changed = false;
    for (const def of PIPELINE_STAGES) {
      if (result.has(def.stage)) continue;
      if (def.depends_on.some((dep) => result.has(dep))) {
        result.add(def.stage);
        changed = true;
      }
    }
  }
  return result;
}

async function emitEvent(
  deps: PipelineDeps,
  runId: number,
  stage: PipelineStage | null,
  level: 'info' | 'warn' | 'error',
  eventType: string,
  message: string
): Promise<void> {
  await deps.callBridge({
    op: 'append_pipeline_event',
    run_id: runId,
    stage,
    level,
    event_type: eventType,
    message: message.slice(0, 580),
  }).catch(() => {});
}

async function executeStageOnce(
  deps: PipelineDeps,
  stage: PipelineStage,
  cap: CaptureLike & { stored_filename?: string | null; file_ext?: string | null; original_url?: string | null; title?: string | null },
  source: SourceInfo | null,
  force: boolean,
  signal?: AbortSignal,
  manifest?: DiscoveredMediaManifest | null
): Promise<StageExecResult> {
  // Stage 1A: Capture verification
  if (stage === 'capture') {
    if (cap.input_kind === 'file') {
      const stored = cap.stored_filename || '';
      if (!stored) {
        return {
          status: 'failed',
          is_applicable: true,
          output_summary: 'File capture is missing stored_filename.',
          error_message: 'Missing stored file reference on capture record.',
          retryable: false,
        };
      }
      const abs = resolveConfinedCapturePath(deps.capturesDir, stored);
      if (!abs || !fs.existsSync(abs)) {
        return {
          status: 'failed',
          is_applicable: true,
          output_summary: `Captured file missing on disk: ${stored}`,
          error_message: 'Stored capture file could not be found in data/captures.',
          retryable: false,
        };
      }
      const stat = fs.statSync(abs);
      if (stat.size <= 0) {
        return {
          status: 'failed',
          is_applicable: true,
          output_summary: `Captured file is empty (zero bytes): ${stored}`,
          error_message: 'Stored capture file is empty (zero bytes).',
          retryable: false,
        };
      }
      return {
        status: 'completed',
        is_applicable: true,
        output_summary: `Verified local capture file "${cap.original_filename || stored}" (${stat.size} bytes).`,
      };
    }
    if (!cap.original_url && !cap.title) {
      return {
        status: 'failed',
        is_applicable: true,
        output_summary: 'Capture record is missing both original_url and title.',
        error_message: 'Invalid capture record: missing URL/text content.',
        retryable: false,
      };
    }
    return {
      status: 'completed',
      is_applicable: true,
      output_summary: `Verified URL capture: ${cap.original_url || cap.title || `Capture #${cap.id}`}.`,
    };
  }

  // Stage 1B: Classification & normalization
  if (stage === 'classify') {
    if (!force && source) {
      return {
        status: 'cached',
        is_applicable: true,
        source_id: source.id,
        output_summary: `Already classified as ${source.platform} / ${source.source_type} (source #${source.id}).`,
      };
    }
    const outcome = classifyCaptureRecord(cap);
    if (!outcome.ok) {
      return {
        status: 'failed',
        is_applicable: true,
        output_summary: 'Classification rejected input.',
        error_message: outcome.error,
        retryable: false,
      };
    }
    const saveRes = await deps.callBridge<{ source?: SourceInfo; created?: boolean; error?: string }>({
      op: 'upsert_source',
      capture_id: cap.id,
      ...outcome.result,
      linked_shortcode: cap.linked_shortcode || null,
    });
    if (!saveRes.ok || !saveRes.data.source) {
      return {
        status: 'failed',
        is_applicable: true,
        output_summary: 'Could not save classified source record.',
        error_message: saveRes.data.error || 'Database error saving source.',
        retryable: true,
      };
    }
    const s = saveRes.data.source;
    return {
      status: 'completed',
      is_applicable: true,
      source_id: s.id,
      output_summary: `${saveRes.data.created ? 'Classified' : 'Re-classified'} as ${s.platform} / ${s.source_type} (source #${s.id}).`,
    };
  }

  if (!source) {
    return {
      status: 'blocked',
      is_applicable: true,
      output_summary: 'Blocked: Stage 1B source record is missing.',
      error_message: 'Upstream classification did not produce a source record.',
      retryable: false,
    };
  }

  // Stage 1C: Universal Metadata Extraction
  if (stage === 'metadata') {
    const srcRes = await deps.callBridge<{ source?: SourceForMetadata; previous?: Partial<MetadataPayload> | null }>({
      op: 'get_source_for_metadata',
      source_id: source.id,
    });
    if (!srcRes.ok || !srcRes.data.source) {
      return {
        status: 'failed',
        is_applicable: true,
        output_summary: 'Could not load source for metadata extraction.',
        error_message: 'Missing source for metadata.',
        retryable: true,
      };
    }
    const outcome = await extractSourceMetadata(srcRes.data.source, {
      capturesDir: deps.capturesDir,
      previous: srcRes.data.previous || null,
      force,
      signal,
    });
    if (outcome.cached) {
      const prevSt = srcRes.data.previous?.status || 'extracted';
      const prevThumb = srcRes.data.previous?.thumbnail_url;
      const baseCachedManifest = readMediaManifestFromRecord(
        (srcRes.data.previous as { extra?: Record<string, unknown> } | null)?.extra?.media_manifest
      );
      const cachedManifest =
        prevThumb && /^https?:\/\//i.test(prevThumb) && !baseCachedManifest.hasImages
          ? mergeMediaManifests(baseCachedManifest, buildMediaManifestFromUrls({ imageUrls: [prevThumb] }))
          : baseCachedManifest;
      return {
        status: prevSt === 'partial' ? 'partial' : 'cached',
        is_applicable: true,
        output_summary: `Reused cached metadata (${prevSt}${srcRes.data.previous?.provider ? ` via ${srcRes.data.previous.provider}` : ''}).`,
        manifest: cachedManifest,
      };
    }
    const rawMetaManifest =
      outcome.metadata.mediaManifest || readMediaManifestFromRecord(outcome.metadata.extra?.media_manifest);
    const metaThumb = outcome.metadata.thumbnail_url;
    const metaManifest =
      metaThumb && /^https?:\/\//i.test(metaThumb) && !rawMetaManifest.hasImages
        ? mergeMediaManifests(rawMetaManifest, buildMediaManifestFromUrls({ imageUrls: [metaThumb] }))
        : rawMetaManifest;
    const saveMeta = await deps.callBridge<{ error?: string }>({
      op: 'upsert_source_metadata',
      source_id: source.id,
      ...outcome.metadata,
    });
    if (!saveMeta.ok) {
      return {
        status: 'failed',
        is_applicable: true,
        output_summary: 'Database write failed while persisting Stage 1C metadata.',
        error_message: saveMeta.data?.error || 'SQLite error saving source_metadata.',
        retryable: true,
        manifest: metaManifest,
      };
    }
    const mStatus = outcome.metadata.status;
    if (mStatus === 'extracted') {
      const val = validateStage1Output('1C', mStatus, outcome.metadata as unknown as Record<string, unknown>);
      if (!val.ok) {
        return {
          status: 'partial',
          is_applicable: true,
          output_summary: 'Metadata returned empty core fields (downgraded from extracted).',
          error_message: val.anomaly.root_cause,
          retryable: true,
          manifest: metaManifest,
        };
      }
      return {
        status: 'completed',
        is_applicable: true,
        output_summary: `Extracted metadata via ${outcome.metadata.provider || 'local'}.`,
        manifest: metaManifest,
      };
    }
    if (mStatus === 'partial') {
      return {
        status: 'partial',
        is_applicable: true,
        output_summary: `Partial metadata via ${outcome.metadata.provider || 'local'}.`,
        error_message: outcome.metadata.last_error || null,
        http_status: outcome.metadata.http_status ?? null,
        provider: outcome.metadata.provider ?? null,
        manifest: metaManifest,
      };
    }
    return {
      status: outcome.metadata.http_status === 401 || outcome.metadata.http_status === 403 || outcome.metadata.http_status === 429 ? 'blocked' : 'unavailable',
      is_applicable: true,
      output_summary: `Metadata ${mStatus}${outcome.metadata.http_status ? ` (HTTP ${outcome.metadata.http_status})` : ''}.`,
      error_message: outcome.metadata.last_error || (outcome.metadata.http_status ? `HTTP ${outcome.metadata.http_status}` : `Metadata ${mStatus}`),
      http_status: outcome.metadata.http_status ?? null,
      provider: outcome.metadata.provider ?? null,
      outcome_kind: outcome.metadata.http_status === 401 || outcome.metadata.http_status === 403 || outcome.metadata.http_status === 429 ? 'blocked' : 'unavailable',
      resolution_status:
        outcome.metadata.http_status === 401 || outcome.metadata.http_status === 403 || outcome.metadata.http_status === 429
          ? 'blocked_external'
          : outcome.metadata.http_status === 404
            ? 'not_applicable'
            : undefined,
      retryable: outcome.metadata.http_status === 429 || (outcome.metadata.http_status !== null && outcome.metadata.http_status >= 500),
      manifest: metaManifest,
    };
  }

  // Stage 1D: Video & Audio Intelligence
  if (stage === 'media') {
    const srcRes = await deps.callBridge<{ source?: SourceForMediaLab; previous?: PreviousMediaAnalysis | null }>({
      op: 'get_source_for_media_lab',
      source_id: source.id,
    });
    if (!srcRes.ok || !srcRes.data.source) {
      return { status: 'skipped', is_applicable: false, output_summary: 'Source is not eligible for Media Lab.' };
    }
    const prev = srcRes.data.previous || null;
    if (!force && prev && (prev.status === 'completed' || prev.status === 'partial')) {
      return {
        status: 'cached',
        is_applicable: true,
        output_summary: `Reused Stage 1D media analysis (${prev.status}, ${prev.asr_status || 'n/a'}).`,
        mediaAcquiredVisual: Boolean(prev.has_video || (prev.media_rel_path && !prev.has_audio)),
      };
    }
    const out = await processMediaIntelligence(srcRes.data.source, {
      capturesDir: deps.capturesDir,
      mediaDir: deps.mediaDir,
      mediaLabDir: deps.mediaLabDir,
      manifest,
      previous: prev,
      force,
    });
    const saveMed = await deps.callBridge<{ error?: string }>({ op: 'upsert_media_analysis', source_id: source.id, ...out });
    if (!saveMed.ok) {
      return {
        status: 'failed',
        is_applicable: true,
        output_summary: 'Database write failed while persisting Stage 1D media analysis.',
        error_message: saveMed.data?.error || 'SQLite error saving media_analysis.',
        retryable: true,
      };
    }
    if (out.status === 'skipped') {
      return {
        status: 'skipped',
        is_applicable: false,
        output_summary: out.last_error || `Skipped Stage 1D for ${source.platform} (no audio/video track).`,
      };
    }
    const valMed = validateStage1Output('1D', out.status, out as unknown as Record<string, unknown>);
    if (!valMed.ok) {
      return {
        status: 'failed',
        is_applicable: true,
        output_summary: 'Media analysis failed output integrity check.',
        error_message: valMed.anomaly.root_cause,
        retryable: valMed.anomaly.retryable,
      };
    }
    if (out.status === 'unavailable' && source.source_type === 'social_post') {
      return {
        status: 'skipped',
        is_applicable: false,
        output_summary: `Skipped Stage 1D for ${source.platform} social_post (no audio/video track).`,
      };
    }
    return {
      status: out.status === 'completed' ? 'completed' : out.status === 'partial' ? 'partial' : out.status === 'unavailable' ? 'unavailable' : 'failed',
      is_applicable: true,
      output_summary: `Media analysis ${out.status} (${out.asr_status}, ${out.transcript ? out.transcript.length : 0} chars transcript).`,
      error_message: out.last_error || null,
      retryable: out.status === 'failed',
      mediaAcquiredVisual: Boolean(out.has_video),
      hybridSignals: {
        hasVideo: Boolean(out.has_video || manifest?.hasVideo),
        hasAudio: Boolean(out.has_audio || out.audio_rel_path || (out.transcript && out.transcript.trim())),
      },
    };
  }

  // Stage 1E: Visual & OCR Intelligence
  if (stage === 'visual') {
    const srcRes = await deps.callBridge<{ source?: SourceForVisualLab; previous?: PreviousVisualAnalysis | null }>({
      op: 'get_source_for_visual_lab',
      source_id: source.id,
    });
    if (!srcRes.ok || !srcRes.data.source) {
      return { status: 'skipped', is_applicable: false, output_summary: 'Source is not eligible for Visual Lab.' };
    }
    const prev = srcRes.data.previous || null;
    if (!force && prev && (prev.status === 'completed' || prev.status === 'partial')) {
      return {
        status: 'cached',
        is_applicable: true,
        output_summary: `Reused Stage 1E visual analysis (${prev.status}, ${prev.kept_frames_count} frames).`,
      };
    }
    let thumbnailUrl: string | null = null;
    try {
      const metaRes = await deps.callBridge<{ previous?: { thumbnail_url?: string | null } | null }>({
        op: 'get_source_for_metadata',
        source_id: source.id,
      });
      thumbnailUrl = metaRes.ok ? (metaRes.data?.previous?.thumbnail_url || null) : null;
    } catch {
      thumbnailUrl = null;
    }
    const out = await processVisualIntelligence(srcRes.data.source, {
      capturesDir: deps.capturesDir,
      mediaDir: deps.mediaDir,
      visualLabDir: deps.visualLabDir,
      mediaLabDir: deps.mediaLabDir,
      thumbnailUrl,
      manifest,
      previous: prev,
      force,
    });
    const saveVis = await deps.callBridge<{ error?: string }>({ op: 'upsert_visual_analysis', source_id: source.id, ...out });
    if (!saveVis.ok) {
      return {
        status: 'failed',
        is_applicable: true,
        output_summary: 'Database write failed while persisting Stage 1E visual analysis.',
        error_message: saveVis.data?.error || 'SQLite error saving visual_analysis.',
        retryable: true,
      };
    }
    if (out.status === 'skipped') {
      return {
        status: 'skipped',
        is_applicable: false,
        output_summary: out.last_error || 'No visual asset available on post (skipped).',
      };
    }
    const valVis = validateStage1Output('1E', out.status, out as unknown as Record<string, unknown>);
    if (!valVis.ok) {
      return {
        status: 'failed',
        is_applicable: true,
        output_summary: 'Visual analysis failed output integrity check.',
        error_message: valVis.anomaly.root_cause,
        retryable: valVis.anomaly.retryable,
      };
    }
    return {
      status: out.status === 'completed' ? 'completed' : out.status === 'partial' ? 'partial' : out.status === 'unavailable' ? 'unavailable' : 'failed',
      is_applicable: true,
      output_summary: `Visual analysis ${out.status} (${out.kept_frames_count} frames, ${out.combined_ocr_text.length} OCR chars).`,
      error_message: out.last_error || null,
      retryable: out.status === 'failed',
      hybridSignals: {
        hasImages: Boolean(out.kept_frames_count > 0 || manifest?.hasImages),
      },
    };
  }

  // Stage 1F: Webpage & Social Content Extraction
  if (stage === 'web') {
    const srcRes = await deps.callBridge<{ source?: SourceForWebLab; previous?: PreviousWebExtraction | null }>({
      op: 'get_source_for_web_lab',
      source_id: source.id,
    });
    if (!srcRes.ok || !srcRes.data.source) {
      return { status: 'skipped', is_applicable: false, output_summary: 'Source is not eligible for Web & Social Lab.' };
    }
    const outcome = await extractWebOrSocialContent(srcRes.data.source, {
      previous: srcRes.data.previous || null,
      force,
      signal,
      trafilatura: (inp) => runTrafilaturaViaBridge(deps.callBridge, inp),
    });
    if (outcome.cached) {
      const prevSt = srcRes.data.previous?.status || 'extracted';
      const cachedWebManifest = readMediaManifestFromRecord(
        (srcRes.data.previous as { structure_json?: Record<string, unknown> } | null)?.structure_json?.media_manifest
      );
      return {
        status: prevSt === 'partial' ? 'partial' : 'cached',
        is_applicable: true,
        output_summary: `Reused cached web extraction (${prevSt}, ${srcRes.data.previous?.word_count || 0} words).`,
        manifest: cachedWebManifest,
      };
    }
    const webManifest =
      outcome.payload.mediaManifest || readMediaManifestFromRecord(outcome.payload.structure_json?.media_manifest);
    const saveWeb = await deps.callBridge<{ error?: string }>({ op: 'upsert_web_extraction', source_id: source.id, ...outcome.payload });
    if (!saveWeb.ok) {
      return {
        status: 'failed',
        is_applicable: true,
        output_summary: 'Database write failed while persisting Stage 1F web extraction.',
        error_message: saveWeb.data?.error || 'SQLite error saving web_extractions.',
        retryable: true,
        manifest: webManifest,
      };
    }
    const st = outcome.payload.status;
    const valWeb = validateStage1Output('1F', st, outcome.payload as unknown as Record<string, unknown>);
    if (!valWeb.ok) {
      return {
        status: 'partial',
        is_applicable: true,
        output_summary: 'Web extraction returned empty text (downgraded from extracted).',
        error_message: valWeb.anomaly.root_cause,
        retryable: true,
        manifest: webManifest,
      };
    }
    return {
      status:
        st === 'extracted'
          ? 'completed'
          : st === 'partial'
            ? 'partial'
            : outcome.payload.http_status === 401 || outcome.payload.http_status === 403 || outcome.payload.http_status === 429
              ? 'blocked'
              : st === 'unavailable'
                ? 'unavailable'
                : 'failed',
      is_applicable: true,
      output_summary: `Web extraction ${st} via ${outcome.payload.provider || 'http'} (${outcome.payload.word_count} words).`,
      error_message: outcome.payload.last_error || (outcome.payload.http_status ? `HTTP ${outcome.payload.http_status}` : null),
      http_status: outcome.payload.http_status ?? null,
      provider: outcome.payload.provider ?? null,
      outcome_kind:
        outcome.payload.http_status === 401 || outcome.payload.http_status === 403 || outcome.payload.http_status === 429
          ? 'blocked'
          : st === 'unavailable'
            ? 'unavailable'
            : undefined,
      resolution_status:
        outcome.payload.http_status === 401 || outcome.payload.http_status === 403 || outcome.payload.http_status === 429
          ? 'blocked_external'
          : outcome.payload.http_status === 404
            ? 'not_applicable'
            : undefined,
      retryable:
        !outcome.payload.provider?.startsWith('cloud_fallback:') &&
        (st === 'failed' || outcome.payload.http_status === 429 || (outcome.payload.http_status !== null && outcome.payload.http_status >= 500)),
      manifest: webManifest,
      hybridSignals: {
        hasProduct: Boolean(outcome.payload.structure_json?.product),
        wordCount: outcome.payload.word_count,
        linksCount: outcome.payload.links_json?.length || 0,
      },
    };
  }

  // Stage 1G: Repository & Document Extraction
  if (stage === 'repo_doc') {
    const srcRes = await deps.callBridge<{ source?: SourceForRepoDocLab; previous?: PreviousRepoDocExtraction | null }>({
      op: 'get_source_for_repo_doc_lab',
      source_id: source.id,
    });
    if (!srcRes.ok || !srcRes.data.source) {
      return { status: 'skipped', is_applicable: false, output_summary: 'Source is not eligible for Repo & Doc Lab.' };
    }
    const outcome = await extractRepoOrDocument(srcRes.data.source, {
      capturesDir: deps.capturesDir,
      previous: srcRes.data.previous || null,
      force,
    });
    if (outcome.cached) {
      return {
        status: 'cached',
        is_applicable: true,
        output_summary: `Reused cached ${srcRes.data.previous?.kind || 'repo/doc'} extraction (${srcRes.data.previous?.word_count || 0} words).`,
      };
    }
    const saveRd = await deps.callBridge<{ error?: string }>({ op: 'upsert_repo_doc_extraction', source_id: source.id, ...outcome.payload });
    if (!saveRd.ok) {
      return {
        status: 'failed',
        is_applicable: true,
        output_summary: 'Database write failed while persisting Stage 1G repo/doc extraction.',
        error_message: saveRd.data?.error || 'SQLite error saving repo_doc_extractions.',
        retryable: true,
      };
    }
    const st = outcome.payload.status;
    const valRd = validateStage1Output('1G', st, outcome.payload as unknown as Record<string, unknown>);
    if (!valRd.ok) {
      return {
        status: 'partial',
        is_applicable: true,
        output_summary: 'Repo/Doc extraction returned empty content (downgraded from extracted).',
        error_message: valRd.anomaly.root_cause,
        retryable: true,
      };
    }
    return {
      status: st === 'extracted' ? 'completed' : st === 'partial' ? 'partial' : st === 'unavailable' ? 'unavailable' : 'failed',
      is_applicable: true,
      output_summary: `Repo/Doc extraction ${st} via ${outcome.payload.provider || 'local'} (${outcome.payload.word_count} words).`,
      error_message: outcome.payload.last_error || (outcome.payload.http_status ? `HTTP ${outcome.payload.http_status}` : null),
      http_status: outcome.payload.http_status ?? null,
      provider: outcome.payload.provider ?? null,
      retryable: st === 'failed' || outcome.payload.http_status === 429 || (outcome.payload.http_status !== null && outcome.payload.http_status >= 500),
      hybridSignals: {
        hasRepo: outcome.payload.kind === 'repository',
        hasDocument: outcome.payload.kind === 'document',
        wordCount: outcome.payload.word_count,
        linksCount: outcome.payload.links_json?.length || 0,
      },
    };
  }

  // Stage 1H: Unified Content Understanding
  const bundleRes = await deps.callBridge<{ source?: SourceSignalsBundle; previous?: PreviousUnderstanding | null }>({
    op: 'get_source_for_understanding_lab',
    source_id: source.id,
  });
  if (!bundleRes.ok || !bundleRes.data.source) {
    return {
      status: 'failed',
      is_applicable: true,
      output_summary: 'Could not assemble Stage 1H signal bundle.',
      error_message: 'Signal bundle unavailable.',
      retryable: true,
    };
  }
  const outcome = await analyzeContentUnderstanding(bundleRes.data.source, {
    previous: bundleRes.data.previous || null,
    force,
  });
  if (outcome.cached) {
    const cachedSt = outcome.payload.status;
    return {
      status:
        cachedSt === 'completed'
          ? 'cached'
          : cachedSt === 'partial'
            ? 'partial'
            : cachedSt === 'insufficient_content'
              ? 'unavailable'
              : 'failed',
      is_applicable: cachedSt !== 'insufficient_content',
      input_hash: outcome.payload.input_hash,
      output_summary: `Reused hash-cached understanding (${cachedSt}, ${outcome.payload.total_input_words} words).`,
      error_message: cachedSt === 'completed' ? null : outcome.payload.last_error || null,
    };
  }
  const saveUnd = await deps.callBridge<{ error?: string }>({
    op: 'upsert_understanding',
    source_id: source.id,
    ...outcome.payload,
  });
  if (!saveUnd.ok) {
    return {
      status: 'failed',
      is_applicable: true,
      output_summary: 'Database write failed while persisting Stage 1H understanding.',
      error_message: saveUnd.data?.error || 'SQLite error saving content_understanding.',
      retryable: true,
    };
  }
  const uStatus = outcome.payload.status;
  const valUnd = validateStage1Output('1H', uStatus, outcome.payload as unknown as Record<string, unknown>);
  if (!valUnd.ok) {
    return {
      status: 'unavailable',
      is_applicable: true,
      input_hash: outcome.payload.input_hash,
      output_summary: 'Understanding returned empty headline & summary (downgraded honestly).',
      error_message: valUnd.anomaly.root_cause,
      retryable: true,
    };
  }
  return {
    status: uStatus === 'completed' ? 'completed' : uStatus === 'partial' ? 'partial' : uStatus === 'insufficient_content' ? 'unavailable' : 'failed',
    is_applicable: uStatus !== 'insufficient_content',
    input_hash: outcome.payload.input_hash,
    output_summary:
      uStatus === 'insufficient_content'
        ? 'Insufficient extracted text; no summary fabricated.'
        : `Understanding ${uStatus} (${outcome.payload.total_input_words} words, ${outcome.payload.topics_json.length} topics, ${outcome.payload.keywords_json.length} keywords).`,
    error_message: outcome.payload.last_error || null,
    error_code: uStatus === 'insufficient_content' ? 'INSUFFICIENT_CONTENT' : undefined,
    category: uStatus === 'insufficient_content' ? 'insufficient_content' : undefined,
    outcome_kind: uStatus === 'insufficient_content' ? 'unavailable' : undefined,
    severity: uStatus === 'insufficient_content' ? 'low' : undefined,
    resolution_status: uStatus === 'insufficient_content' ? 'not_applicable' : undefined,
    retryable: uStatus === 'failed',
  };
}

async function executeStagesForRun(
  deps: PipelineDeps,
  runId: number,
  captureId: number,
  options: {
    force: boolean;
    onlyStages?: Set<PipelineStage>;
    initialStageStatuses?: Record<string, PipelineStageStatus>;
  }
): Promise<Record<string, unknown> | null> {
  const runT0 = Date.now();
  const capRes = await deps.callBridge<{ capture?: CaptureLike & { stored_filename?: string | null; file_ext?: string | null; original_url?: string | null; title?: string | null } }>({
    op: 'get_capture',
    id: captureId,
  });
  if (!capRes.ok || !capRes.data.capture) {
    await deps.callBridge({
      op: 'update_pipeline_run',
      run_id: runId,
      status: 'failed',
      last_error: `Capture #${captureId} not found.`,
      finished_at: nowSec(),
      duration_ms: Date.now() - runT0,
    });
    await emitEvent(deps, runId, 'capture', 'error', 'missing_capture', `Capture #${captureId} not found.`);
    const done = await deps.callBridge<{ run?: Record<string, unknown> }>({ op: 'get_pipeline_run', run_id: runId });
    return done.data.run || null;
  }

  const cap = capRes.data.capture;
  let source: SourceInfo | null = null;
  const existingSrc = await deps.callBridge<{ sources?: SourceInfo[] }>({ op: 'list_sources' });
  if (existingSrc.ok && Array.isArray(existingSrc.data.sources)) {
    source = existingSrc.data.sources.find((s) => s.capture_id === captureId) || null;
  }

  const stageStatusMap: Record<PipelineStage, PipelineStageStatus> = {
    capture: options.initialStageStatuses?.capture || 'pending',
    classify: options.initialStageStatuses?.classify || 'pending',
    metadata: options.initialStageStatuses?.metadata || 'pending',
    media: options.initialStageStatuses?.media || 'pending',
    visual: options.initialStageStatuses?.visual || 'pending',
    web: options.initialStageStatuses?.web || 'pending',
    repo_doc: options.initialStageStatuses?.repo_doc || 'pending',
    understanding: options.initialStageStatuses?.understanding || 'pending',
  };

  let hardFailed = false;
  let blockedCount = 0;
  let partialCount = 0;
  let completedCount = 0;
  let skippedCount = 0;
  let failedCount = 0;
  let lastError: string | null = null;
  let manifest1C: DiscoveredMediaManifest = createEmptyMediaManifest();
  let manifest1F: DiscoveredMediaManifest = createEmptyMediaManifest();
  let effectiveManifest: DiscoveredMediaManifest = createEmptyMediaManifest();
  let mediaAcquiredVisual = false;
  const aggSignals = {
    hasProduct: false,
    wordCount: 0,
    linksCount: 0,
    hasVideo: false,
    hasAudio: false,
    hasImages: false,
    hasDocument: false,
    hasRepo: false,
  };

  const runController = registerRunAbortController(runId);
  let cancelled = false;

  try {
    for (const def of PIPELINE_STAGES) {
      const s = def.stage;
      if (runController.signal.aborted) {
        cancelled = true;
        stageStatusMap[s] = 'cancelled';
        await deps.callBridge({
          op: 'upsert_pipeline_stage',
          run_id: runId,
          capture_id: captureId,
          source_id: source?.id ?? null,
          stage: s,
          depends_on: def.depends_on,
          status: 'cancelled',
          is_applicable: true,
          output_summary: 'Cancelled before stage execution.',
          error_message: 'Pipeline run was cancelled.',
          finished_at: nowSec(),
        });
        await emitEvent(deps, runId, s, 'warn', 'stage_cancelled', 'Cancelled before stage started.');
        continue;
      }

      if (options.onlyStages && !options.onlyStages.has(s)) {
        const prevSt = stageStatusMap[s];
        if (prevSt === 'completed' || prevSt === 'cached') completedCount += 1;
        else if (prevSt === 'skipped') skippedCount += 1;
        else if (prevSt === 'partial' || prevSt === 'unavailable') partialCount += 1;
        else if (prevSt === 'blocked') blockedCount += 1;
        else if (prevSt === 'failed') failedCount += 1;
        continue;
      }

      await deps.callBridge({
        op: 'update_pipeline_run',
        run_id: runId,
        current_stage: s,
        source_id: source?.id ?? null,
      });

      // Check upstream dependencies
      const badDep = def.depends_on.find((dep) => {
        const dst = stageStatusMap[dep];
        if (s === 'understanding') return false;
        return dst === 'failed' || dst === 'blocked';
      });
      const hardClassifyBlock =
        s === 'understanding' &&
        (stageStatusMap.capture === 'failed' ||
          stageStatusMap.classify === 'failed' ||
          stageStatusMap.classify === 'blocked');

      if (badDep || hardClassifyBlock) {
        const msg = `Blocked by upstream stage "${badDep || 'classify'}" failure.`;
        stageStatusMap[s] = 'blocked';
        blockedCount += 1;
        lastError = msg;
        await deps.callBridge({
          op: 'upsert_pipeline_stage',
          run_id: runId,
          capture_id: captureId,
          source_id: source?.id ?? null,
          stage: s,
          depends_on: def.depends_on,
          status: 'blocked',
          is_applicable: true,
          output_summary: msg,
          error_message: msg,
          finished_at: nowSec(),
        });
        await recordStage1Error(deps.callBridge, {
          stage: def.code as Stage1Code,
          module_name: s,
          capture_id: captureId,
          source_id: source?.id ?? null,
          run_id: runId,
          operation: `dependency_check:${s}`,
          outcome_kind: 'blocked',
          error_code: 'UPSTREAM_DEPENDENCY_BLOCKED',
          category: 'dependency_blocked',
          severity: 'low',
          retryable: true,
          root_cause: msg,
          affected_output: `${s}_stage`,
          actionable_hint: `Resolve failure in upstream stage "${badDep || 'classify'}" and retry.`,
          resolution_status: 'blocked_external',
          error: msg,
        });
        await emitEvent(deps, runId, s, 'warn', 'dependency_blocked', msg);
        continue;
      }

      // Check stage applicability using merged 1C + 1F effectiveManifest
      effectiveManifest = mergeMediaManifests(manifest1C, manifest1F);
      const app = isStageApplicable(s, cap, source, effectiveManifest, { mediaAcquiredVisual });
      if (!app.applicable) {
        stageStatusMap[s] = 'skipped';
        skippedCount += 1;
        await deps.callBridge({
          op: 'upsert_pipeline_stage',
          run_id: runId,
          capture_id: captureId,
          source_id: source?.id ?? null,
          stage: s,
          depends_on: def.depends_on,
          status: 'skipped',
          is_applicable: false,
          output_summary: app.reason,
          error_message: null,
          duration_ms: 0,
          finished_at: nowSec(),
        });
        await emitEvent(deps, runId, s, 'info', 'stage_skipped', app.reason);
        continue;
      }

      // Resource budget check before heavy ML/FFmpeg stages
      if (HEAVY_STAGES.has(s)) {
        const budget = checkResourceBudget();
        if (!budget.ok) {
          const msg = budget.reason || 'Insufficient free memory to safely execute heavy stage.';
          stageStatusMap[s] = 'failed';
          failedCount += 1;
          hardFailed = true;
          lastError = msg;
          await deps.callBridge({
            op: 'upsert_pipeline_stage',
            run_id: runId,
            capture_id: captureId,
            source_id: source?.id ?? null,
            stage: s,
            depends_on: def.depends_on,
            status: 'failed',
            is_applicable: true,
            output_summary: msg,
            error_message: msg,
            finished_at: nowSec(),
          });
          await recordStage1Error(deps.callBridge, {
            stage: def.code as Stage1Code,
            module_name: s,
            capture_id: captureId,
            source_id: source?.id ?? null,
            run_id: runId,
            operation: `resource_budget:${s}`,
            error: msg,
            diagnostic_context: { rss_mb: budget.rss_mb, heap_used_mb: budget.heap_used_mb, free_mem_mb: budget.free_mem_mb },
          });
          await emitEvent(deps, runId, s, 'error', 'resource_limit', msg);
          continue;
        }
      }

      // Run stage with timeout, AbortSignal cancellation, and exponential backoff retries
      const stT0 = Date.now();
      const stStarted = nowSec();
      let finalRes: StageExecResult | null = null;
      let loggedErrId: number | null = null;
      let attemptsMade = 0;

      for (let attempt = 1; attempt <= def.max_retries + 1; attempt++) {
        attemptsMade = attempt;
        await deps.callBridge({
          op: 'upsert_pipeline_stage',
          run_id: runId,
          capture_id: captureId,
          source_id: source?.id ?? null,
          stage: s,
          depends_on: def.depends_on,
          status: 'running',
          is_applicable: true,
          increment_attempt: true,
          started_at: stStarted,
        });

        try {
          finalRes = await withTimeoutAndAbort(
            (stageSignal) => executeStageOnce(deps, s, cap, source, options.force, stageSignal, effectiveManifest),
            STAGE_TIMEOUT_MS[s],
            runController.signal
          );
        } catch (err) {
          const isAbort = err instanceof Error && err.name === 'AbortError' && runController.signal.aborted;
          const msg = err instanceof Error ? err.message : String(err);
          const isTimeout = /timed out|timeout|aborted/i.test(msg);
          const stageTargetUrl = source?.normalized_url || source?.original_input || '';
          const alreadyRanFallback =
            (s === 'metadata' || s === 'web') &&
            Boolean(stageTargetUrl) &&
            didCloudFallbackRunRecently(stageTargetUrl);
          finalRes = {
            status: isAbort ? 'cancelled' : 'failed',
            is_applicable: true,
            output_summary: isAbort ? 'Stage cancelled by user.' : `Stage threw error: ${msg.slice(0, 140)}`,
            error_message: msg.slice(0, 280),
            retryable: !isAbort && !(alreadyRanFallback && isTimeout),
          };
          const rec = await recordStage1Error(deps.callBridge, {
            stage: def.code as Stage1Code,
            module_name: s,
            capture_id: captureId,
            source_id: source?.id ?? null,
            run_id: runId,
            operation: `execute_stage:${s}`,
            error: err,
            attempt_number: attempt,
            affected_output: `${s}_output`,
            diagnostic_context: { timeout_ms: STAGE_TIMEOUT_MS[s], max_retries: def.max_retries },
          });
          if (rec?.id) loggedErrId = rec.id;
          if (isAbort) {
            cancelled = true;
            break;
          }
        }

        if (finalRes.status !== 'failed' || !finalRes.retryable || attempt > def.max_retries) {
          break;
        }

        const backoffMs = computeBackoffMs(attempt, 250, 4000);
        if (loggedErrId !== null) {
          await recordStage1Recovery(deps.callBridge, {
            error_event_id: loggedErrId,
            action_type: 'auto_retry',
            status: 'attempted',
            attempt_number: attempt + 1,
            backoff_ms: backoffMs,
            detail: `Retrying ${s} after transient failure: ${finalRes.error_message || 'unknown'}`,
            new_resolution: 'retrying',
          });
        }
        await emitEvent(
          deps,
          runId,
          s,
          'warn',
          'stage_retry',
          `Attempt ${attempt} failed (${finalRes.error_message || 'transient error'}); retrying in ${backoffMs}ms.`
        );
        await sleep(backoffMs);
      }

      const res = finalRes!;
      const durationMs = Date.now() - stT0;
      stageStatusMap[s] = res.status;
      if (s === 'metadata' && res.manifest) {
        manifest1C = res.manifest;
        effectiveManifest = mergeMediaManifests(manifest1C, manifest1F);
      } else if (s === 'web' && res.manifest) {
        manifest1F = res.manifest;
        effectiveManifest = mergeMediaManifests(manifest1C, manifest1F);
      } else if (s === 'media' && res.mediaAcquiredVisual) {
        mediaAcquiredVisual = true;
      }
      if (res.hybridSignals) {
        if (res.hybridSignals.hasProduct) aggSignals.hasProduct = true;
        if (res.hybridSignals.hasVideo) aggSignals.hasVideo = true;
        if (res.hybridSignals.hasAudio) aggSignals.hasAudio = true;
        if (res.hybridSignals.hasImages) aggSignals.hasImages = true;
        if (res.hybridSignals.hasDocument) aggSignals.hasDocument = true;
        if (res.hybridSignals.hasRepo) aggSignals.hasRepo = true;
        if (typeof res.hybridSignals.wordCount === 'number' && res.hybridSignals.wordCount > aggSignals.wordCount) {
          aggSignals.wordCount = res.hybridSignals.wordCount;
        }
        if (typeof res.hybridSignals.linksCount === 'number' && res.hybridSignals.linksCount > aggSignals.linksCount) {
          aggSignals.linksCount = res.hybridSignals.linksCount;
        }
      }
      if (source && (s === 'metadata' || s === 'web' || s === 'media' || s === 'visual' || s === 'repo_doc')) {
        const modalities = computeDetectedModalities({
          sourceType: source.source_type,
          platform: source.platform,
          url: source.normalized_url || source.original_input || cap.original_url,
          hasVideo: aggSignals.hasVideo || effectiveManifest.hasVideo,
          hasAudio: aggSignals.hasAudio || effectiveManifest.hasAudio,
          hasImages: aggSignals.hasImages || effectiveManifest.hasImages,
          hasDocument: aggSignals.hasDocument || effectiveManifest.hasDocument,
          hasRepo: aggSignals.hasRepo,
          hasProduct: aggSignals.hasProduct,
          wordCount: aggSignals.wordCount,
          linksCount: aggSignals.linksCount,
        });
        const externalMediaLinks = collectExternalMediaLinks({
          originalUrl: source.normalized_url || source.original_input || cap.original_url,
          videoUrls: effectiveManifest.videoUrls,
          audioUrls: effectiveManifest.audioUrls,
        });
        await deps.callBridge({
          op: 'update_source_hybrid_signals',
          source_id: source.id,
          detected_modalities: modalities,
          external_media_links: externalMediaLinks,
        }).catch(() => {});
      }

      // Record auto-recovery if an earlier attempt logged an error and a retry succeeded
      if (loggedErrId !== null) {
        if (res.status === 'completed' || res.status === 'cached') {
          await recordStage1Recovery(deps.callBridge, {
            error_event_id: loggedErrId,
            action_type: 'auto_retry',
            status: 'succeeded',
            attempt_number: attemptsMade,
            detail: `Stage ${def.code} recovered on attempt ${attemptsMade}: ${res.output_summary}`,
            new_resolution: 'recovered',
          });
        } else if (res.status === 'failed') {
          await recordStage1Recovery(deps.callBridge, {
            error_event_id: loggedErrId,
            action_type: 'auto_retry',
            status: 'failed',
            attempt_number: attemptsMade,
            detail: `Exhausted ${attemptsMade} attempt(s): ${res.error_message || res.output_summary}`,
            new_resolution: 'unresolved',
          });
        }
      } else if (res.status === 'failed' || res.status === 'partial' || res.status === 'unavailable' || res.status === 'blocked') {
        await recordStage1Error(deps.callBridge, {
          stage: def.code as Stage1Code,
          module_name: s,
          capture_id: captureId,
          source_id: source?.id ?? null,
          run_id: runId,
          operation: `stage_result:${s}`,
          outcome_kind: res.outcome_kind ?? (res.status === 'failed' ? 'failure' : res.status === 'blocked' ? 'blocked' : res.status),
          error_code: res.error_code,
          category: res.category,
          severity: res.severity,
          resolution_status: res.resolution_status,
          http_status: res.http_status ?? null,
          error: res.error_message || res.output_summary,
          attempt_number: attemptsMade,
          retryable: Boolean(res.retryable),
          affected_output: `${s}_output`,
          diagnostic_context: {
            duration_ms: durationMs,
            output_summary: res.output_summary,
            provider: res.provider ?? null,
            platform: source?.platform ?? null,
            ...(res.http_status != null ? { http_status: res.http_status } : {}),
          },
        });
      }

      if (s === 'classify' && res.source_id) {
        const refSrc = await deps.callBridge<{ source?: SourceInfo }>({ op: 'get_source', id: res.source_id });
        if (refSrc.ok && refSrc.data.source) {
          source = refSrc.data.source;
        }
      }

      await deps.callBridge({
        op: 'upsert_pipeline_stage',
        run_id: runId,
        capture_id: captureId,
        source_id: source?.id ?? null,
        stage: s,
        depends_on: def.depends_on,
        status: res.status,
        is_applicable: res.is_applicable,
        input_hash: res.input_hash ?? null,
        output_summary: res.output_summary,
        error_message: res.error_message ?? null,
        duration_ms: durationMs,
        started_at: stStarted,
        finished_at: nowSec(),
      });

      if (res.status === 'completed' || res.status === 'cached') {
        completedCount += 1;
        await emitEvent(
          deps,
          runId,
          s,
          'info',
          res.status === 'cached' ? 'stage_cached' : 'stage_completed',
          `${res.output_summary} (${durationMs}ms)`
        );
      } else if (res.status === 'skipped') {
        skippedCount += 1;
        await emitEvent(deps, runId, s, 'info', 'stage_skipped', res.output_summary);
      } else if (res.status === 'partial' || res.status === 'unavailable') {
        partialCount += 1;
        await emitEvent(
          deps,
          runId,
          s,
          'warn',
          `stage_${res.status}`,
          `${res.output_summary}${res.error_message ? ` — ${res.error_message}` : ''}`
        );
      } else if (res.status === 'blocked') {
        blockedCount += 1;
        lastError = res.error_message || res.output_summary;
        await emitEvent(deps, runId, s, 'warn', 'stage_blocked', lastError);
      } else if (res.status === 'cancelled') {
        cancelled = true;
        lastError = res.error_message || 'Run cancelled.';
        await emitEvent(deps, runId, s, 'warn', 'stage_cancelled', lastError);
      } else {
        failedCount += 1;
        hardFailed = true;
        lastError = res.error_message || res.output_summary;
        await emitEvent(deps, runId, s, 'error', 'stage_failed', lastError);
      }
    }
  } catch (fatalErr) {
    hardFailed = true;
    failedCount = Math.max(failedCount, 1);
    const msg = fatalErr instanceof Error ? fatalErr.message : String(fatalErr);
    lastError = `Fatal pipeline execution error: ${msg.slice(0, 240)}`;
    await recordStage1Error(deps.callBridge, {
      stage: '1I',
      module_name: 'pipeline',
      capture_id: captureId,
      source_id: source?.id ?? null,
      run_id: runId,
      operation: 'execute_stages_for_run',
      error: fatalErr,
    }).catch(() => {});
    await emitEvent(deps, runId, null, 'error', 'pipeline_fatal', lastError);
  } finally {
    clearRunAbortController(runId);
    releaseCaptureLock(captureId, runId);

    const understandingCompleted =
      stageStatusMap.understanding === 'completed' || stageStatusMap.understanding === 'cached';
    let runStatus: PipelineRunStatus = 'completed';
    if (cancelled) runStatus = 'cancelled';
    else if (hardFailed || failedCount > 0) runStatus = 'failed';
    else if (blockedCount > 0) runStatus = 'blocked';
    else if (understandingCompleted) runStatus = 'completed';
    else if (partialCount > 0) runStatus = 'partial';

    const totalDurationMs = Date.now() - runT0;
    await deps.callBridge({
      op: 'update_pipeline_run',
      run_id: runId,
      source_id: source?.id ?? null,
      status: runStatus,
      current_stage: null,
      stages_completed: completedCount,
      stages_skipped: skippedCount,
      stages_failed: failedCount + blockedCount,
      duration_ms: totalDurationMs,
      last_error: lastError,
      finished_at: nowSec(),
    }).catch(() => {});
    await emitEvent(
      deps,
      runId,
      null,
      runStatus === 'failed' || runStatus === 'blocked' ? 'error' : runStatus === 'partial' || runStatus === 'cancelled' ? 'warn' : 'info',
      'run_finished',
      `Pipeline finished with status "${runStatus}" in ${totalDurationMs}ms (${completedCount} ok/cached, ${skippedCount} skipped, ${partialCount} partial/unavail, ${failedCount + blockedCount} failed/blocked).`
    );
  }

  const finalRun = await deps.callBridge<{ run?: Record<string, unknown> }>({ op: 'get_pipeline_run', run_id: runId });
  return finalRun.data.run || null;
}

export async function runUnifiedPipeline(
  deps: PipelineDeps,
  captureId: number,
  options: {
    force?: boolean;
    trigger?: string;
    idempotencyKey?: string | null;
    retryOfRunId?: number | null;
  } = {}
): Promise<{ ok: boolean; idempotent_hit: boolean; run: Record<string, unknown> | null; error?: string; code?: string }> {
  const force = Boolean(options.force);
  const idemKey = (options.idempotencyKey || '').trim() || null;

  // Idempotency check: explicit idempotency key deduplicates; otherwise only reuse a completed prior run
  if (idemKey) {
    const prev = await deps.callBridge<{ found?: boolean; run?: Record<string, unknown> | null }>({
      op: 'find_idempotent_pipeline_run',
      idempotency_key: idemKey,
    });
    if (prev.ok && prev.data.found && prev.data.run) {
      return { ok: true, idempotent_hit: true, run: prev.data.run };
    }
  } else if (!force) {
    const prev = await deps.callBridge<{ found?: boolean; run?: Record<string, unknown> | null }>({
      op: 'find_idempotent_pipeline_run',
      capture_id: captureId,
    });
    if (prev.ok && prev.data.found && prev.data.run && prev.data.run.status === 'completed') {
      return { ok: true, idempotent_hit: true, run: prev.data.run };
    }
  }

  const createRes = await deps.callBridge<{ run?: { id: number }; error?: string; code?: string }>({
    op: 'create_pipeline_run',
    capture_id: captureId,
    idempotency_key: idemKey,
    trigger: options.trigger || 'manual',
    mode: force ? 'force' : 'normal',
    retry_of_run_id: options.retryOfRunId ?? null,
    stages: PIPELINE_STAGES.map((d) => ({
      stage: d.stage,
      depends_on: d.depends_on,
      max_retries: d.max_retries,
    })),
  });
  if (!createRes.ok || !createRes.data.run) {
    return {
      ok: false,
      idempotent_hit: false,
      run: null,
      error: createRes.data.error || 'Could not create pipeline run.',
      code: createRes.data.code || 'create_failed',
    };
  }

  const runId = createRes.data.run.id;
  const lock = acquireCaptureLock(captureId, runId);
  if (!lock.ok) {
    const msg = `Capture #${captureId} is already being processed by run #${lock.holderRunId}.`;
    await deps.callBridge({
      op: 'update_pipeline_run',
      run_id: runId,
      status: 'cancelled',
      last_error: msg,
      finished_at: nowSec(),
    });
    await recordStage1Error(deps.callBridge, {
      stage: '1I',
      module_name: 'pipeline',
      capture_id: captureId,
      run_id: runId,
      operation: 'acquire_capture_lock',
      error: Object.assign(new Error(msg), { code: 'CONCURRENCY_CONFLICT' }),
      outcome_kind: 'expected_control',
      resolution_status: 'expected',
    });
    return { ok: false, idempotent_hit: false, run: null, error: msg, code: 'concurrency_conflict' };
  }

  await emitEvent(
    deps,
    runId,
    null,
    'info',
    'run_started',
    `Started unified Stage 1A–1H pipeline (trigger=${options.trigger || 'manual'}, mode=${force ? 'force' : 'normal'}).`
  );
  const run = await executeStagesForRun(deps, runId, captureId, { force });
  return { ok: true, idempotent_hit: false, run };
}

export async function retryPipelineRun(
  deps: PipelineDeps,
  runId: number,
  options: { stage?: PipelineStage | null; force?: boolean } = {}
): Promise<{ ok: boolean; run: Record<string, unknown> | null; error?: string; code?: string }> {
  const existing = await deps.callBridge<{
    run?: {
      id: number;
      capture_id: number;
      status: PipelineRunStatus;
      stages: { stage: PipelineStage; status: PipelineStageStatus }[];
    };
    error?: string;
    code?: string;
  }>({ op: 'get_pipeline_run', run_id: runId });
  if (!existing.ok || !existing.data.run) {
    return { ok: false, run: null, error: existing.data.error || 'Pipeline run not found.', code: existing.data.code || 'not_found' };
  }

  const prevRun = existing.data.run;
  const lock = acquireCaptureLock(prevRun.capture_id, runId);
  if (!lock.ok) {
    const msg = `Capture #${prevRun.capture_id} is already running in run #${lock.holderRunId}.`;
    await recordStage1Error(deps.callBridge, {
      stage: '1I',
      module_name: 'pipeline',
      capture_id: prevRun.capture_id,
      run_id: runId,
      operation: 'retry_pipeline_run_lock',
      error: Object.assign(new Error(msg), { code: 'CONCURRENCY_CONFLICT' }),
      outcome_kind: 'expected_control',
      resolution_status: 'expected',
    });
    return { ok: false, run: null, error: msg, code: 'concurrency_conflict' };
  }

  const initialMap: Record<string, PipelineStageStatus> = {};
  const seedTargets = new Set<PipelineStage>();

  for (const st of prevRun.stages || []) {
    initialMap[st.stage] = st.status;
    if (options.stage) {
      if (st.stage === options.stage) seedTargets.add(st.stage);
    } else if (
      st.status === 'failed' ||
      st.status === 'blocked' ||
      st.status === 'pending' ||
      st.status === 'running' ||
      st.status === 'cancelled' ||
      (options.force && st.status === 'unavailable')
    ) {
      seedTargets.add(st.stage);
    }
  }

  if (seedTargets.size === 0) {
    seedTargets.add('understanding');
  }
  const toRun = getDownstreamStages(seedTargets);

  await deps.callBridge({
    op: 'update_pipeline_run',
    run_id: runId,
    status: 'running',
    last_error: null,
    finished_at: null,
    increment_attempt: true,
  });
  await emitEvent(
    deps,
    runId,
    options.stage || null,
    'info',
    'run_retried',
    `Retrying stage(s): ${[...toRun].join(', ')} (force=${Boolean(options.force)}).`
  );

  const updated = await executeStagesForRun(deps, runId, prevRun.capture_id, {
    force: Boolean(options.force),
    onlyStages: toRun,
    initialStageStatuses: initialMap,
  });
  return { ok: true, run: updated };
}

export async function cancelPipelineRun(
  deps: PipelineDeps,
  runId: number
): Promise<{ ok: boolean; cancelled_active: boolean; error?: string }> {
  const aborted = cancelActiveRun(runId, 'Cancelled by user from Stage 1.');
  if (aborted) {
    await emitEvent(deps, runId, null, 'warn', 'cancel_requested', 'Cancellation signal dispatched to active run.');
    return { ok: true, cancelled_active: true };
  }
  // If not active in memory, check if stuck in running state in SQLite and mark cancelled honestly.
  const existing = await deps.callBridge<{ run?: { status?: string; capture_id?: number } }>({
    op: 'get_pipeline_run',
    run_id: runId,
  });
  if (!existing.ok || !existing.data.run) {
    return { ok: false, cancelled_active: false, error: 'Pipeline run not found.' };
  }
  if (existing.data.run.status === 'running' || existing.data.run.status === 'queued') {
    await deps.callBridge({
      op: 'update_pipeline_run',
      run_id: runId,
      status: 'cancelled',
      current_stage: null,
      last_error: 'Cancelled while inactive / interrupted.',
      finished_at: nowSec(),
    });
    if (existing.data.run.capture_id) {
      releaseCaptureLock(existing.data.run.capture_id, runId);
    }
    await emitEvent(deps, runId, null, 'warn', 'run_cancelled', 'Run marked cancelled (no active worker handle).');
    return { ok: true, cancelled_active: false };
  }
  return { ok: true, cancelled_active: false };
}

export async function recoverStaleRuns(deps: PipelineDeps): Promise<{ recovered_count: number; recovered_run_ids: number[] }> {
  const res = await deps.callBridge<{ recovered_count?: number; recovered_run_ids?: number[] }>({
    op: 'recover_stale_pipeline_runs',
  });
  return {
    recovered_count: res.ok ? Number(res.data.recovered_count || 0) : 0,
    recovered_run_ids: res.ok && Array.isArray(res.data.recovered_run_ids) ? res.data.recovered_run_ids : [],
  };
}
