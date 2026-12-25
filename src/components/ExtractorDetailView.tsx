import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArchiveRestore,
  ArrowLeft,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock,
  Copy,
  Database,
  Download,
  Edit3,
  ExternalLink,
  Eye,
  FileCode2,
  FileText,
  Film,
  Globe,
  Headphones,
  Image as ImageIcon,
  Layers,
  Link2,
  Loader2,
  MessageSquare,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  ShoppingBag,
  SlidersHorizontal,
  Sparkles,
  Tag,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import {
  loadMirroredCaptureDetail,
  mirrorCaptureDetail,
  mirrorCaptureRecord,
  removeMirroredCapture,
  restoreMirroredCapture,
  softDeleteMirroredCapture,
} from '../lib/captureStore';
import type {
  CaptureFullPayload,
  CaptureSubmitResponse,
  DetectedModality,
  ExternalMediaLink,
  PipelineStageRunRecord,
  VisualFrameRecord,
} from '../types';

interface ExtractorDetailViewProps {
  captureId: number;
  onBack: () => void;
  onTitleChange?: (title: string | null) => void;
  onOpenCapture?: (captureId: number) => void;
  onPipelineActivity?: () => void;
}

type DetailTab = 'overview' | 'media' | 'links' | 'signals' | 'data';

const VALID_DETAIL_TABS: DetailTab[] = ['overview', 'media', 'links', 'signals', 'data'];

function readTabFromHash(): DetailTab {
  if (typeof window === 'undefined') return 'overview';
  const raw = window.location.hash.replace(/^#/, '').toLowerCase();
  if (raw === 'technical') return 'data';
  return (VALID_DETAIL_TABS as string[]).includes(raw) ? (raw as DetailTab) : 'overview';
}

interface GalleryItem {
  id: string;
  src: string;
  remoteUrl?: string | null;
  label: string;
  tagKind: 'page_image' | 'video_frame';
  isLocal: boolean;
  atMs: number | null;
  ocrText: string;
  width: number | null;
  height: number | null;
  fileSizeBytes?: number | null;
  savedId?: string | null;
  filename?: string | null;
}

interface SavedMediaItem {
  id: string;
  source_id: number;
  url: string;
  media_type: 'video' | 'audio' | 'image';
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

interface PipelineFlowStep {
  key: 'fetch' | 'understand' | 'media' | 'read' | 'synthesize';
  title: string;
  state: 'done' | 'active' | 'skipped' | 'failed' | 'pending';
  caption: string;
  durationMs: number;
}

const MODALITY_LABELS: Record<DetectedModality, string> = {
  article: 'Article',
  social_post: 'Social Post',
  product: 'Product',
  video: 'Video',
  audio: 'Audio',
  images: 'Images',
  document: 'Document',
  repo: 'Repository',
  links: 'Links',
};

function safeHttpUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const u = new URL(raw);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.toString() : null;
  } catch {
    return null;
  }
}

function safeMediaUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  if (raw.startsWith('/')) return raw;
  return safeHttpUrl(raw);
}

function extractDomain(rawUrl: string | null | undefined, fallback = 'Saved Item'): string {
  if (!rawUrl) return fallback;
  try {
    return new URL(rawUrl).hostname.replace(/^www\./i, '');
  } catch {
    return fallback;
  }
}

function formatDurationSeconds(sec: number | null | undefined): string {
  if (sec == null || !Number.isFinite(sec)) return '—';
  const total = Math.max(0, Math.round(sec));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return m > 0 ? `${m}:${String(s).padStart(2, '0')}` : `0:${String(s).padStart(2, '0')}`;
}

function formatTimestampMs(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms)) return '0:00';
  return formatDurationSeconds(ms / 1000);
}

function formatElapsedMs(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms) || ms <= 0) return '0.0s';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function formatDateTime(ts: number | string | null | undefined): string {
  if (!ts) return '—';
  const d =
    typeof ts === 'number'
      ? new Date(ts < 1e12 ? ts * 1000 : ts)
      : new Date(ts);
  if (Number.isNaN(d.getTime())) return String(ts);
  return d.toLocaleString([], {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatBytes(bytes: number | null | undefined): string {
  if (bytes == null || !Number.isFinite(bytes)) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function compute5StepFlow(
  payload: CaptureFullPayload | null,
  optimisticRunning: boolean
): PipelineFlowStep[] {
  const latestRun = payload?.pipeline_runs?.[0] || null;
  const stageMap = new Map<string, PipelineStageRunRecord>();
  for (const s of latestRun?.stages || []) {
    stageMap.set(s.stage, s);
  }

  const getGroupState = (
    keys: string[]
  ): {
    state: PipelineFlowStep['state'];
    durationMs: number;
    caption: string;
  } => {
    const rows = keys
      .map((k) => stageMap.get(k))
      .filter((r): r is PipelineStageRunRecord => Boolean(r));
    const durationMs = rows.reduce((acc, r) => acc + (r.duration_ms || 0), 0);

    if (rows.length === 0) {
      return {
        state: optimisticRunning ? 'active' : 'pending',
        durationMs: 0,
        caption: optimisticRunning ? 'Starting...' : 'Waiting to run',
      };
    }

    if (rows.some((r) => r.status === 'running')) {
      const runningRow = rows.find((r) => r.status === 'running');
      return {
        state: 'active',
        durationMs,
        caption: runningRow?.output_summary || 'Processing...',
      };
    }

    if (rows.some((r) => r.status === 'failed' || r.status === 'blocked')) {
      const badRow = rows.find((r) => r.status === 'failed' || r.status === 'blocked');
      return {
        state: 'failed',
        durationMs,
        caption: badRow?.error_message || badRow?.output_summary || 'Step encountered an issue',
      };
    }

    const doneRows = rows.filter(
      (r) => r.status === 'completed' || r.status === 'cached' || r.status === 'partial'
    );
    if (doneRows.length > 0) {
      const lastDone = doneRows[doneRows.length - 1];
      return {
        state: 'done',
        durationMs,
        caption: lastDone?.output_summary || 'Completed',
      };
    }

    if (rows.every((r) => r.status === 'skipped' || r.status === 'unavailable')) {
      return {
        state: 'skipped',
        durationMs,
        caption: rows[0]?.output_summary || 'Not needed for this link',
      };
    }

    return {
      state: 'pending',
      durationMs,
      caption: 'Queued',
    };
  };

  // 1. Fetch & Verify
  const fetchGrp = getGroupState(['capture', 'classify']);
  if (fetchGrp.state === 'done') {
    const plat = payload?.source?.platform ? `Identified as ${payload.source.platform}` : 'Saved & verified';
    fetchGrp.caption = plat;
  }

  // 2. Understand Page
  const understandPageGrp = getGroupState(['metadata', 'web', 'repo_doc']);
  if (understandPageGrp.state === 'done') {
    const wc = payload?.web?.word_count || payload?.repo_doc?.word_count || 0;
    understandPageGrp.caption = wc > 0 ? `Extracted ${wc.toLocaleString()} words` : 'Page metadata parsed';
  }

  // 3. Extract Media
  const mediaGrp = getGroupState(['media', 'visual']);
  const frameCount = payload?.visual?.kept_frames_count || payload?.visual?.frames?.length || 0;
  const hasVid = Boolean(payload?.media?.has_video || payload?.external_media_links?.some((l) => l.kind === 'video' || l.kind === 'hls'));
  const hasAud = Boolean(payload?.media?.has_audio);
  if (mediaGrp.state === 'done') {
    const parts: string[] = [];
    if (hasVid) parts.push('video detected');
    if (hasAud) parts.push('audio ready');
    if (frameCount > 0) parts.push(`${frameCount} image${frameCount === 1 ? '' : 's'}`);
    mediaGrp.caption = parts.length > 0 ? parts.join(' · ') : 'Media checked';
  } else if (mediaGrp.state === 'skipped') {
    mediaGrp.caption = 'No media streams';
  }

  // 4. Read & Transcribe
  const mediaStage = stageMap.get('media');
  const visualStage = stageMap.get('visual');
  const readActive = mediaStage?.status === 'running' || visualStage?.status === 'running';
  const hasTranscript = Boolean(payload?.media?.transcript?.trim());
  const hasOcr = Boolean(payload?.visual?.combined_ocr_text?.trim());
  const readDurationMs = (mediaStage?.duration_ms || 0) + (visualStage?.duration_ms || 0);
  let readStep: PipelineFlowStep;
  if (readActive) {
    readStep = {
      key: 'read',
      title: 'Read & Transcribe',
      state: 'active',
      durationMs: readDurationMs,
      caption: 'Scanning speech and on-screen text...',
    };
  } else if (mediaGrp.state === 'done') {
    const parts: string[] = [];
    if (hasTranscript) parts.push('transcript ready');
    if (hasOcr) parts.push('OCR text extracted');
    readStep = {
      key: 'read',
      title: 'Read & Transcribe',
      state: parts.length > 0 ? 'done' : 'skipped',
      durationMs: readDurationMs,
      caption: parts.length > 0 ? parts.join(' · ') : 'No spoken audio or text overlays',
    };
  } else if (mediaGrp.state === 'skipped') {
    readStep = {
      key: 'read',
      title: 'Read & Transcribe',
      state: 'skipped',
      durationMs: 0,
      caption: 'Skipped (no media)',
    };
  } else if (mediaGrp.state === 'failed') {
    readStep = {
      key: 'read',
      title: 'Read & Transcribe',
      state: 'skipped',
      durationMs: 0,
      caption: 'Waiting for media',
    };
  } else {
    readStep = {
      key: 'read',
      title: 'Read & Transcribe',
      state: 'pending',
      durationMs: 0,
      caption: 'Waiting',
    };
  }

  // 5. Synthesize
  const synthGrp = getGroupState(['understanding']);
  if (synthGrp.state === 'done') {
    const topicCount = payload?.understanding?.topics?.length || 0;
    synthGrp.caption = topicCount > 0 ? `Summary & ${topicCount} topic${topicCount === 1 ? '' : 's'}` : 'Summary generated';
  }

  return [
    { key: 'fetch', title: 'Fetch & Verify', ...fetchGrp },
    { key: 'understand', title: 'Understand Page', ...understandPageGrp },
    { key: 'media', title: 'Extract Media', ...mediaGrp },
    readStep,
    { key: 'synthesize', title: 'Synthesize', ...synthGrp },
  ];
}

export const ExtractorDetailView: React.FC<ExtractorDetailViewProps> = ({
  captureId,
  onBack,
  onTitleChange,
  onOpenCapture,
  onPipelineActivity,
}) => {
  const [payload, setPayload] = useState<CaptureFullPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [activeTab, setActiveTabState] = useState<DetailTab>(() => readTabFromHash());
  const [optimisticRunning, setOptimisticRunning] = useState(false);
  const [actionBusy, setActionBusy] = useState<string | null>(null);
  const [actionMessage, setActionMessage] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmPermDelete, setConfirmPermDelete] = useState(false);
  const [flowchartExpanded, setFlowchartExpanded] = useState(false);
  const [tickNow, setTickNow] = useState(() => Date.now());
  const [faviconBroken, setFaviconBroken] = useState(false);

  // Media gallery lightbox & custom extraction options
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [frameMaxCount, setFrameMaxCount] = useState<number>(8);
  const [frameStrategy, setFrameStrategy] = useState<'scene_change' | 'uniform'>('scene_change');
  const [frameRunOcr, setFrameRunOcr] = useState<boolean>(true);
  const [extractingFrames, setExtractingFrames] = useState(false);

  // Transcript controls
  const [transcriptQuery, setTranscriptQuery] = useState('');
  const [transcribingAudio, setTranscribingAudio] = useState(false);
  const [editingTranscript, setEditingTranscript] = useState(false);
  const [draftTranscript, setDraftTranscript] = useState('');
  const [savingTranscript, setSavingTranscript] = useState(false);

  // Media tab filters
  const [mediaSubTab, setMediaSubTab] = useState<'all' | 'videos' | 'audio' | 'images'>('all');
  const [galleryFilter, setGalleryFilter] = useState<'all' | 'page_image' | 'video_frame' | 'ocr'>('all');

  // Manual per-item saved media state (never auto-downloads)
  const [savedMedia, setSavedMedia] = useState<SavedMediaItem[]>([]);
  const [deletedFilenames, setDeletedFilenames] = useState<string[]>([]);
  const [deletedAudioWav, setDeletedAudioWav] = useState(false);
  const [downloadingMediaKeys, setDownloadingMediaKeys] = useState<Set<string>>(() => new Set());
  const [deletingMediaKeys, setDeletingMediaKeys] = useState<Set<string>>(() => new Set());
  const [mediaItemErrors, setMediaItemErrors] = useState<Record<string, string>>({});

  // Links tab state
  const [linkSearch, setLinkSearch] = useState('');
  const [addingLinkUrls, setAddingLinkUrls] = useState<Set<string>>(() => new Set());
  const [addedLinkIds, setAddedLinkIds] = useState<Record<string, number>>({});

  // Data tab state
  const [showRawText, setShowRawText] = useState(true);
  const [showRawJson, setShowRawJson] = useState(false);
  const [expandedRunId, setExpandedRunId] = useState<number | null>(null);

  // Manual content fallback for blocked pages
  const [showManualPaste, setShowManualPaste] = useState(false);
  const [manualTitle, setManualTitle] = useState('');
  const [manualAuthor, setManualAuthor] = useState('');
  const [manualBody, setManualBody] = useState('');

  // Stabilize parent callback refs so polling never resets state or flickers tabs
  const onTitleChangeRef = useRef(onTitleChange);
  const onPipelineActivityRef = useRef(onPipelineActivity);
  useEffect(() => {
    onTitleChangeRef.current = onTitleChange;
  }, [onTitleChange]);
  useEffect(() => {
    onPipelineActivityRef.current = onPipelineActivity;
  }, [onPipelineActivity]);

  const setActiveTab = useCallback((tab: DetailTab) => {
    setActiveTabState(tab);
    try {
      if (typeof window !== 'undefined' && window.location.hash !== `#${tab}`) {
        window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}#${tab}`);
      }
    } catch {
      // ignore history errors inside sandboxed iframes
    }
  }, []);

  useEffect(() => {
    const onHashChange = () => {
      setActiveTabState(readTabFromHash());
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  const fetchFull = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true);
      setLoadError(null);
      try {
        const res = await fetch(`/api/captures/${captureId}/full`);
        if (!res.ok) {
          const errJson = await res.json().catch(() => ({}));
          setLoadError(errJson.error || `Could not load page (#${captureId}, HTTP ${res.status}).`);
          return;
        }
        const data = (await res.json()) as CaptureFullPayload;
        setPayload(data);
        void mirrorCaptureDetail(data);

        const title =
          data.understanding?.headline ||
          data.metadata?.title ||
          data.web?.title ||
          data.repo_doc?.title ||
          data.capture?.title ||
          data.capture?.original_filename ||
          data.capture?.original_url ||
          `Page #${captureId}`;
        onTitleChangeRef.current?.(title);

        const runStatus = data.pipeline_runs?.[0]?.status;
        if (runStatus && runStatus !== 'running' && runStatus !== 'queued') {
          setOptimisticRunning(false);
          onPipelineActivityRef.current?.();
        }
      } catch (err) {
        setLoadError(`Could not reach backend: ${err instanceof Error ? err.message : String(err)}`);
      } finally {
        setLoading(false);
      }
    },
    [captureId]
  );

  // Initial load with instant IndexedDB cache hydration — only runs when captureId changes
  useEffect(() => {
    setConfirmDelete(false);
    setConfirmPermDelete(false);
    setLightboxIndex(null);
    setFlowchartExpanded(false);
    setShowManualPaste(false);
    setEditingTranscript(false);
    setActionMessage(null);
    setFaviconBroken(false);
    setTranscriptQuery('');

    let cancelled = false;
    (async () => {
      const cached = await loadMirroredCaptureDetail(captureId);
      if (!cancelled && cached) {
        setPayload(cached);
        setLoading(false);
      }
      if (!cancelled) {
        await fetchFull(Boolean(cached));
      }
    })();

    return () => {
      cancelled = true;
      onTitleChangeRef.current?.(null);
    };
  }, [captureId, fetchFull]);

  const currentSourceId = payload?.source?.id ?? null;
  const fetchSavedMedia = useCallback(async (sourceId: number) => {
    try {
      const res = await fetch(`/api/media-lab/${sourceId}/saved`);
      if (!res.ok) return;
      const json = (await res.json()) as {
        ok?: boolean;
        items?: SavedMediaItem[];
        deleted_filenames?: string[];
        deleted_audio_wav?: boolean;
      };
      if (json.ok) {
        setSavedMedia(Array.isArray(json.items) ? json.items : []);
        setDeletedFilenames(Array.isArray(json.deleted_filenames) ? json.deleted_filenames : []);
        setDeletedAudioWav(Boolean(json.deleted_audio_wav));
      }
    } catch {
      // ignore transient network error
    }
  }, []);

  useEffect(() => {
    setSavedMedia([]);
    setDeletedFilenames([]);
    setDeletedAudioWav(false);
    setMediaItemErrors({});
    if (currentSourceId) {
      void fetchSavedMedia(currentSourceId);
    }
  }, [currentSourceId, fetchSavedMedia]);

  const latestRun = payload?.pipeline_runs?.[0] || null;
  const isRunActive =
    optimisticRunning ||
    latestRun?.status === 'running' ||
    latestRun?.status === 'queued' ||
    (payload != null && payload.pipeline_runs.length === 0 && Date.now() / 1000 - (payload.capture?.created_at || 0) < 12);

  // Poll every 1.2s while pipeline is active
  useEffect(() => {
    if (!isRunActive) return;
    const pollTimer = window.setInterval(() => {
      void fetchFull(true);
    }, 1200);
    const clockTimer = window.setInterval(() => {
      setTickNow(Date.now());
    }, 250);
    return () => {
      window.clearInterval(pollTimer);
      window.clearInterval(clockTimer);
    };
  }, [isRunActive, fetchFull]);

  const triggerPipeline = async (force: boolean) => {
    if (actionBusy) return;
    setActionBusy(force ? 'force' : 'rerun');
    setOptimisticRunning(true);
    setFlowchartExpanded(true);
    setActionMessage(null);
    if (payload?.capture) {
      void mirrorCaptureRecord({ ...payload.capture, latest_run_status: 'running' });
    }
    try {
      const res = await fetch(`/api/pipeline/run/${captureId}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ force, trigger: 'manual' }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        setActionMessage({
          kind: 'err',
          text: err.error || `Extraction run failed (HTTP ${res.status}).`,
        });
      }
    } catch (err) {
      setActionMessage({
        kind: 'err',
        text: `Extraction error: ${err instanceof Error ? err.message : String(err)}`,
      });
    } finally {
      setOptimisticRunning(false);
      setActionBusy(null);
      await fetchFull(true);
      onPipelineActivity?.();
    }
  };

  const handleSoftDelete = async () => {
    if (!payload?.capture || actionBusy) return;
    setActionBusy('delete');
    try {
      const res = await fetch(`/api/captures/${captureId}`, { method: 'DELETE' });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        setActionMessage({
          kind: 'err',
          text: err.error || `Could not move to Recycle Bin (HTTP ${res.status}).`,
        });
        return;
      }
      await softDeleteMirroredCapture(captureId);
      onPipelineActivityRef.current?.();
      onBack();
    } catch (err) {
      setActionMessage({
        kind: 'err',
        text: `Delete failed: ${err instanceof Error ? err.message : String(err)}`,
      });
    } finally {
      setActionBusy(null);
    }
  };

  const handleRestoreFromTrash = async () => {
    if (!payload?.capture || actionBusy) return;
    setActionBusy('restore');
    try {
      const res = await fetch(`/api/captures/${captureId}/restore`, { method: 'POST' });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        setActionMessage({ kind: 'err', text: err.error || 'Could not restore item.' });
        return;
      }
      await restoreMirroredCapture(captureId, payload.capture);
      setActionMessage({ kind: 'ok', text: 'Restored from Recycle Bin.' });
      onPipelineActivityRef.current?.();
      await fetchFull(true);
    } catch (err) {
      setActionMessage({ kind: 'err', text: `Restore failed: ${err instanceof Error ? err.message : String(err)}` });
    } finally {
      setActionBusy(null);
    }
  };

  const handlePermanentDelete = async () => {
    if (!payload?.capture || actionBusy) return;
    setActionBusy('perm-delete');
    try {
      const res = await fetch(`/api/captures/${captureId}?permanent=true`, { method: 'DELETE' });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        setActionMessage({ kind: 'err', text: err.error || 'Permanent delete failed.' });
        return;
      }
      await removeMirroredCapture(payload.capture);
      onPipelineActivityRef.current?.();
      onBack();
    } catch (err) {
      setActionMessage({ kind: 'err', text: `Delete failed: ${err instanceof Error ? err.message : String(err)}` });
    } finally {
      setActionBusy(null);
    }
  };

  const handleExtractCustomFrames = async () => {
    const sourceId = payload?.source?.id;
    if (!sourceId || extractingFrames) return;
    setExtractingFrames(true);
    setActionMessage(null);
    try {
      const res = await fetch(`/api/visual-lab/${sourceId}/process`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          force: true,
          max_frames: frameMaxCount,
          sampling_strategy: frameStrategy,
          run_ocr: frameRunOcr,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setActionMessage({ kind: 'err', text: json.error || `Frame extraction failed (HTTP ${res.status}).` });
        return;
      }
      const kept = json.item?.kept_frames_count ?? json.kept_frames_count ?? 0;
      setActionMessage({
        kind: 'ok',
        text: `Extracted ${kept} frame${kept === 1 ? '' : 's'} (${frameStrategy === 'uniform' ? 'uniform intervals' : 'scene changes'}${frameRunOcr ? ' + OCR' : ', OCR skipped'}).`,
      });
      await fetchFull(true);
    } catch (err) {
      setActionMessage({
        kind: 'err',
        text: `Frame extraction error: ${err instanceof Error ? err.message : String(err)}`,
      });
    } finally {
      setExtractingFrames(false);
    }
  };

  const handleTranscribeAudio = async () => {
    const sourceId = payload?.source?.id;
    if (!sourceId || transcribingAudio) return;
    setTranscribingAudio(true);
    setActionMessage(null);
    try {
      const res = await fetch(`/api/media-lab/${sourceId}/transcribe`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setActionMessage({ kind: 'err', text: json.error || `Transcription failed (HTTP ${res.status}).` });
        return;
      }
      const hasTxt = Boolean(json.item?.transcript?.trim());
      setActionMessage({
        kind: hasTxt ? 'ok' : 'err',
        text: hasTxt
          ? 'Speech transcript updated.'
          : json.item?.last_error || 'No spoken audio detected or subtitles unavailable.',
      });
      await fetchFull(true);
    } catch (err) {
      setActionMessage({
        kind: 'err',
        text: `Transcription error: ${err instanceof Error ? err.message : String(err)}`,
      });
    } finally {
      setTranscribingAudio(false);
    }
  };

  const handleSaveTranscript = async () => {
    const sourceId = payload?.source?.id;
    if (!sourceId || savingTranscript) return;
    setSavingTranscript(true);
    setActionMessage(null);
    try {
      const cleaned = draftTranscript.trim();
      const res = await fetch(`/api/media-lab/${sourceId}/transcript`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          transcript: cleaned,
          segments: cleaned ? [[0, 0, cleaned]] : [],
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setActionMessage({ kind: 'err', text: json.error || 'Could not save transcript.' });
        return;
      }
      setEditingTranscript(false);
      setActionMessage({ kind: 'ok', text: cleaned ? 'Transcript saved.' : 'Transcript cleared.' });
      await fetchFull(true);
    } catch (err) {
      setActionMessage({
        kind: 'err',
        text: `Save transcript error: ${err instanceof Error ? err.message : String(err)}`,
      });
    } finally {
      setSavingTranscript(false);
    }
  };

  const handleManualPasteSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (manualBody.trim().length < 15 || actionBusy) {
      setActionMessage({ kind: 'err', text: 'Paste at least 15 characters of page content.' });
      return;
    }
    setActionBusy('manual');
    setActionMessage(null);
    try {
      const res = await fetch(`/api/captures/${captureId}/manual-content`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: manualTitle.trim() || undefined,
          author: manualAuthor.trim() || undefined,
          content: manualBody.trim(),
          source_method: 'user_paste',
          run_understanding: true,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setActionMessage({ kind: 'err', text: json.error || `Save failed (HTTP ${res.status}).` });
        return;
      }
      setShowManualPaste(false);
      setManualBody('');
      setActionMessage({ kind: 'ok', text: `Saved ${json.word_count || 0} words and updated summary.` });
      await fetchFull(true);
    } catch (err) {
      setActionMessage({
        kind: 'err',
        text: `Could not save pasted content: ${err instanceof Error ? err.message : String(err)}`,
      });
    } finally {
      setActionBusy(null);
    }
  };

  const copyText = (key: string, value: string) => {
    void navigator.clipboard?.writeText(value);
    setCopiedKey(key);
    window.setTimeout(() => {
      setCopiedKey((prev) => (prev === key ? null : prev));
    }, 1800);
  };

  const handleAddOutboundLink = async (targetUrl: string) => {
    const safeUrl = safeHttpUrl(targetUrl);
    if (!safeUrl || addingLinkUrls.has(safeUrl)) return;
    setAddingLinkUrls((prev) => new Set(prev).add(safeUrl));
    try {
      const res = await fetch('/api/captures/url', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: safeUrl, source: 'extractor_outbound_link' }),
      });
      const data = (await res.json().catch(() => ({}))) as CaptureSubmitResponse;
      if (res.ok && data.capture?.id) {
        const newId = data.capture.id;
        void mirrorCaptureRecord(data.capture);
        setAddedLinkIds((prev) => ({ ...prev, [safeUrl]: newId }));
        void fetch(`/api/pipeline/run/${newId}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ force: false, trigger: 'manual' }),
        }).finally(() => onPipelineActivity?.());
      }
    } finally {
      setAddingLinkUrls((prev) => {
        const next = new Set(prev);
        next.delete(safeUrl);
        return next;
      });
    }
  };

  const handleManualDownload = async (
    targetUrl: string,
    mediaType: 'video' | 'audio' | 'image',
    label?: string
  ) => {
    const sourceId = payload?.source?.id;
    const safeUrl = safeHttpUrl(targetUrl);
    if (!sourceId || !safeUrl) return;
    const key = `${mediaType}:${safeUrl}`;
    if (downloadingMediaKeys.has(key)) return;
    setDownloadingMediaKeys((prev) => new Set(prev).add(key));
    setMediaItemErrors((prev) => {
      const next = { ...prev };
      delete next[key];
      return next;
    });
    setActionMessage(null);
    try {
      const res = await fetch(`/api/media-lab/${sourceId}/saved/download`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: safeUrl, media_type: mediaType, label }),
      });
      const json = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        item?: SavedMediaItem;
        error?: string;
      };
      if (!res.ok || !json.item) {
        const msg = json.error || `Download failed (HTTP ${res.status}).`;
        setMediaItemErrors((prev) => ({ ...prev, [key]: msg }));
        setActionMessage({ kind: 'err', text: msg });
        return;
      }
      const saved = json.item;
      setSavedMedia((prev) => [saved, ...prev.filter((it) => it.id !== saved.id)]);
      setDeletedFilenames((prev) => prev.filter((f) => f !== saved.filename));
      setActionMessage({
        kind: 'ok',
        text: `Downloaded ${mediaType} and embedded it in this page (${formatBytes(saved.bytes)}).`,
      });
    } catch (err) {
      const msg = `Download failed: ${err instanceof Error ? err.message : String(err)}`;
      setMediaItemErrors((prev) => ({ ...prev, [key]: msg }));
      setActionMessage({ kind: 'err', text: msg });
    } finally {
      setDownloadingMediaKeys((prev) => {
        const next = new Set(prev);
        next.delete(key);
        return next;
      });
    }
  };

  const handleDeleteSavedItem = async (item: { id: string; label?: string; media_type?: string }) => {
    const sourceId = payload?.source?.id;
    if (!sourceId || !item.id) return;
    const key = `saved:${item.id}`;
    if (deletingMediaKeys.has(key)) return;
    setDeletingMediaKeys((prev) => new Set(prev).add(key));
    setActionMessage(null);
    try {
      const res = await fetch(`/api/media-lab/${sourceId}/saved/${encodeURIComponent(item.id)}`, {
        method: 'DELETE',
      });
      const json = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!res.ok) {
        setActionMessage({ kind: 'err', text: json.error || 'Could not delete saved media.' });
        return;
      }
      setSavedMedia((prev) => prev.filter((it) => it.id !== item.id));
      setActionMessage({ kind: 'ok', text: `Deleted ${item.label || item.media_type || 'saved media'} from storage.` });
    } catch (err) {
      setActionMessage({
        kind: 'err',
        text: `Delete failed: ${err instanceof Error ? err.message : String(err)}`,
      });
    } finally {
      setDeletingMediaKeys((prev) => {
        const next = new Set(prev);
        next.delete(key);
        return next;
      });
    }
  };

  const handleDeleteAttachment = async (filename: string, label?: string) => {
    const sourceId = payload?.source?.id;
    if (!sourceId || !filename) return;
    const key = `att:${filename}`;
    if (deletingMediaKeys.has(key)) return;
    setDeletingMediaKeys((prev) => new Set(prev).add(key));
    setActionMessage(null);
    try {
      const res = await fetch(`/api/media-lab/${sourceId}/attachment/${encodeURIComponent(filename)}`, {
        method: 'DELETE',
      });
      const json = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!res.ok) {
        setActionMessage({ kind: 'err', text: json.error || 'Could not delete file.' });
        return;
      }
      setDeletedFilenames((prev) => (prev.includes(filename) ? prev : [...prev, filename]));
      setSavedMedia((prev) => prev.filter((it) => it.filename !== filename));
      setActionMessage({ kind: 'ok', text: `Deleted ${label || filename} from storage.` });
    } catch (err) {
      setActionMessage({
        kind: 'err',
        text: `Delete failed: ${err instanceof Error ? err.message : String(err)}`,
      });
    } finally {
      setDeletingMediaKeys((prev) => {
        const next = new Set(prev);
        next.delete(key);
        return next;
      });
    }
  };

  const handleDeleteAudioWav = async () => {
    const sourceId = payload?.source?.id;
    if (!sourceId) return;
    const key = 'audio-wav';
    if (deletingMediaKeys.has(key)) return;
    setDeletingMediaKeys((prev) => new Set(prev).add(key));
    setActionMessage(null);
    try {
      const res = await fetch(`/api/media-lab/${sourceId}/audio`, { method: 'DELETE' });
      const json = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!res.ok) {
        setActionMessage({ kind: 'err', text: json.error || 'Could not delete audio file.' });
        return;
      }
      setDeletedAudioWav(true);
      setActionMessage({ kind: 'ok', text: 'Deleted extracted audio WAV from storage.' });
    } catch (err) {
      setActionMessage({
        kind: 'err',
        text: `Delete failed: ${err instanceof Error ? err.message : String(err)}`,
      });
    } finally {
      setDeletingMediaKeys((prev) => {
        const next = new Set(prev);
        next.delete(key);
        return next;
      });
    }
  };

  const galleryItems: GalleryItem[] = useMemo(() => {
    const out: GalleryItem[] = [];
    const seen = new Set<string>();
    const sourceId = payload?.source?.id;
    const deletedSet = new Set(deletedFilenames);
    const savedImageByUrl = new Map<string, SavedMediaItem>();
    for (const sm of savedMedia) {
      if (sm.media_type === 'image') {
        savedImageByUrl.set(sm.url.trim(), sm);
      }
    }

    const pushItem = (item: GalleryItem) => {
      const key = (item.remoteUrl || item.src || '').trim();
      if (!key || seen.has(key) || seen.has(item.src)) return;
      seen.add(key);
      seen.add(item.src);
      out.push(item);
    };

    const basenameOf = (relPath: unknown): string => {
      const s = String(relPath || '').trim();
      if (!s) return '';
      const parts = s.split(/[\\/]/);
      return parts[parts.length - 1] || '';
    };

    // 0. Manually saved images (highest priority for matching remote URLs)
    for (const sm of savedMedia) {
      if (sm.media_type !== 'image') continue;
      if (deletedSet.has(sm.filename)) continue;
      pushItem({
        id: `saved-img-${sm.id}`,
        src: sm.local_url,
        remoteUrl: sm.url,
        label: sm.label || 'Saved Image',
        tagKind: 'page_image',
        isLocal: true,
        atMs: null,
        ocrText: '',
        width: sm.width,
        height: sm.height,
        fileSizeBytes: sm.bytes,
        savedId: sm.id,
        filename: sm.filename,
      });
    }

    // 1. Visual Lab extracted keyframes & local page images (highest priority — include OCR)
    if (sourceId && Array.isArray(payload?.visual?.frames)) {
      payload.visual.frames.forEach((f: VisualFrameRecord) => {
        const isPageImg = f.sample_reason === 'image_source';
        pushItem({
          id: `vf-${f.index}-${f.frame_filename}`,
          src: `/api/visual-lab/${sourceId}/frame/${encodeURIComponent(f.frame_filename)}`,
          remoteUrl: null,
          label: isPageImg ? 'Page Image' : `Video Frame @ ${formatTimestampMs(f.at_ms)}`,
          tagKind: isPageImg ? 'page_image' : 'video_frame',
          isLocal: true,
          atMs: isPageImg ? null : f.at_ms,
          ocrText: f.ocr_text || '',
          width: f.width ?? null,
          height: f.height ?? null,
          fileSizeBytes: null,
        });
      });
    }

    // 2. Universal Media extracted attachments & images (using real DB column names!)
    const um = payload?.universal_media as {
      attachments?: Record<string, unknown>[];
      images?: Record<string, unknown>[];
    } | null;
    const umList = [
      ...(Array.isArray(um?.attachments) ? um!.attachments : []),
      ...(Array.isArray(um?.images) ? um!.images : []),
    ];
    for (let i = 0; i < umList.length; i += 1) {
      const att = umList[i];
      const mt = String(att.media_type || att.mime_type || att.content_type || '').toLowerCase();
      const rawRel = att.local_rel_path || att.filename || att.saved_filename || att.local_filename || '';
      const fname = basenameOf(rawRel);
      const isImg = mt.startsWith('image') || /\.(jpg|jpeg|png|webp|gif|avif|bmp)$/i.test(fname || String(att.source_url || ''));
      if (!isImg) continue;
      const dlState = String(att.download_state || att.status || att.download_status || '').toLowerCase();
      const remote = safeHttpUrl(typeof att.source_url === 'string' ? att.source_url : null);
      const wasDeleted = Boolean(fname && deletedSet.has(fname));
      const matchedSaved = remote ? savedImageByUrl.get(remote) : undefined;
      const localUrl = matchedSaved
        ? matchedSaved.local_url
        : sourceId && fname && !wasDeleted && dlState !== 'failed' && dlState !== 'skipped_large'
          ? `/api/media-lab/${sourceId}/attachment/${encodeURIComponent(fname)}`
          : null;
      const src = localUrl || remote;
      if (!src) continue;
      pushItem({
        id: `um-img-${i}-${fname || src}`,
        src,
        remoteUrl: remote,
        label: String(att.title_or_alt || '').trim() ? String(att.title_or_alt).trim().slice(0, 60) : (localUrl ? 'Page Image' : 'Page Image (Remote)'),
        tagKind: 'page_image',
        isLocal: Boolean(localUrl),
        atMs: null,
        ocrText: '',
        width: matchedSaved?.width ?? (typeof att.width === 'number' ? att.width : null),
        height: matchedSaved?.height ?? (typeof att.height === 'number' ? att.height : null),
        fileSizeBytes:
          matchedSaved?.bytes ??
          (typeof att.file_size_bytes === 'number'
            ? att.file_size_bytes
            : typeof att.bytes === 'number'
              ? att.bytes
              : typeof att.size_bytes === 'number'
                ? att.size_bytes
                : null),
        savedId: matchedSaved?.id ?? null,
        filename: matchedSaved?.filename ?? (localUrl && fname ? fname : null),
      });
    }

    // 3. Stage 1F web.media_refs image fallback (for Reddit galleries, Threads, articles)
    if (Array.isArray(payload?.web?.media_refs)) {
      payload.web.media_refs.forEach((mr, i) => {
        if (mr.type !== 'image') return;
        const remote = safeHttpUrl(mr.url);
        if (!remote) return;
        const matchedSaved = savedImageByUrl.get(remote);
        pushItem({
          id: `web-img-${i}-${remote}`,
          src: matchedSaved ? matchedSaved.local_url : remote,
          remoteUrl: remote,
          label: mr.alt?.trim() ? mr.alt.trim().slice(0, 60) : (matchedSaved ? 'Saved Image' : 'Page Image (Remote)'),
          tagKind: 'page_image',
          isLocal: Boolean(matchedSaved),
          atMs: null,
          ocrText: '',
          width: matchedSaved?.width ?? null,
          height: matchedSaved?.height ?? null,
          fileSizeBytes: matchedSaved?.bytes ?? null,
          savedId: matchedSaved?.id ?? null,
          filename: matchedSaved?.filename ?? null,
        });
      });
    }

    return out;
  }, [payload, savedMedia, deletedFilenames]);

  const videoSources = useMemo(() => {
    const sourceId = payload?.source?.id;
    const deletedSet = new Set(deletedFilenames);
    const savedVideoByUrl = new Map<string, SavedMediaItem>();
    for (const sm of savedMedia) {
      if (sm.media_type === 'video' && !deletedSet.has(sm.filename)) {
        savedVideoByUrl.set(sm.url.trim(), sm);
      }
    }

    const localVideos: {
      src: string;
      label: string;
      bytes: number | null;
      width: number | null;
      height: number | null;
      durationSeconds: number | null;
      provenance: string | null;
      savedId?: string | null;
      filename?: string | null;
      remoteUrl?: string | null;
    }[] = [];
    const seenLocal = new Set<string>();
    const seenSavedUrl = new Set<string>();
    const externalLinks: ExternalMediaLink[] = [];
    const seenExt = new Set<string>();

    const pushExt = (link: ExternalMediaLink) => {
      const safe = safeHttpUrl(link.url);
      if (!safe || seenExt.has(safe)) return;
      // If user already downloaded this video manually, show it embedded in localVideos instead
      if (savedVideoByUrl.has(safe) || seenSavedUrl.has(safe)) return;
      seenExt.add(safe);
      externalLinks.push({ ...link, url: safe });
    };

    const basenameOf = (relPath: unknown): string => {
      const s = String(relPath || '').trim();
      if (!s) return '';
      const parts = s.split(/[\\/]/);
      return parts[parts.length - 1] || '';
    };

    // 0. Manually downloaded videos (embedded inline until deleted)
    for (const sm of savedMedia) {
      if (sm.media_type !== 'video' || deletedSet.has(sm.filename)) continue;
      if (seenLocal.has(sm.local_url)) continue;
      seenLocal.add(sm.local_url);
      seenSavedUrl.add(sm.url.trim());
      localVideos.push({
        src: sm.local_url,
        label: sm.label || sm.filename,
        bytes: sm.bytes,
        width: sm.width,
        height: sm.height,
        durationSeconds: sm.duration_seconds,
        provenance: sm.method,
        savedId: sm.id,
        filename: sm.filename,
        remoteUrl: sm.url,
      });
    }

    const um = payload?.universal_media as {
      attachments?: Record<string, unknown>[];
      video_audio?: Record<string, unknown>[];
    } | null;
    const umList = [
      ...(Array.isArray(um?.attachments) ? um!.attachments : []),
      ...(Array.isArray(um?.video_audio) ? um!.video_audio : []),
    ];

    for (const att of umList) {
      const mt = String(att.media_type || att.mime_type || att.content_type || '').toLowerCase();
      const rawRel = att.local_rel_path || att.filename || att.saved_filename || att.local_filename || '';
      const fname = basenameOf(rawRel);
      const st = String(att.download_state || att.status || att.download_status || '').toLowerCase();
      const isVid =
        mt.startsWith('video') ||
        /\.(mp4|webm|mov|m3u8|mkv)$/i.test(fname || String(att.source_url || ''));
      if (!isVid) continue;
      const remoteUrl = safeHttpUrl(typeof att.source_url === 'string' ? att.source_url : null);
      const wasDeleted = Boolean(fname && deletedSet.has(fname));

      if (sourceId && fname && !wasDeleted && st !== 'skipped_large' && st !== 'failed') {
        const localSrc = `/api/media-lab/${sourceId}/attachment/${encodeURIComponent(fname)}`;
        if (!seenLocal.has(localSrc)) {
          seenLocal.add(localSrc);
          if (remoteUrl) seenSavedUrl.add(remoteUrl);
          localVideos.push({
            src: localSrc,
            label: String(att.title_or_alt || '').trim() || fname,
            bytes:
              typeof att.file_size_bytes === 'number'
                ? att.file_size_bytes
                : typeof att.bytes === 'number'
                  ? att.bytes
                  : typeof att.size_bytes === 'number'
                    ? att.size_bytes
                    : null,
            width: typeof att.width === 'number' ? att.width : null,
            height: typeof att.height === 'number' ? att.height : null,
            durationSeconds: typeof att.duration_seconds === 'number' ? att.duration_seconds : null,
            provenance: typeof att.provenance === 'string' ? att.provenance : null,
            savedId: null,
            filename: fname,
            remoteUrl,
          });
        }
      } else if (remoteUrl) {
        pushExt({
          url: remoteUrl,
          kind: 'video',
          label: String(att.title_or_alt || '').trim() || 'Extracted Video Stream',
          heavy_video: true,
        });
      }
    }

    for (const ext of payload?.external_media_links || []) {
      if (ext.kind === 'audio') continue;
      pushExt(ext);
    }

    if (Array.isArray(payload?.web?.media_refs)) {
      for (const mr of payload.web.media_refs) {
        if (mr.type === 'video' && mr.url) {
          pushExt({
            url: mr.url,
            kind: 'video',
            label: mr.alt?.trim() || 'Extracted Video Stream',
            heavy_video: true,
          });
        }
      }
    }

    const originalSafe = safeHttpUrl(payload?.capture?.original_url);
    const hasVideoCap = Boolean(
      payload?.media?.has_video ||
      payload?.capture?.has_video ||
      (payload?.detected_modalities || []).includes('video')
    );
    if (originalSafe && hasVideoCap && localVideos.length === 0 && externalLinks.length === 0) {
      pushExt({
        url: originalSafe,
        kind: 'original_post',
        label: 'Original Post Video',
        heavy_video: false,
      });
    }

    return { localVideos, externalLinks };
  }, [payload, savedMedia, deletedFilenames]);

  const audioSources = useMemo(() => {
    const sourceId = payload?.source?.id;
    const deletedSet = new Set(deletedFilenames);
    const savedAudioByUrl = new Map<string, SavedMediaItem>();
    for (const sm of savedMedia) {
      if (sm.media_type === 'audio' && !deletedSet.has(sm.filename)) {
        savedAudioByUrl.set(sm.url.trim(), sm);
      }
    }

    const localAudios: {
      src: string;
      label: string;
      bytes: number | null;
      durationSeconds: number | null;
      provenance: string | null;
      savedId?: string | null;
      filename?: string | null;
      remoteUrl?: string | null;
    }[] = [];
    const seenLocal = new Set<string>();
    const seenSavedUrl = new Set<string>();
    const externalAudios: { url: string; label: string }[] = [];
    const seenExt = new Set<string>();

    const pushExt = (url: string | null | undefined, label: string) => {
      const safe = safeHttpUrl(url);
      if (!safe || seenExt.has(safe)) return;
      if (savedAudioByUrl.has(safe) || seenSavedUrl.has(safe)) return;
      seenExt.add(safe);
      externalAudios.push({ url: safe, label });
    };

    const basenameOf = (relPath: unknown): string => {
      const s = String(relPath || '').trim();
      if (!s) return '';
      const parts = s.split(/[\\/]/);
      return parts[parts.length - 1] || '';
    };

    // 0. Manually saved audio items
    for (const sm of savedMedia) {
      if (sm.media_type !== 'audio' || deletedSet.has(sm.filename)) continue;
      if (seenLocal.has(sm.local_url)) continue;
      seenLocal.add(sm.local_url);
      seenSavedUrl.add(sm.url.trim());
      localAudios.push({
        src: sm.local_url,
        label: sm.label || sm.filename,
        bytes: sm.bytes,
        durationSeconds: sm.duration_seconds,
        provenance: sm.method,
        savedId: sm.id,
        filename: sm.filename,
        remoteUrl: sm.url,
      });
    }

    // 1. Universal media audio attachments
    const um = payload?.universal_media as {
      attachments?: Record<string, unknown>[];
      video_audio?: Record<string, unknown>[];
    } | null;
    const umList = [
      ...(Array.isArray(um?.attachments) ? um!.attachments : []),
      ...(Array.isArray(um?.video_audio) ? um!.video_audio : []),
    ];
    for (const att of umList) {
      const mt = String(att.media_type || att.mime_type || att.content_type || '').toLowerCase();
      const rawRel = att.local_rel_path || att.filename || att.saved_filename || att.local_filename || '';
      const fname = basenameOf(rawRel);
      const st = String(att.download_state || att.status || att.download_status || '').toLowerCase();
      const isAud =
        mt.startsWith('audio') ||
        /\.(mp3|wav|m4a|aac|ogg|opus|flac)$/i.test(fname || String(att.source_url || ''));
      if (!isAud) continue;
      const remoteUrl = safeHttpUrl(typeof att.source_url === 'string' ? att.source_url : null);
      const wasDeleted = Boolean(fname && deletedSet.has(fname));

      if (sourceId && fname && !wasDeleted && st !== 'skipped_large' && st !== 'failed') {
        const localSrc = `/api/media-lab/${sourceId}/attachment/${encodeURIComponent(fname)}`;
        if (!seenLocal.has(localSrc)) {
          seenLocal.add(localSrc);
          if (remoteUrl) seenSavedUrl.add(remoteUrl);
          localAudios.push({
            src: localSrc,
            label: String(att.title_or_alt || '').trim() || fname,
            bytes:
              typeof att.file_size_bytes === 'number'
                ? att.file_size_bytes
                : typeof att.bytes === 'number'
                  ? att.bytes
                  : null,
            durationSeconds: typeof att.duration_seconds === 'number' ? att.duration_seconds : null,
            provenance: typeof att.provenance === 'string' ? att.provenance : null,
            savedId: null,
            filename: fname,
            remoteUrl,
          });
        }
      } else if (remoteUrl) {
        pushExt(remoteUrl, String(att.title_or_alt || '').trim() || 'Extracted Audio Track');
      }
    }

    // 2. External audio links
    for (const ext of payload?.external_media_links || []) {
      if (ext.kind === 'audio') {
        pushExt(ext.url, ext.label || 'Extracted Audio Track');
      }
    }

    // 3. web.media_refs audio entries
    if (Array.isArray(payload?.web?.media_refs)) {
      for (const mr of payload.web.media_refs) {
        if (mr.type === 'audio' && mr.url) {
          pushExt(mr.url, mr.alt?.trim() || 'Extracted Audio Track');
        }
      }
    }

    return { localAudios, externalAudios };
  }, [payload, savedMedia, deletedFilenames]);

  const groupedLinks = useMemo(() => {
    const rawLinks = [
      ...(payload?.web?.links || []),
      ...(payload?.repo_doc?.links || []),
    ];
    const q = linkSearch.trim().toLowerCase();
    const seen = new Set<string>();
    const externalRefs: typeof rawLinks = [];
    const socialLinks: typeof rawLinks = [];
    const mediaResourceLinks: typeof rawLinks = [];

    for (const item of rawLinks) {
      const safe = safeHttpUrl(item.url);
      if (!safe || seen.has(safe)) continue;
      seen.add(safe);
      if (q && !safe.toLowerCase().includes(q) && !(item.text || '').toLowerCase().includes(q)) {
        continue;
      }
      const isMediaExt = /\.(mp4|webm|mov|m3u8|mp3|wav|m4a|pdf|zip|jpg|jpeg|png|webp)(\?|$)/i.test(safe);
      if (item.kind === 'social' || /twitter\.com|x\.com|instagram\.com|reddit\.com|tiktok\.com|threads\.net|linkedin\.com|youtube\.com/i.test(safe)) {
        socialLinks.push({ ...item, url: safe });
      } else if (isMediaExt || item.kind === 'repo' || /github\.com|gitlab\.com|arxiv\.org|vimeo\.com/i.test(safe)) {
        mediaResourceLinks.push({ ...item, url: safe });
      } else {
        externalRefs.push({ ...item, url: safe });
      }
    }
    return { externalRefs, socialLinks, mediaResourceLinks, totalCount: externalRefs.length + socialLinks.length + mediaResourceLinks.length };
  }, [payload, linkSearch]);

  // Keyboard lightbox navigation
  useEffect(() => {
    if (lightboxIndex === null || galleryItems.length === 0) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setLightboxIndex(null);
      if (e.key === 'ArrowRight') setLightboxIndex((i) => (i === null ? null : (i + 1) % galleryItems.length));
      if (e.key === 'ArrowLeft') setLightboxIndex((i) => (i === null ? null : (i - 1 + galleryItems.length) % galleryItems.length));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [lightboxIndex, galleryItems.length]);

  if (loading && !payload) {
    return (
      <div className="mx-auto flex max-w-5xl items-center justify-center px-4 py-28 text-sm text-[#847d73]">
        <Loader2 className="mr-2 h-4 w-4 animate-spin text-[#e87a3d]" />
        Loading extracted page...
      </div>
    );
  }

  if (loadError && !payload) {
    return (
      <div className="mx-auto max-w-3xl px-4 py-12">
        <button
          type="button"
          onClick={onBack}
          className="mb-6 inline-flex items-center gap-1.5 text-xs font-medium text-[#b9b2a7] hover:text-[#f4f1ec]"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back to Extractor
        </button>
        <div className="rounded-2xl border border-[#d45a4f]/40 bg-[#1d1b18] p-6">
          <div className="flex items-start gap-3">
            <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-[#d45a4f]" />
            <div>
              <h2 className="text-base font-semibold text-[#f4f1ec]">Could not load page</h2>
              <p className="mt-1 text-xs text-[#b9b2a7]">{loadError}</p>
            </div>
          </div>
        </div>
      </div>
    );
  }

  const cap = payload?.capture;
  const meta = payload?.metadata;
  const web = payload?.web;
  const repoDoc = payload?.repo_doc;
  const media = payload?.media;
  const visual = payload?.visual;
  const understanding = payload?.understanding;
  const source = payload?.source;

  const displayTitle =
    understanding?.headline ||
    meta?.title ||
    web?.title ||
    repoDoc?.title ||
    cap?.title ||
    cap?.original_filename ||
    cap?.original_url ||
    `Page #${captureId}`;

  const domain = extractDomain(
    meta?.canonical_url || meta?.final_url || cap?.original_url,
    cap?.input_kind === 'file' ? 'Uploaded File' : 'Saved Page'
  );
  const originalUrlSafe = safeHttpUrl(cap?.original_url || meta?.canonical_url);
  const faviconUrl = !faviconBroken ? safeHttpUrl(meta?.favicon_url) : null;
  const author = meta?.author || web?.author || repoDoc?.owner_or_author || null;
  const publishedAt = meta?.published_at || web?.published_at || null;
  const modalities = payload?.detected_modalities || cap?.detected_modalities || [];
  const cleanText = web?.clean_text || repoDoc?.clean_text || '';
  const productDetails = web?.structure?.product || null;

  const flowSteps = compute5StepFlow(payload, isRunActive);
  const flowCompletedCleanly =
    !isRunActive && latestRun?.status === 'completed';

  const elapsedLiveMs =
    isRunActive && latestRun?.started_at
      ? Math.max(0, tickNow - (latestRun.started_at < 1e12 ? latestRun.started_at * 1000 : latestRun.started_at))
      : latestRun?.duration_ms || 0;

  const activeStep = flowSteps.find((s) => s.state === 'active') || flowSteps.find((s) => s.state === 'failed') || null;
  const isBlockedPage =
    (meta?.http_status === 401 || meta?.http_status === 403 || latestRun?.status === 'blocked') &&
    (web?.word_count || 0) < 35;

  const audioSrc =
    source?.id && media?.audio_rel_path && !deletedAudioWav
      ? `/api/media-lab/${source.id}/audio`
      : null;

  const ocrFrames = (visual?.frames || []).filter((f) => f.ocr_text && f.ocr_text.trim().length > 0);
  const totalAudioTracksCount =
    (audioSrc ? 1 : 0) + audioSources.localAudios.length + audioSources.externalAudios.length;
  const hasMediaContent =
    videoSources.localVideos.length > 0 ||
    videoSources.externalLinks.length > 0 ||
    galleryItems.length > 0 ||
    totalAudioTracksCount > 0;

  const hasTranscript = Boolean(media?.transcript?.trim());
  const transcriptCount = hasTranscript ? 1 : 0;
  const mediaBadgeCount =
    galleryItems.length +
    videoSources.localVideos.length +
    videoSources.externalLinks.length +
    (totalAudioTracksCount > 0 ? totalAudioTracksCount : hasTranscript ? 1 : 0);

  const tabs: { key: DetailTab; label: string; count?: number; badge?: string }[] = [
    { key: 'overview', label: 'Overview' },
    { key: 'media', label: 'Media', count: mediaBadgeCount + (transcriptCount && !audioSrc ? 0 : 0) },
    { key: 'links', label: 'Links', count: groupedLinks.totalCount },
    { key: 'signals', label: 'Signals', badge: 'OCR & Entities' },
    { key: 'data', label: 'Data', badge: '1A–1I Raw' },
  ];

  const isInRecycleBin = Boolean(cap?.deleted_at);

  return (
    <div className="mx-auto max-w-6xl px-4 py-6 sm:px-6">
      {/* Hero Header */}
      <div className="mb-6 rounded-2xl border border-[#332f29] bg-[#1d1b18] p-5 sm:p-6">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#332f29] bg-[#151412] px-3 py-1.5 text-xs font-medium text-[#b9b2a7] transition hover:border-[#e87a3d]/60 hover:text-[#f4f1ec]"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Back to Extractor
          </button>

          {/* Action Buttons */}
          <div className="flex flex-wrap items-center gap-2">
            {originalUrlSafe && (
              <a
                href={originalUrlSafe}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#332f29] bg-[#151412] px-3 py-1.5 text-xs font-medium text-[#f4f1ec] transition hover:border-[#e87a3d]/60 hover:text-[#e87a3d]"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                Open Original
              </a>
            )}
            <button
              type="button"
              disabled={isRunActive || Boolean(actionBusy)}
              onClick={() => void triggerPipeline(false)}
              className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#332f29] bg-[#151412] px-3 py-1.5 text-xs font-medium text-[#b9b2a7] transition hover:border-[#e87a3d]/60 hover:text-[#f4f1ec] disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${actionBusy === 'rerun' ? 'animate-spin' : ''}`} />
              Re-run
            </button>
            <button
              type="button"
              disabled={isRunActive || Boolean(actionBusy)}
              onClick={() => void triggerPipeline(true)}
              className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#e87a3d]/45 bg-[#e87a3d]/12 px-3 py-1.5 text-xs font-medium text-[#f3a072] transition hover:bg-[#e87a3d]/20 disabled:opacity-50"
            >
              <RotateCcw className={`h-3.5 w-3.5 ${actionBusy === 'force' ? 'animate-spin' : ''}`} />
              Force Refresh
            </button>
            {isInRecycleBin ? (
              <>
                <button
                  type="button"
                  disabled={Boolean(actionBusy)}
                  onClick={() => void handleRestoreFromTrash()}
                  className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#4ea876]/45 bg-[#4ea876]/15 px-3 py-1.5 text-xs font-medium text-[#72c697] transition hover:bg-[#4ea876]/25 disabled:opacity-50"
                >
                  <ArchiveRestore className="h-3.5 w-3.5" />
                  Restore
                </button>
                <button
                  type="button"
                  disabled={Boolean(actionBusy)}
                  onClick={() => setConfirmPermDelete((v) => !v)}
                  className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#d45a4f]/50 bg-[#d45a4f]/15 px-3 py-1.5 text-xs font-medium text-[#ef877d] transition hover:bg-[#d45a4f]/25 disabled:opacity-50"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Delete Forever
                </button>
              </>
            ) : (
              <button
                type="button"
                disabled={Boolean(actionBusy)}
                onClick={() => setConfirmDelete((v) => !v)}
                className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#d45a4f]/40 bg-[#d45a4f]/10 px-3 py-1.5 text-xs font-medium text-[#ef877d] transition hover:bg-[#d45a4f]/20 disabled:opacity-50"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Delete
              </button>
            )}
          </div>
        </div>

        {/* Recycle Bin Banner */}
        {isInRecycleBin && !confirmPermDelete && (
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#d45a4f]/45 bg-[#d45a4f]/10 px-4 py-3 text-xs">
            <div className="flex items-center gap-2 text-[#ef877d]">
              <Trash2 className="h-4 w-4 shrink-0" />
              <span>
                This item is in the <strong className="text-[#f4f1ec]">Recycle Bin</strong> (deleted{' '}
                {formatDateTime(cap?.deleted_at)}). Restore it to keep it active.
              </span>
            </div>
            <button
              type="button"
              onClick={() => void handleRestoreFromTrash()}
              className="rounded-lg border border-[#4ea876]/50 bg-[#151412] px-3 py-1.5 font-medium text-[#72c697] hover:bg-[#4ea876]/15"
            >
              Restore Item
            </button>
          </div>
        )}

        {/* Inline Move-to-Recycle-Bin Confirmation */}
        {confirmDelete && !isInRecycleBin && (
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#d45a4f]/50 bg-[#d45a4f]/10 px-4 py-3 text-xs">
            <span className="font-medium text-[#f4f1ec]">
              Move this captured page to the Recycle Bin? You can restore it before auto-delete.
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setConfirmDelete(false)}
                className="rounded-lg border border-[#332f29] bg-[#151412] px-3 py-1.5 text-xs text-[#b9b2a7] hover:text-[#f4f1ec]"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={actionBusy === 'delete'}
                onClick={() => void handleSoftDelete()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#d45a4f] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#e16b60] disabled:opacity-50"
              >
                {actionBusy === 'delete' && <Loader2 className="h-3 w-3 animate-spin" />}
                Move to Recycle Bin
              </button>
            </div>
          </div>
        )}

        {/* Inline Permanent Delete Confirmation */}
        {confirmPermDelete && isInRecycleBin && (
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#d45a4f]/60 bg-[#d45a4f]/15 px-4 py-3 text-xs">
            <span className="font-medium text-[#f4f1ec]">
              Permanently delete this item and all extracted media files? This cannot be undone.
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setConfirmPermDelete(false)}
                className="rounded-lg border border-[#332f29] bg-[#151412] px-3 py-1.5 text-xs text-[#b9b2a7]"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={actionBusy === 'perm-delete'}
                onClick={() => void handlePermanentDelete()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#d45a4f] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#e16b60] disabled:opacity-50"
              >
                {actionBusy === 'perm-delete' && <Loader2 className="h-3 w-3 animate-spin" />}
                Delete Forever
              </button>
            </div>
          </div>
        )}

        {/* Domain, Author, Published */}
        <div className="mb-2.5 flex flex-wrap items-center gap-2 text-xs text-[#9d9589]">
          <span className="inline-flex items-center gap-1.5 font-medium text-[#d8d1c7]">
            {faviconUrl ? (
              <img
                src={faviconUrl}
                alt=""
                referrerPolicy="no-referrer"
                onError={() => setFaviconBroken(true)}
                className="h-4 w-4 rounded-sm"
              />
            ) : (
              <Globe className="h-4 w-4 text-[#e87a3d]" />
            )}
            {domain}
          </span>
          {author && (
            <>
              <span className="text-[#5b554d]">·</span>
              <span>By {author}</span>
            </>
          )}
          {publishedAt && (
            <>
              <span className="text-[#5b554d]">·</span>
              <span>{publishedAt}</span>
            </>
          )}
          {cap?.created_at && (
            <>
              <span className="text-[#5b554d]">·</span>
              <span>Saved {formatDateTime(cap.created_at)}</span>
            </>
          )}
        </div>

        {/* Title */}
        <h1 className="text-xl font-bold leading-snug tracking-tight text-[#f4f1ec] sm:text-2xl">
          {displayTitle}
        </h1>

        {/* Detected Hybrid Modalities */}
        {modalities.length > 0 && (
          <div className="mt-3.5 flex flex-wrap items-center gap-1.5">
            {modalities.map((mod) => (
              <span
                key={mod}
                className="inline-flex items-center gap-1 rounded-md border border-[#3a342c] bg-[#151412] px-2.5 py-0.5 text-[11px] font-medium text-[#d8d1c7]"
              >
                {MODALITY_LABELS[mod] || mod}
              </span>
            ))}
          </div>
        )}

        {/* Action Feedback */}
        {actionMessage && (
          <div
            role="status"
            className={`mt-4 flex items-center justify-between gap-2 rounded-xl border px-3.5 py-2 text-xs ${
              actionMessage.kind === 'ok'
                ? 'border-[#4ea876]/40 bg-[#4ea876]/10 text-[#72c697]'
                : 'border-[#d45a4f]/40 bg-[#d45a4f]/10 text-[#ef877d]'
            }`}
          >
            <span>{actionMessage.text}</span>
            <button type="button" onClick={() => setActionMessage(null)} className="p-0.5 opacity-75 hover:opacity-100">
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {/* Blocked / Login Wall Helpful Fallback */}
        {isBlockedPage && !showManualPaste && (
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#d9a043]/40 bg-[#d9a043]/10 px-4 py-3 text-xs text-[#e7bb6f]">
            <div className="flex items-start gap-2">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>
                This site blocked automated scraping (HTTP {meta?.http_status || 'protected'}). You can Force Refresh or paste the page text directly.
              </span>
            </div>
            <button
              type="button"
              onClick={() => setShowManualPaste(true)}
              className="shrink-0 rounded-lg border border-[#d9a043]/50 bg-[#151412] px-3 py-1.5 font-medium text-[#f4f1ec] hover:border-[#e87a3d]"
            >
              Paste Content Manually
            </button>
          </div>
        )}

        {showManualPaste && (
          <form onSubmit={(e) => void handleManualPasteSubmit(e)} className="mt-4 space-y-3 rounded-xl border border-[#332f29] bg-[#151412] p-4">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-semibold text-[#f4f1ec]">Paste Page Content</h3>
              <button
                type="button"
                onClick={() => setShowManualPaste(false)}
                className="text-[#847d73] hover:text-[#f4f1ec]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <input
                type="text"
                value={manualTitle}
                onChange={(e) => setManualTitle(e.target.value)}
                placeholder="Optional page title"
                className="rounded-lg border border-[#332f29] bg-[#1d1b18] px-3 py-2 text-xs text-[#f4f1ec] placeholder:text-[#6f685f] outline-none focus:border-[#e87a3d]"
              />
              <input
                type="text"
                value={manualAuthor}
                onChange={(e) => setManualAuthor(e.target.value)}
                placeholder="Optional author or site"
                className="rounded-lg border border-[#332f29] bg-[#1d1b18] px-3 py-2 text-xs text-[#f4f1ec] placeholder:text-[#6f685f] outline-none focus:border-[#e87a3d]"
              />
            </div>
            <textarea
              rows={5}
              value={manualBody}
              onChange={(e) => setManualBody(e.target.value)}
              placeholder="Paste article or post text here..."
              className="w-full rounded-lg border border-[#332f29] bg-[#1d1b18] px-3 py-2 text-xs text-[#f4f1ec] placeholder:text-[#6f685f] outline-none focus:border-[#e87a3d]"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowManualPaste(false)}
                className="rounded-lg border border-[#332f29] px-3 py-1.5 text-xs text-[#b9b2a7]"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={actionBusy === 'manual'}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#e87a3d] px-3.5 py-1.5 text-xs font-semibold text-[#151412] hover:bg-[#f08b53] disabled:opacity-50"
              >
                {actionBusy === 'manual' && <Loader2 className="h-3 w-3 animate-spin" />}
                Save & Summarize
              </button>
            </div>
          </form>
        )}
      </div>

      {/* Live 5-Step Visual Pipeline Flowchart */}
      <section className="mb-6">
        {flowCompletedCleanly && !flowchartExpanded ? (
          <button
            type="button"
            onClick={() => setFlowchartExpanded(true)}
            className="flex w-full items-center justify-between gap-3 rounded-xl border border-[#4ea876]/35 bg-[#4ea876]/10 px-4 py-2.5 text-left transition hover:border-[#4ea876]/60"
          >
            <div className="flex items-center gap-2.5 text-xs">
              <CheckCircle2 className="h-4 w-4 shrink-0 text-[#4ea876]" />
              <span className="font-medium text-[#f4f1ec]">
                Extraction complete
              </span>
              <span className="text-[#8fcfa9] tabular-nums">
                in {formatElapsedMs(latestRun?.duration_ms)}
              </span>
            </div>
            <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[#72c697]">
              Inspect steps
              <ChevronDown className="h-3.5 w-3.5" />
            </span>
          </button>
        ) : (
          <div className="rounded-2xl border border-[#332f29] bg-[#1d1b18] p-4 sm:p-5">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2.5">
                {isRunActive ? (
                  <Loader2 className="h-4 w-4 animate-spin text-[#e87a3d]" />
                ) : latestRun?.status === 'failed' || latestRun?.status === 'blocked' ? (
                  <AlertTriangle className="h-4 w-4 text-[#d45a4f]" />
                ) : (
                  <CheckCircle2 className="h-4 w-4 text-[#4ea876]" />
                )}
                <span className="text-xs font-semibold text-[#f4f1ec]">
                  {isRunActive
                    ? activeStep
                      ? `${activeStep.title}: ${activeStep.caption}`
                      : 'Extracting page content...'
                    : latestRun?.status === 'completed'
                      ? 'All extraction steps completed'
                      : latestRun?.status === 'partial'
                        ? 'Extracted with partial results'
                        : latestRun?.status === 'failed' || latestRun?.status === 'blocked'
                          ? latestRun.last_error || 'Extraction encountered a failure'
                          : 'Extraction pipeline'}
                </span>
              </div>

              <div className="flex items-center gap-3">
                <span className="inline-flex items-center gap-1 font-mono text-xs text-[#9d9589] tabular-nums">
                  <Clock className="h-3.5 w-3.5" />
                  {formatElapsedMs(elapsedLiveMs)}
                </span>
                {flowCompletedCleanly && (
                  <button
                    type="button"
                    onClick={() => setFlowchartExpanded(false)}
                    className="text-[11px] font-medium text-[#847d73] hover:text-[#f4f1ec]"
                  >
                    Collapse
                  </button>
                )}
              </div>
            </div>

            {/* 5-Step Horizontal Flowchart */}
            <div className="grid grid-cols-1 gap-3 md:grid-cols-5 md:gap-2">
              {flowSteps.map((step, idx) => {
                const isLast = idx === flowSteps.length - 1;
                const nodeCls =
                  step.state === 'active'
                    ? 'border-[#e87a3d] bg-[#e87a3d]/15 text-[#f3a072]'
                    : step.state === 'done'
                      ? 'border-[#4ea876]/50 bg-[#4ea876]/12 text-[#72c697]'
                      : step.state === 'failed'
                        ? 'border-[#d45a4f]/60 bg-[#d45a4f]/15 text-[#ef877d]'
                        : step.state === 'skipped'
                          ? 'border-[#2f2b25] bg-[#151412] text-[#736c63]'
                          : 'border-[#332f29] bg-[#151412] text-[#9d9589]';

                return (
                  <div key={step.key} className="relative flex items-start gap-2.5 md:block">
                    {/* Connector line on md+ */}
                    {!isLast && (
                      <div className="hidden md:block absolute left-[calc(50%+16px)] right-[-8px] top-4 h-0.5 bg-[#2d2923] overflow-hidden">
                        <div
                          className={`h-full transition-all duration-500 ${
                            step.state === 'done'
                              ? 'w-full bg-[#4ea876]'
                              : step.state === 'active'
                                ? 'w-1/2 animate-pulse bg-[#e87a3d]'
                                : 'w-0'
                          }`}
                        />
                      </div>
                    )}

                    <div className="relative z-10 flex flex-row items-center gap-3 md:flex-col md:items-center md:text-center">
                      <div
                        className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full border text-xs font-semibold ${nodeCls}`}
                      >
                        {step.state === 'active' ? (
                          <Loader2 className="h-4 w-4 animate-spin" />
                        ) : step.state === 'done' ? (
                          <Check className="h-4 w-4" />
                        ) : step.state === 'failed' ? (
                          <X className="h-4 w-4" />
                        ) : (
                          <span className="tabular-nums">{idx + 1}</span>
                        )}
                      </div>
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-[#f4f1ec]">{step.title}</div>
                        <div className="mt-0.5 line-clamp-2 text-[11px] leading-snug text-[#847d73]">
                          {step.caption}
                        </div>
                        {step.durationMs > 0 && (
                          <div className="mt-0.5 font-mono text-[10px] text-[#6f685f] tabular-nums">
                            {formatElapsedMs(step.durationMs)}
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </section>

      {/* 5 Purpose-Separated Navigation Tabs */}
      <div className="mb-6 flex items-center gap-1.5 overflow-x-auto border-b border-[#2b2722] pb-2">
        {tabs.map((tab) => {
          const active = activeTab === tab.key;
          return (
            <button
              key={tab.key}
              type="button"
              onClick={() => setActiveTab(tab.key)}
              className={`inline-flex shrink-0 items-center gap-2 whitespace-nowrap rounded-lg border px-3 py-2 text-xs font-medium transition ${
                active
                  ? 'border-[#e87a3d] bg-[#e87a3d]/15 text-[#f4f1ec]'
                  : 'border-transparent text-[#9d9589] hover:bg-[#1d1b18] hover:text-[#f4f1ec]'
              }`}
            >
              <span>{tab.label}</span>
              {typeof tab.count === 'number' && tab.count > 0 && (
                <span className="rounded bg-[#151412] px-1.5 py-0.5 font-mono text-[10px] text-[#b9b2a7] tabular-nums">
                  {tab.count}
                </span>
              )}
              {tab.badge && (
                <span className="hidden rounded border border-[#332f29] bg-[#151412] px-1.5 py-0.5 text-[10px] text-[#847d73] sm:inline">
                  {tab.badge}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* TAB 1: OVERVIEW */}
      {activeTab === 'overview' && (
        <div className="space-y-6">
          {/* Summary & Takeaways */}
          <div className="rounded-2xl border border-[#332f29] bg-[#1d1b18] p-5 sm:p-6">
            <div className="mb-3 flex items-center gap-2">
              <Sparkles className="h-4 w-4 text-[#e87a3d]" />
              <h2 className="text-sm font-semibold text-[#f4f1ec]">Summary &amp; Key Takeaways</h2>
            </div>

            {understanding?.brief_summary || understanding?.detailed_summary || meta?.description || web?.excerpt ? (
              <div className="space-y-4">
                {(understanding?.brief_summary || meta?.description || web?.excerpt) && (
                  <p className="text-sm leading-relaxed text-[#e7e2da]">
                    {understanding?.brief_summary || meta?.description || web?.excerpt}
                  </p>
                )}

                {understanding?.detailed_summary &&
                  understanding.detailed_summary !== understanding.brief_summary && (
                    <p className="text-xs leading-relaxed text-[#b9b2a7]">
                      {understanding.detailed_summary}
                    </p>
                  )}

                {understanding?.insights?.key_points && understanding.insights.key_points.length > 0 && (
                  <div className="rounded-xl border border-[#2b2722] bg-[#151412] p-4">
                    <div className="mb-2 text-xs font-semibold text-[#d8d1c7]">Key Points</div>
                    <ul className="space-y-1.5 text-xs leading-relaxed text-[#b9b2a7]">
                      {understanding.insights.key_points.map((pt, i) => (
                        <li key={i} className="flex items-start gap-2">
                          <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-[#e87a3d]" />
                          <span>{pt}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {understanding?.insights?.actionable_items &&
                  understanding.insights.actionable_items.length > 0 && (
                    <div className="rounded-xl border border-[#2b2722] bg-[#151412] p-4">
                      <div className="mb-2 text-xs font-semibold text-[#d8d1c7]">Actionable Takeaways</div>
                      <ul className="space-y-1.5 text-xs leading-relaxed text-[#b9b2a7]">
                        {understanding.insights.actionable_items.map((item, i) => (
                          <li key={i} className="flex items-start gap-2">
                            <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#4ea876]" />
                            <span>{item}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
              </div>
            ) : (
              <p className="text-xs text-[#847d73]">
                {isRunActive
                  ? 'Generating summary as content extraction finishes...'
                  : 'No summary has been synthesized yet.'}
              </p>
            )}

            {/* Topics & Keywords */}
            {((understanding?.topics?.length || 0) > 0 || (understanding?.keywords?.length || 0) > 0) && (
              <div className="mt-5 border-t border-[#2b2722] pt-4">
                <div className="mb-2 flex items-center gap-1.5 text-xs font-medium text-[#847d73]">
                  <Tag className="h-3.5 w-3.5" />
                  Topics &amp; Keywords
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {(understanding?.topics || []).map((t) => (
                    <span
                      key={`topic-${t.topic}`}
                      className="rounded-md border border-[#e87a3d]/35 bg-[#e87a3d]/10 px-2 py-0.5 text-[11px] font-medium text-[#f3a072]"
                    >
                      {t.topic}
                    </span>
                  ))}
                  {(understanding?.keywords || []).slice(0, 14).map((kw) => (
                    <span
                      key={`kw-${kw.term}`}
                      className="rounded-md border border-[#332f29] bg-[#151412] px-2 py-0.5 text-[11px] text-[#b9b2a7]"
                    >
                      {kw.term}
                    </span>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Product Details Card (when ecommerce product detected) */}
          {productDetails && (productDetails.title || productDetails.price || productDetails.rating) && (
            <div className="rounded-2xl border border-[#d9a043]/35 bg-[#1d1b18] p-5 sm:p-6">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <ShoppingBag className="h-4 w-4 text-[#d9a043]" />
                  <h2 className="text-sm font-semibold text-[#f4f1ec]">Product Snapshot</h2>
                </div>
                {productDetails.price && (
                  <span className="rounded-lg border border-[#4ea876]/40 bg-[#4ea876]/10 px-2.5 py-1 font-mono text-sm font-bold text-[#72c697]">
                    {productDetails.currency ? `${productDetails.currency} ` : ''}
                    {productDetails.price}
                  </span>
                )}
              </div>
              <div className="grid grid-cols-1 gap-3 text-xs sm:grid-cols-3">
                {productDetails.brand_or_author && (
                  <div>
                    <span className="text-[#847d73]">Brand: </span>
                    <span className="text-[#f4f1ec]">{productDetails.brand_or_author}</span>
                  </div>
                )}
                {productDetails.rating != null && (
                  <div>
                    <span className="text-[#847d73]">Rating: </span>
                    <span className="text-[#f4f1ec] tabular-nums">
                      {productDetails.rating} / 5
                      {productDetails.review_count ? ` (${productDetails.review_count.toLocaleString()} reviews)` : ''}
                    </span>
                  </div>
                )}
                {productDetails.availability && (
                  <div>
                    <span className="text-[#847d73]">Availability: </span>
                    <span className="text-[#f4f1ec]">{productDetails.availability}</span>
                  </div>
                )}
              </div>
              {productDetails.bullet_points && productDetails.bullet_points.length > 0 && (
                <ul className="mt-3 space-y-1 text-xs text-[#b9b2a7]">
                  {productDetails.bullet_points.slice(0, 5).map((bp, idx) => (
                    <li key={idx} className="flex items-start gap-2">
                      <span className="mt-1.5 h-1 w-1 shrink-0 rounded-full bg-[#d9a043]" />
                      <span>{bp}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {/* Quick Media Preview Strip */}
          {hasMediaContent && (
            <div className="rounded-2xl border border-[#332f29] bg-[#1d1b18] p-5">
              <div className="mb-3 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <ImageIcon className="h-4 w-4 text-[#6ba4e8]" />
                  <h2 className="text-sm font-semibold text-[#f4f1ec]">Captured Media Preview</h2>
                </div>
                <button
                  type="button"
                  onClick={() => setActiveTab('media')}
                  className="text-xs font-medium text-[#e87a3d] hover:underline"
                >
                  View all media &rarr;
                </button>
              </div>
              {galleryItems.length > 0 ? (
                <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                  {galleryItems.slice(0, 4).map((item, idx) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setLightboxIndex(idx)}
                      className="group relative aspect-video overflow-hidden rounded-xl border border-[#332f29] bg-[#151412] text-left"
                    >
                      <img
                        src={item.src}
                        alt={item.label}
                        className="h-full w-full object-cover transition group-hover:scale-105"
                      />
                      <span className="absolute bottom-1.5 left-1.5 rounded bg-black/75 px-1.5 py-0.5 text-[10px] font-medium text-white">
                        {item.label}
                      </span>
                    </button>
                  ))}
                </div>
              ) : (
                <div className="flex flex-wrap items-center gap-3 text-xs text-[#b9b2a7]">
                  {videoSources.externalLinks.length > 0 && (
                    <span className="inline-flex items-center gap-1.5">
                      <Film className="h-3.5 w-3.5 text-[#4ea876]" />
                      {videoSources.externalLinks.length} external video link{videoSources.externalLinks.length === 1 ? '' : 's'}
                    </span>
                  )}
                  {audioSrc && (
                    <span className="inline-flex items-center gap-1.5">
                      <Headphones className="h-3.5 w-3.5 text-[#4ea876]" />
                      Audio track extracted
                    </span>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Clean Reading View */}
          <div className="rounded-2xl border border-[#332f29] bg-[#1d1b18] p-5 sm:p-6">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <FileText className="h-4 w-4 text-[#b9b2a7]" />
                <h2 className="text-sm font-semibold text-[#f4f1ec]">Clean Reading View</h2>
              </div>
              {cleanText && (
                <div className="flex items-center gap-2 text-xs text-[#847d73]">
                  <span className="tabular-nums">
                    {(web?.word_count || repoDoc?.word_count || 0).toLocaleString()} words
                  </span>
                  {(web?.reading_time_min || repoDoc?.reading_time_min) ? (
                    <span>· {web?.reading_time_min || repoDoc?.reading_time_min} min read</span>
                  ) : null}
                  <button
                    type="button"
                    onClick={() => copyText('clean-text', cleanText)}
                    className="ml-2 inline-flex items-center gap-1 rounded-md border border-[#332f29] bg-[#151412] px-2 py-1 text-[11px] text-[#b9b2a7] hover:text-[#f4f1ec]"
                  >
                    {copiedKey === 'clean-text' ? <Check className="h-3 w-3 text-[#4ea876]" /> : <Copy className="h-3 w-3" />}
                    {copiedKey === 'clean-text' ? 'Copied' : 'Copy'}
                  </button>
                </div>
              )}
            </div>

            {cleanText ? (
              <div className="max-w-3xl whitespace-pre-wrap text-sm leading-7 text-[#e0dad0]">
                {cleanText}
              </div>
            ) : (
              <p className="text-xs text-[#847d73]">
                No readable body text extracted for this item. Check the Media or Data tabs for available content and diagnostics.
              </p>
            )}

            {/* Social Comments if extracted (e.g. Reddit) */}
            {web?.social_meta?.comments && web.social_meta.comments.length > 0 && (
              <div className="mt-6 border-t border-[#2b2722] pt-5">
                <div className="mb-3 flex items-center gap-2 text-xs font-semibold text-[#d8d1c7]">
                  <MessageSquare className="h-3.5 w-3.5 text-[#e87a3d]" />
                  Top Discussion Comments ({web.social_meta.comments.length})
                </div>
                <div className="space-y-2.5">
                  {web.social_meta.comments.slice(0, 8).map((c, i) => (
                    <div key={i} className="rounded-xl border border-[#2b2722] bg-[#151412] p-3 text-xs">
                      <div className="mb-1 flex items-center justify-between text-[11px] text-[#847d73]">
                        <span className="font-medium text-[#b9b2a7]">{c.author || 'Commenter'}</span>
                        {c.score != null && <span className="font-mono tabular-nums">{c.score} pts</span>}
                      </div>
                      <p className="whitespace-pre-wrap leading-relaxed text-[#d8d1c7]">{c.body}</p>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 2: MEDIA */}
      {activeTab === 'media' && (() => {
        const totalVideosCount = videoSources.localVideos.length + videoSources.externalLinks.length;
        const transcriptWords = (media?.transcript || '').trim()
          ? (media!.transcript!.trim().split(/\s+/).filter(Boolean).length)
          : 0;
        const transcriptSegCount = Array.isArray(media?.segments) ? media!.segments.length : 0;
        const ocrWordsCount = galleryItems.reduce((sum, g) => {
          const w = g.ocrText.trim();
          return sum + (w ? w.split(/\s+/).filter(Boolean).length : 0);
        }, 0);
        const pageImagesCount = galleryItems.filter((g) => g.tagKind === 'page_image').length;
        const videoFramesCount = galleryItems.filter((g) => g.tagKind === 'video_frame').length;
        const withOcrCount = galleryItems.filter((g) => g.ocrText.trim().length > 0).length;
        const filteredGallery = galleryItems.filter((item) => {
          if (galleryFilter === 'page_image') return item.tagKind === 'page_image';
          if (galleryFilter === 'video_frame') return item.tagKind === 'video_frame';
          if (galleryFilter === 'ocr') return item.ocrText.trim().length > 0;
          return true;
        });

        const downloadTextFile = (filename: string, content: string, mime = 'text/plain;charset=utf-8') => {
          try {
            const blob = new Blob([content], { type: mime });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = filename;
            document.body.appendChild(a);
            a.click();
            a.remove();
            URL.revokeObjectURL(url);
          } catch {
            // ignore download failure
          }
        };

        const toSrtTime = (ms: number): string => {
          const safe = Math.max(0, Math.floor(ms));
          const h = String(Math.floor(safe / 3600000)).padStart(2, '0');
          const m = String(Math.floor((safe % 3600000) / 60000)).padStart(2, '0');
          const s = String(Math.floor((safe % 60000) / 1000)).padStart(2, '0');
          const rem = String(safe % 1000).padStart(3, '0');
          return `${h}:${m}:${s},${rem}`;
        };

        const handleDownloadSrt = () => {
          const segs = media?.segments || [];
          if (segs.length === 0) return;
          const srt = segs
            .map(([startMs, endMs, text], idx) => `${idx + 1}\n${toSrtTime(startMs)} --> ${toSrtTime(Math.max(endMs, startMs + 1000))}\n${text}\n`)
            .join('\n');
          downloadTextFile(`capture-${captureId}-transcript.srt`, srt, 'text/plain;charset=utf-8');
        };

        const filteredSegments = (media?.segments || []).filter(([, , txt]) =>
          !transcriptQuery.trim()
            ? true
            : String(txt || '').toLowerCase().includes(transcriptQuery.trim().toLowerCase())
        );

        const showVideos = mediaSubTab === 'all' || mediaSubTab === 'videos';
        const showAudio = mediaSubTab === 'all' || mediaSubTab === 'audio';
        const showImages = mediaSubTab === 'all' || mediaSubTab === 'images';

        return (
          <div className="space-y-5">
            {/* Media Summary Strip */}
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              <div className="rounded-xl border border-[#332f29] bg-[#1d1b18] px-4 py-3">
                <div className="text-[10px] font-semibold uppercase tracking-wider text-[#847d73]">Videos</div>
                <div className="mt-1 flex items-baseline gap-2">
                  <span className="font-mono text-xl font-bold text-[#f4f1ec] tabular-nums">{totalVideosCount}</span>
                  <span className="text-[11px] text-[#847d73]">
                    {videoSources.localVideos.length > 0 ? `${videoSources.localVideos.length} local` : 'stream / link'}
                  </span>
                </div>
              </div>
              <div className="rounded-xl border border-[#332f29] bg-[#1d1b18] px-4 py-3">
                <div className="text-[10px] font-semibold uppercase tracking-wider text-[#847d73]">Transcript</div>
                <div className="mt-1 flex items-baseline gap-2">
                  <span className="font-mono text-xl font-bold text-[#f4f1ec] tabular-nums">{transcriptWords}</span>
                  <span className="text-[11px] text-[#847d73]">
                    words{transcriptSegCount > 0 ? ` · ${transcriptSegCount} seg` : ''}
                  </span>
                </div>
              </div>
              <div className="rounded-xl border border-[#332f29] bg-[#1d1b18] px-4 py-3">
                <div className="text-[10px] font-semibold uppercase tracking-wider text-[#847d73]">Images &amp; Frames</div>
                <div className="mt-1 flex items-baseline gap-2">
                  <span className="font-mono text-xl font-bold text-[#f4f1ec] tabular-nums">{galleryItems.length}</span>
                  <span className="text-[11px] text-[#847d73]">
                    {pageImagesCount} img · {videoFramesCount} kf
                  </span>
                </div>
              </div>
              <div className="rounded-xl border border-[#332f29] bg-[#1d1b18] px-4 py-3">
                <div className="text-[10px] font-semibold uppercase tracking-wider text-[#847d73]">On-Screen OCR</div>
                <div className="mt-1 flex items-baseline gap-2">
                  <span className="font-mono text-xl font-bold text-[#f4f1ec] tabular-nums">{ocrWordsCount}</span>
                  <span className="text-[11px] text-[#847d73]">
                    words ({withOcrCount} items)
                  </span>
                </div>
              </div>
            </div>

            {/* Media Sub-Section Filter Pills */}
            <div className="flex flex-wrap items-center gap-2">
              {([
                { id: 'all', label: 'All Media' },
                { id: 'videos', label: `Videos (${totalVideosCount})` },
                { id: 'audio', label: `Audio & Transcript${hasTranscript ? ` (${transcriptWords}w)` : ''}` },
                { id: 'images', label: `Images & Frames (${galleryItems.length})` },
              ] as const).map((sub) => (
                <button
                  key={sub.id}
                  type="button"
                  onClick={() => setMediaSubTab(sub.id)}
                  className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition ${
                    mediaSubTab === sub.id
                      ? 'border-[#e87a3d] bg-[#e87a3d]/15 text-[#f3a072]'
                      : 'border-[#332f29] bg-[#1d1b18] text-[#b9b2a7] hover:border-[#4b443b] hover:text-[#f4f1ec]'
                  }`}
                >
                  {sub.label}
                </button>
              ))}
            </div>

            {/* Videos (manual per-item Download, inline embed, Open Externally & Delete) */}
            {showVideos && (
              <div className="rounded-2xl border border-[#332f29] bg-[#1d1b18] p-5 sm:p-6">
                <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Film className="h-4 w-4 text-[#4ea876]" />
                    <h2 className="text-sm font-semibold text-[#f4f1ec]">Videos</h2>
                    {totalVideosCount > 0 && (
                      <span className="rounded border border-[#332f29] bg-[#151412] px-1.5 py-0.5 font-mono text-[10px] text-[#b9b2a7] tabular-nums">
                        {totalVideosCount}
                      </span>
                    )}
                    {videoSources.localVideos.length > 0 && (
                      <span className="rounded border border-[#4ea876]/35 bg-[#4ea876]/10 px-1.5 py-0.5 font-mono text-[10px] text-[#72c697] tabular-nums">
                        {videoSources.localVideos.length} saved
                      </span>
                    )}
                  </div>
                  {media?.duration_seconds != null && (
                    <span className="font-mono text-xs text-[#847d73] tabular-nums">
                      Duration: {formatDurationSeconds(media.duration_seconds)}
                      {media.width && media.height ? ` · ${media.width}×${media.height}` : ''}
                    </span>
                  )}
                </div>

                {videoSources.localVideos.length > 0 && (
                  <div className="mb-4 grid grid-cols-1 gap-4 lg:grid-cols-2">
                    {videoSources.localVideos.map((vid) => {
                      const delKey = vid.savedId ? `saved:${vid.savedId}` : vid.filename ? `att:${vid.filename}` : '';
                      const isDeleting = Boolean(delKey && deletingMediaKeys.has(delKey));
                      const extUrlSafe = safeHttpUrl(vid.remoteUrl);
                      return (
                        <div key={vid.src} className="overflow-hidden rounded-xl border border-[#332f29] bg-[#151412]">
                          <video
                            controls
                            preload="metadata"
                            poster={safeHttpUrl(meta?.thumbnail_url) || undefined}
                            src={vid.src}
                            className="max-h-96 w-full bg-black"
                          />
                          <div className="flex flex-col gap-2.5 border-t border-[#26221d] px-3.5 py-3 text-[11px] text-[#847d73]">
                            <div className="min-w-0">
                              <div className="truncate text-xs font-medium text-[#f4f1ec]">{vid.label}</div>
                              <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-[10px] text-[#847d73]">
                                <span className="text-[#4ea876]">Saved in Storage</span>
                                {vid.width && vid.height && <span>{vid.width}×{vid.height}</span>}
                                {vid.durationSeconds != null && <span>{formatDurationSeconds(vid.durationSeconds)}</span>}
                                {vid.bytes != null && <span>{formatBytes(vid.bytes)}</span>}
                              </div>
                            </div>
                            <div className="flex flex-wrap items-center gap-2">
                              <a
                                href={vid.src}
                                download
                                className="inline-flex items-center gap-1 rounded-md border border-[#332f29] bg-[#1d1b18] px-2.5 py-1.5 text-[11px] font-medium text-[#b9b2a7] hover:text-[#f4f1ec]"
                              >
                                <Download className="h-3 w-3" />
                                Save to Device
                              </a>
                              {extUrlSafe && (
                                <a
                                  href={extUrlSafe}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex items-center gap-1 rounded-md border border-[#332f29] bg-[#1d1b18] px-2.5 py-1.5 text-[11px] font-medium text-[#b9b2a7] hover:text-[#f4f1ec]"
                                >
                                  <ExternalLink className="h-3 w-3" />
                                  Open Externally
                                </a>
                              )}
                              {(vid.savedId || vid.filename) && (
                                <button
                                  type="button"
                                  disabled={isDeleting}
                                  onClick={() =>
                                    vid.savedId
                                      ? void handleDeleteSavedItem({ id: vid.savedId, label: vid.label, media_type: 'video' })
                                      : vid.filename
                                        ? void handleDeleteAttachment(vid.filename, vid.label)
                                        : undefined
                                  }
                                  className="ml-auto inline-flex items-center gap-1 rounded-md border border-[#d45a4f]/40 bg-[#d45a4f]/10 px-2.5 py-1.5 text-[11px] font-medium text-[#ef877d] transition hover:bg-[#d45a4f]/20 disabled:opacity-50"
                                >
                                  {isDeleting ? <Loader2 className="h-3 w-3 animate-spin" /> : <Trash2 className="h-3 w-3" />}
                                  Delete
                                </button>
                              )}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                {videoSources.externalLinks.length > 0 ? (
                  <div className="space-y-2.5">
                    {videoSources.externalLinks.map((ext, i) => {
                      const safeUrl = safeHttpUrl(ext.url);
                      if (!safeUrl) return null;
                      const dlKey = `video:${safeUrl}`;
                      const isDownloading = downloadingMediaKeys.has(dlKey);
                      const itemErr = mediaItemErrors[dlKey];
                      return (
                        <div
                          key={`${safeUrl}-${i}`}
                          className="flex flex-col gap-3 rounded-xl border border-[#332f29] bg-[#151412] p-4"
                        >
                          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="text-xs font-semibold text-[#f4f1ec]">{ext.label}</span>
                                <span className="rounded border border-[#d9a043]/40 bg-[#d9a043]/10 px-1.5 py-0.5 text-[10px] font-medium text-[#e7bb6f]">
                                  Not Downloaded
                                </span>
                              </div>
                              <p className="mt-1 truncate font-mono text-[11px] text-[#847d73]">{safeUrl}</p>
                            </div>
                            <div className="flex shrink-0 flex-wrap items-center gap-2">
                              {source?.id && (
                                <button
                                  type="button"
                                  disabled={isDownloading}
                                  onClick={() => void handleManualDownload(safeUrl, 'video', ext.label)}
                                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#e87a3d] px-3.5 py-2 text-xs font-semibold text-[#151412] transition hover:bg-[#f08b53] disabled:opacity-60"
                                >
                                  {isDownloading ? (
                                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                  ) : (
                                    <Download className="h-3.5 w-3.5" />
                                  )}
                                  {isDownloading ? 'Downloading...' : 'Download'}
                                </button>
                              )}
                              <a
                                href={safeUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1.5 rounded-lg border border-[#332f29] bg-[#1d1b18] px-3 py-2 text-xs font-medium text-[#f4f1ec] transition hover:border-[#e87a3d]/60"
                              >
                                <ExternalLink className="h-3.5 w-3.5" />
                                Open Externally
                              </a>
                              <button
                                type="button"
                                onClick={() => copyText(`vid-${i}`, safeUrl)}
                                title="Copy URL"
                                className="inline-flex items-center justify-center rounded-lg border border-[#332f29] bg-[#1d1b18] p-2 text-[#b9b2a7] hover:text-[#f4f1ec]"
                              >
                                {copiedKey === `vid-${i}` ? <Check className="h-3.5 w-3.5 text-[#4ea876]" /> : <Copy className="h-3.5 w-3.5" />}
                              </button>
                            </div>
                          </div>
                          {itemErr && (
                            <p className="rounded-lg border border-[#d45a4f]/35 bg-[#d45a4f]/10 px-3 py-1.5 text-[11px] text-[#ef877d]">
                              {itemErr}
                            </p>
                          )}
                        </div>
                      );
                    })}
                  </div>
                ) : videoSources.localVideos.length === 0 ? (
                  <p className="text-xs text-[#847d73]">No video streams found on this page.</p>
                ) : null}
              </div>
            )}

            {/* Audio & Full Speech Transcript */}
            {showAudio && (
              <div className="rounded-2xl border border-[#332f29] bg-[#1d1b18] p-5 sm:p-6">
                <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <Headphones className="h-4 w-4 text-[#4ea876]" />
                    <h2 className="text-sm font-semibold text-[#f4f1ec]">Audio &amp; Speech Transcript</h2>
                    {media?.language && (
                      <span className="rounded border border-[#332f29] bg-[#151412] px-2 py-0.5 font-mono text-[10px] text-[#b9b2a7]">
                        {media.language}
                      </span>
                    )}
                    {media?.asr_model && (
                      <span className="rounded border border-[#332f29] bg-[#151412] px-2 py-0.5 font-mono text-[10px] text-[#847d73]">
                        {media.asr_model}
                      </span>
                    )}
                    {hasTranscript && (
                      <span className="rounded border border-[#4ea876]/35 bg-[#4ea876]/10 px-2 py-0.5 font-mono text-[10px] text-[#72c697] tabular-nums">
                        {transcriptWords} words
                      </span>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    {source?.id && (
                      <button
                        type="button"
                        disabled={transcribingAudio}
                        onClick={() => void handleTranscribeAudio()}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-[#4ea876]/45 bg-[#4ea876]/12 px-2.5 py-1.5 text-[11px] font-medium text-[#72c697] transition hover:bg-[#4ea876]/20 disabled:opacity-50"
                      >
                        {transcribingAudio ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <RefreshCw className="h-3.5 w-3.5" />
                        )}
                        {transcribingAudio ? 'Transcribing...' : hasTranscript ? 'Re-transcribe' : 'Transcribe Audio'}
                      </button>
                    )}
                    {source?.id && (
                      <button
                        type="button"
                        onClick={() => {
                          setDraftTranscript(media?.transcript || '');
                          setEditingTranscript((v) => !v);
                        }}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-[#332f29] bg-[#151412] px-2.5 py-1.5 text-[11px] font-medium text-[#b9b2a7] hover:border-[#e87a3d]/60 hover:text-[#f4f1ec]"
                      >
                        <Edit3 className="h-3.5 w-3.5" />
                        {editingTranscript ? 'Cancel Edit' : hasTranscript ? 'Edit' : 'Paste Transcript'}
                      </button>
                    )}
                    {media?.transcript && (
                      <>
                        <button
                          type="button"
                          onClick={() => copyText('media-transcript', media.transcript || '')}
                          className="inline-flex items-center gap-1 rounded-lg border border-[#332f29] bg-[#151412] px-2.5 py-1.5 text-[11px] text-[#b9b2a7] hover:text-[#f4f1ec]"
                        >
                          {copiedKey === 'media-transcript' ? <Check className="h-3 w-3 text-[#4ea876]" /> : <Copy className="h-3 w-3" />}
                          {copiedKey === 'media-transcript' ? 'Copied' : 'Copy'}
                        </button>
                        <button
                          type="button"
                          onClick={() => downloadTextFile(`capture-${captureId}-transcript.txt`, media.transcript || '')}
                          className="inline-flex items-center gap-1 rounded-lg border border-[#332f29] bg-[#151412] px-2.5 py-1.5 text-[11px] text-[#b9b2a7] hover:text-[#f4f1ec]"
                        >
                          <Download className="h-3 w-3" />
                          .txt
                        </button>
                      </>
                    )}
                    {transcriptSegCount > 0 && (
                      <button
                        type="button"
                        onClick={handleDownloadSrt}
                        className="inline-flex items-center gap-1 rounded-lg border border-[#332f29] bg-[#151412] px-2.5 py-1.5 text-[11px] text-[#b9b2a7] hover:text-[#f4f1ec]"
                      >
                        <Download className="h-3 w-3" />
                        .srt
                      </button>
                    )}
                  </div>
                </div>

                {/* Pipeline-extracted Audio WAV (auto-extracted for transcription; user can delete anytime) */}
                {audioSrc && (
                  <div className="mb-3 rounded-xl border border-[#2b2722] bg-[#151412] p-3.5">
                    <audio controls preload="metadata" src={audioSrc} className="w-full" />
                    <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[10px] text-[#847d73]">
                      <span className="font-mono">
                        <span className="text-[#4ea876]">Extracted Audio Track</span> · 16kHz mono WAV
                        {media?.audio_size_bytes != null ? ` · ${formatBytes(media.audio_size_bytes)}` : ''}
                      </span>
                      <div className="flex items-center gap-2">
                        <a
                          href={audioSrc}
                          download={`capture-${captureId}-audio.wav`}
                          className="inline-flex items-center gap-1 rounded-md border border-[#332f29] bg-[#1d1b18] px-2 py-1 text-[11px] text-[#b9b2a7] hover:text-[#f4f1ec]"
                        >
                          <Download className="h-3 w-3" />
                          Save to Device
                        </a>
                        <button
                          type="button"
                          disabled={deletingMediaKeys.has('audio-wav')}
                          onClick={() => void handleDeleteAudioWav()}
                          className="inline-flex items-center gap-1 rounded-md border border-[#d45a4f]/40 bg-[#d45a4f]/10 px-2 py-1 text-[11px] text-[#ef877d] hover:bg-[#d45a4f]/20 disabled:opacity-50"
                        >
                          {deletingMediaKeys.has('audio-wav') ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : (
                            <Trash2 className="h-3 w-3" />
                          )}
                          Delete
                        </button>
                      </div>
                    </div>
                  </div>
                )}

                {/* Saved / Manually Downloaded Audio Tracks (embedded inline until deleted) */}
                {audioSources.localAudios.length > 0 && (
                  <div className="mb-3 space-y-2.5">
                    {audioSources.localAudios.map((aud) => {
                      const delKey = aud.savedId ? `saved:${aud.savedId}` : aud.filename ? `att:${aud.filename}` : '';
                      const isDeleting = Boolean(delKey && deletingMediaKeys.has(delKey));
                      const extSafe = safeHttpUrl(aud.remoteUrl);
                      return (
                        <div key={aud.src} className="rounded-xl border border-[#332f29] bg-[#151412] p-3.5">
                          <div className="mb-2 flex items-center justify-between gap-2 text-xs">
                            <span className="truncate font-medium text-[#f4f1ec]">{aud.label}</span>
                            <span className="shrink-0 font-mono text-[10px] text-[#4ea876]">
                              Saved in Storage
                              {aud.durationSeconds != null ? ` · ${formatDurationSeconds(aud.durationSeconds)}` : ''}
                              {aud.bytes != null ? ` · ${formatBytes(aud.bytes)}` : ''}
                            </span>
                          </div>
                          <audio controls preload="metadata" src={aud.src} className="w-full" />
                          <div className="mt-2 flex flex-wrap items-center gap-2">
                            <a
                              href={aud.src}
                              download
                              className="inline-flex items-center gap-1 rounded-md border border-[#332f29] bg-[#1d1b18] px-2.5 py-1 text-[11px] text-[#b9b2a7] hover:text-[#f4f1ec]"
                            >
                              <Download className="h-3 w-3" />
                              Save to Device
                            </a>
                            {extSafe && (
                              <a
                                href={extSafe}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 rounded-md border border-[#332f29] bg-[#1d1b18] px-2.5 py-1 text-[11px] text-[#b9b2a7] hover:text-[#f4f1ec]"
                              >
                                <ExternalLink className="h-3 w-3" />
                                Open Externally
                              </a>
                            )}
                            {(aud.savedId || aud.filename) && (
                              <button
                                type="button"
                                disabled={isDeleting}
                                onClick={() =>
                                  aud.savedId
                                    ? void handleDeleteSavedItem({ id: aud.savedId, label: aud.label, media_type: 'audio' })
                                    : aud.filename
                                      ? void handleDeleteAttachment(aud.filename, aud.label)
                                      : undefined
                                }
                                className="ml-auto inline-flex items-center gap-1 rounded-md border border-[#d45a4f]/40 bg-[#d45a4f]/10 px-2.5 py-1 text-[11px] text-[#ef877d] hover:bg-[#d45a4f]/20 disabled:opacity-50"
                              >
                                {isDeleting ? <Loader2 className="h-3 w-3 animate-spin" /> : <Trash2 className="h-3 w-3" />}
                                Delete
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                {/* Discovered Remote Audio Tracks (manual per-item Download & Open Externally) */}
                {audioSources.externalAudios.length > 0 && (
                  <div className="mb-4 space-y-2">
                    {audioSources.externalAudios.map((aud, i) => {
                      const dlKey = `audio:${aud.url}`;
                      const isDownloading = downloadingMediaKeys.has(dlKey);
                      const itemErr = mediaItemErrors[dlKey];
                      return (
                        <div key={`${aud.url}-${i}`} className="flex flex-col gap-2.5 rounded-xl border border-[#332f29] bg-[#151412] p-3.5">
                          <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="truncate text-xs font-semibold text-[#f4f1ec]">{aud.label}</span>
                                <span className="rounded border border-[#d9a043]/40 bg-[#d9a043]/10 px-1.5 py-0.5 text-[10px] font-medium text-[#e7bb6f]">
                                  Not Downloaded
                                </span>
                              </div>
                              <p className="mt-0.5 truncate font-mono text-[11px] text-[#847d73]">{aud.url}</p>
                            </div>
                            <div className="flex shrink-0 flex-wrap items-center gap-2">
                              {source?.id && (
                                <button
                                  type="button"
                                  disabled={isDownloading}
                                  onClick={() => void handleManualDownload(aud.url, 'audio', aud.label)}
                                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#e87a3d] px-3 py-1.5 text-xs font-semibold text-[#151412] transition hover:bg-[#f08b53] disabled:opacity-60"
                                >
                                  {isDownloading ? (
                                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                  ) : (
                                    <Download className="h-3.5 w-3.5" />
                                  )}
                                  {isDownloading ? 'Downloading...' : 'Download'}
                                </button>
                              )}
                              <a
                                href={aud.url}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1.5 rounded-lg border border-[#332f29] bg-[#1d1b18] px-3 py-1.5 text-xs font-medium text-[#f4f1ec] hover:border-[#e87a3d]/60"
                              >
                                <ExternalLink className="h-3.5 w-3.5" />
                                Open Externally
                              </a>
                              <button
                                type="button"
                                onClick={() => copyText(`aud-${i}`, aud.url)}
                                title="Copy URL"
                                className="inline-flex items-center justify-center rounded-lg border border-[#332f29] bg-[#1d1b18] p-1.5 text-[#b9b2a7] hover:text-[#f4f1ec]"
                              >
                                {copiedKey === `aud-${i}` ? <Check className="h-3.5 w-3.5 text-[#4ea876]" /> : <Copy className="h-3.5 w-3.5" />}
                              </button>
                            </div>
                          </div>
                          {itemErr && (
                            <p className="rounded-lg border border-[#d45a4f]/35 bg-[#d45a4f]/10 px-3 py-1.5 text-[11px] text-[#ef877d]">
                              {itemErr}
                            </p>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}

                {!audioSrc && audioSources.localAudios.length === 0 && audioSources.externalAudios.length === 0 && (
                  <div className="mb-4 rounded-xl border border-[#2b2722] bg-[#151412] px-3.5 py-2.5 text-[11px] text-[#847d73]">
                    No standalone audio file stored yet. You can still view subtitles, run &ldquo;Transcribe Audio&rdquo;, or paste a transcript below.
                  </div>
                )}

                {editingTranscript ? (
                  <div className="space-y-3 rounded-xl border border-[#332f29] bg-[#151412] p-4">
                    <textarea
                      rows={8}
                      value={draftTranscript}
                      onChange={(e) => setDraftTranscript(e.target.value)}
                      placeholder="Paste or edit the spoken transcript text here..."
                      className="w-full rounded-lg border border-[#332f29] bg-[#1d1b18] p-3 text-xs leading-relaxed text-[#f4f1ec] placeholder:text-[#6f685f] outline-none focus:border-[#e87a3d]"
                    />
                    <div className="flex justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => setEditingTranscript(false)}
                        className="rounded-lg border border-[#332f29] px-3 py-1.5 text-xs text-[#b9b2a7]"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        disabled={savingTranscript}
                        onClick={() => void handleSaveTranscript()}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-[#e87a3d] px-3.5 py-1.5 text-xs font-semibold text-[#151412] hover:bg-[#f08b53] disabled:opacity-50"
                      >
                        {savingTranscript && <Loader2 className="h-3 w-3 animate-spin" />}
                        Save Transcript
                      </button>
                    </div>
                  </div>
                ) : hasTranscript ? (
                  <div className="space-y-3">
                    {transcriptSegCount > 0 && (
                      <div className="flex items-center gap-2">
                        <div className="relative flex-1">
                          <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#847d73]" />
                          <input
                            type="text"
                            value={transcriptQuery}
                            onChange={(e) => setTranscriptQuery(e.target.value)}
                            placeholder="Search inside timestamped transcript..."
                            className="w-full rounded-lg border border-[#332f29] bg-[#151412] py-1.5 pl-8 pr-3 text-xs text-[#f4f1ec] placeholder:text-[#6f685f] outline-none focus:border-[#e87a3d]"
                          />
                        </div>
                        {transcriptQuery.trim() && (
                          <span className="font-mono text-[11px] text-[#9d9589] tabular-nums">
                            {filteredSegments.length}/{transcriptSegCount}
                          </span>
                        )}
                      </div>
                    )}

                    {transcriptSegCount > 0 ? (
                      <div className="max-h-96 space-y-2 overflow-y-auto pr-1">
                        {filteredSegments.map(([startMs, endMs, text], i) => (
                          <div
                            key={i}
                            className="flex items-start gap-3 rounded-lg border border-[#2b2722] bg-[#151412] px-3 py-2 text-xs"
                          >
                            <span className="shrink-0 font-mono text-[11px] text-[#e87a3d] tabular-nums">
                              [{formatTimestampMs(startMs)}–{formatTimestampMs(endMs)}]
                            </span>
                            <span className="leading-relaxed text-[#d8d1c7]">{text}</span>
                          </div>
                        ))}
                        {filteredSegments.length === 0 && (
                          <p className="py-4 text-center text-xs text-[#847d73]">
                            No transcript segments match &ldquo;{transcriptQuery}&rdquo;.
                          </p>
                        )}
                      </div>
                    ) : (
                      <div className="max-h-96 overflow-y-auto rounded-xl border border-[#2b2722] bg-[#151412] p-4">
                        <p className="whitespace-pre-wrap text-xs leading-relaxed text-[#d8d1c7]">
                          {media?.transcript}
                        </p>
                      </div>
                    )}
                  </div>
                ) : (
                  <p className="text-xs text-[#847d73]">
                    {media?.asr_status === 'failed'
                      ? `Transcription failed${media.last_error ? `: ${media.last_error}` : ''}. Click "Transcribe Audio" to retry or "Paste Transcript" to add it manually.`
                      : 'No transcript recorded yet. Click "Transcribe Audio" to run speech/subtitle extraction or "Paste Transcript" to add one.'}
                  </p>
                )}
              </div>
            )}

            {/* Images & Extracted Video Keyframes Gallery + Always-Visible Custom Option Bar */}
            {showImages && (
              <div className="rounded-2xl border border-[#332f29] bg-[#1d1b18] p-5 sm:p-6">
                <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <ImageIcon className="h-4 w-4 text-[#6ba4e8]" />
                    <h2 className="text-sm font-semibold text-[#f4f1ec]">
                      Images &amp; Extracted Video Keyframes
                    </h2>
                    <span className="rounded border border-[#332f29] bg-[#151412] px-1.5 py-0.5 font-mono text-[10px] text-[#b9b2a7] tabular-nums">
                      {galleryItems.length}
                    </span>
                  </div>

                  {/* Gallery Type Filter Pills */}
                  {galleryItems.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                      {([
                        { id: 'all', label: `All (${galleryItems.length})` },
                        { id: 'page_image', label: `Images (${pageImagesCount})` },
                        { id: 'video_frame', label: `Frames (${videoFramesCount})` },
                        { id: 'ocr', label: `With OCR (${withOcrCount})` },
                      ] as const).map((gf) => (
                        <button
                          key={gf.id}
                          type="button"
                          onClick={() => setGalleryFilter(gf.id)}
                          className={`rounded-md border px-2 py-1 transition ${
                            galleryFilter === gf.id
                              ? 'border-[#6ba4e8] bg-[#6ba4e8]/15 text-[#9bc5f4]'
                              : 'border-[#332f29] bg-[#151412] text-[#9d9589] hover:text-[#f4f1ec]'
                          }`}
                        >
                          {gf.label}
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                {/* Custom Frame & Image Extraction Option Bar */}
                {source?.id && (
                  <div className="mb-4 rounded-xl border border-[#332f29] bg-[#151412] p-3.5">
                    <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
                      <div className="flex flex-wrap items-center gap-3 text-xs">
                        <span className="inline-flex items-center gap-1.5 font-semibold text-[#d8d1c7]">
                          <SlidersHorizontal className="h-3.5 w-3.5 text-[#e87a3d]" />
                          Frame Extraction Options
                        </span>

                        <div className="flex flex-wrap items-center gap-1">
                          {[3, 5, 8, 12, 16, 24].map((n) => (
                            <button
                              key={n}
                              type="button"
                              onClick={() => setFrameMaxCount(n)}
                              className={`rounded-md border px-2 py-1 font-mono text-[11px] transition ${
                                frameMaxCount === n
                                  ? 'border-[#e87a3d] bg-[#e87a3d]/15 font-semibold text-[#e87a3d]'
                                  : 'border-[#332f29] bg-[#1d1b18] text-[#9d9589] hover:text-[#f4f1ec]'
                              }`}
                            >
                              {n}
                            </button>
                          ))}
                          <input
                            type="number"
                            min={1}
                            max={30}
                            value={frameMaxCount}
                            onChange={(e) => {
                              const v = Number(e.target.value);
                              if (Number.isFinite(v)) {
                                setFrameMaxCount(Math.max(1, Math.min(30, Math.round(v))));
                              }
                            }}
                            aria-label="Custom frame count"
                            className="ml-1 w-14 rounded-md border border-[#332f29] bg-[#1d1b18] px-2 py-1 text-center font-mono text-[11px] text-[#f4f1ec] outline-none focus:border-[#e87a3d]"
                          />
                        </div>

                        <div className="flex items-center gap-1.5">
                          <label htmlFor="frame-strategy-select" className="text-[#847d73]">Sampling:</label>
                          <select
                            id="frame-strategy-select"
                            value={frameStrategy}
                            onChange={(e) => setFrameStrategy(e.target.value === 'uniform' ? 'uniform' : 'scene_change')}
                            className="rounded-lg border border-[#332f29] bg-[#1d1b18] px-2 py-1 text-xs text-[#f4f1ec] outline-none focus:border-[#e87a3d]"
                          >
                            <option value="scene_change">Scene Changes</option>
                            <option value="uniform">Uniform Intervals</option>
                          </select>
                        </div>

                        <label className="inline-flex cursor-pointer items-center gap-1.5 text-[#d8d1c7]">
                          <input
                            type="checkbox"
                            checked={frameRunOcr}
                            onChange={(e) => setFrameRunOcr(e.target.checked)}
                            className="h-3.5 w-3.5 accent-[#e87a3d]"
                          />
                          Run OCR
                        </label>
                      </div>

                      <button
                        type="button"
                        disabled={extractingFrames}
                        onClick={() => void handleExtractCustomFrames()}
                        className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-lg bg-[#e87a3d] px-3.5 py-1.5 text-xs font-semibold text-[#151412] transition hover:bg-[#f08b53] disabled:opacity-50"
                      >
                        {extractingFrames ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <ImageIcon className="h-3.5 w-3.5" />
                        )}
                        {extractingFrames ? 'Extracting...' : `Extract ${frameMaxCount} Frames`}
                      </button>
                    </div>
                  </div>
                )}

                {filteredGallery.length > 0 ? (
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                    {filteredGallery.map((item) => {
                      const origIdx = galleryItems.findIndex((g) => g.id === item.id);
                      return (
                        <div
                          key={item.id}
                          className="group flex flex-col overflow-hidden rounded-xl border border-[#332f29] bg-[#151412] transition hover:border-[#e87a3d]/70"
                        >
                          <button
                            type="button"
                            onClick={() => setLightboxIndex(origIdx >= 0 ? origIdx : 0)}
                            className="relative aspect-video w-full overflow-hidden bg-black/40 text-left"
                          >
                            <img
                              src={item.src}
                              alt={item.label}
                              loading="lazy"
                              className="h-full w-full object-cover transition duration-300 group-hover:scale-[1.03]"
                            />
                            <span
                              className={`absolute left-2 top-2 max-w-[85%] truncate rounded-md border px-2 py-0.5 text-[10px] font-medium backdrop-blur-sm ${
                                item.tagKind === 'page_image'
                                  ? 'border-[#6ba4e8]/45 bg-[#151412]/85 text-[#8fbef2]'
                                  : 'border-[#e87a3d]/45 bg-[#151412]/85 text-[#f3a072]'
                              }`}
                            >
                              {item.label}
                            </span>
                            <span
                              className={`absolute bottom-2 right-2 rounded border px-1.5 py-0.5 font-mono text-[9px] backdrop-blur-sm ${
                                item.isLocal
                                  ? 'border-[#4ea876]/45 bg-[#151412]/85 text-[#72c697]'
                                  : 'border-[#332f29] bg-[#151412]/85 text-[#b9b2a7]'
                              }`}
                            >
                              {item.isLocal ? 'Saved' : 'Remote'}
                            </span>
                          </button>

                          <div className="flex flex-1 flex-col justify-between gap-2 border-t border-[#26221d] px-3 py-2.5">
                            <div className="flex flex-wrap items-center justify-between gap-1 font-mono text-[10px] text-[#847d73]">
                              <span>
                                {item.width && item.height ? `${item.width}×${item.height}` : item.tagKind === 'video_frame' ? 'Keyframe' : 'Image'}
                              </span>
                              {item.fileSizeBytes != null && <span>{formatBytes(item.fileSizeBytes)}</span>}
                            </div>
                            {item.ocrText.trim() && (
                              <div className="flex items-start justify-between gap-2">
                                <p className="line-clamp-2 flex-1 text-[11px] text-[#9d9589]">
                                  {item.ocrText.trim()}
                                </p>
                                <button
                                  type="button"
                                  title="Copy OCR text"
                                  onClick={() => copyText(`ocr-${item.id}`, item.ocrText.trim())}
                                  className="shrink-0 rounded p-1 text-[#847d73] hover:bg-[#1d1b18] hover:text-[#f4f1ec]"
                                >
                                  {copiedKey === `ocr-${item.id}` ? (
                                    <Check className="h-3 w-3 text-[#4ea876]" />
                                  ) : (
                                    <Copy className="h-3 w-3" />
                                  )}
                                </button>
                              </div>
                            )}

                            {/* Per-item manual Download, Open Externally & Delete buttons */}
                            <div className="flex flex-wrap items-center gap-1.5 border-t border-[#26221d] pt-2">
                              {!item.isLocal && item.remoteUrl && source?.id && (() => {
                                const dlKey = `image:${item.remoteUrl}`;
                                const isDownloading = downloadingMediaKeys.has(dlKey);
                                return (
                                  <button
                                    type="button"
                                    disabled={isDownloading}
                                    onClick={() => void handleManualDownload(item.remoteUrl!, 'image', item.label)}
                                    className="inline-flex items-center gap-1 rounded-md bg-[#e87a3d] px-2.5 py-1 text-[10px] font-semibold text-[#151412] transition hover:bg-[#f08b53] disabled:opacity-60"
                                  >
                                    {isDownloading ? (
                                      <Loader2 className="h-3 w-3 animate-spin" />
                                    ) : (
                                      <Download className="h-3 w-3" />
                                    )}
                                    {isDownloading ? 'Saving...' : 'Download'}
                                  </button>
                                );
                              })()}
                              {item.isLocal && (
                                <a
                                  href={item.src}
                                  download
                                  className="inline-flex items-center gap-1 rounded-md border border-[#332f29] bg-[#1d1b18] px-2 py-1 text-[10px] font-medium text-[#b9b2a7] hover:text-[#f4f1ec]"
                                >
                                  <Download className="h-3 w-3" />
                                  Save
                                </a>
                              )}
                              {safeHttpUrl(item.remoteUrl || (!item.isLocal ? item.src : null)) && (
                                <a
                                  href={safeHttpUrl(item.remoteUrl || (!item.isLocal ? item.src : null))!}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex items-center gap-1 rounded-md border border-[#332f29] bg-[#1d1b18] px-2 py-1 text-[10px] font-medium text-[#b9b2a7] hover:text-[#f4f1ec]"
                                >
                                  <ExternalLink className="h-3 w-3" />
                                  Open Externally
                                </a>
                              )}
                              {item.isLocal && (item.savedId || item.filename) && (() => {
                                const delKey = item.savedId ? `saved:${item.savedId}` : item.filename ? `att:${item.filename}` : '';
                                const isDeleting = Boolean(delKey && deletingMediaKeys.has(delKey));
                                return (
                                  <button
                                    type="button"
                                    disabled={isDeleting}
                                    onClick={() =>
                                      item.savedId
                                        ? void handleDeleteSavedItem({ id: item.savedId, label: item.label, media_type: 'image' })
                                        : item.filename
                                          ? void handleDeleteAttachment(item.filename, item.label)
                                          : undefined
                                    }
                                    className="ml-auto inline-flex items-center gap-1 rounded-md border border-[#d45a4f]/40 bg-[#d45a4f]/10 px-2 py-1 text-[10px] font-medium text-[#ef877d] hover:bg-[#d45a4f]/20 disabled:opacity-50"
                                  >
                                    {isDeleting ? <Loader2 className="h-3 w-3 animate-spin" /> : <Trash2 className="h-3 w-3" />}
                                    Delete
                                  </button>
                                );
                              })()}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <p className="text-xs text-[#847d73]">
                    {galleryItems.length === 0
                      ? 'No page images or keyframes captured yet. Use the option bar above to extract frames on demand.'
                      : 'No images match the selected filter.'}
                  </p>
                )}
              </div>
            )}
          </div>
        );
      })()}

      {/* TAB 3: LINKS */}
      {activeTab === 'links' && (
        <div className="space-y-5">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#847d73]" />
              <input
                type="text"
                value={linkSearch}
                onChange={(e) => setLinkSearch(e.target.value)}
                placeholder="Filter outbound links by URL or label..."
                className="w-full rounded-xl border border-[#332f29] bg-[#1d1b18] py-2 pl-9 pr-3 text-xs text-[#f4f1ec] placeholder:text-[#847d73] outline-none focus:border-[#e87a3d]"
              />
            </div>
            <span className="font-mono text-xs text-[#847d73] tabular-nums">
              {groupedLinks.totalCount} link{groupedLinks.totalCount === 1 ? '' : 's'}
            </span>
          </div>

          {groupedLinks.totalCount === 0 ? (
            <div className="rounded-2xl border border-[#332f29] bg-[#1d1b18] p-8 text-center text-xs text-[#847d73]">
              No outbound links found matching your filter.
            </div>
          ) : (
            (
              [
                { title: 'External References', items: groupedLinks.externalRefs },
                { title: 'Social & Profile Links', items: groupedLinks.socialLinks },
                { title: 'Media & Resource Links', items: groupedLinks.mediaResourceLinks },
              ] as const
            )
              .filter((grp) => grp.items.length > 0)
              .map((grp) => (
                <div key={grp.title} className="rounded-2xl border border-[#332f29] bg-[#1d1b18] p-4 sm:p-5">
                  <h3 className="mb-3 text-xs font-semibold uppercase tracking-wider text-[#9d9589]">
                    {grp.title} ({grp.items.length})
                  </h3>
                  <div className="divide-y divide-[#2b2722]">
                    {grp.items.map((lnk) => {
                      const isAdding = addingLinkUrls.has(lnk.url);
                      const createdId = addedLinkIds[lnk.url];
                      const detectedMediaType: 'video' | 'audio' | 'image' | null =
                        /\.(mp4|webm|mov|m3u8|mkv)(\?|$)/i.test(lnk.url)
                          ? 'video'
                          : /\.(mp3|wav|m4a|aac|ogg|opus|flac)(\?|$)/i.test(lnk.url)
                            ? 'audio'
                            : /\.(jpg|jpeg|png|webp|gif|avif|bmp)(\?|$)/i.test(lnk.url)
                              ? 'image'
                              : null;
                      const savedMatch = detectedMediaType
                        ? savedMedia.find((sm) => sm.url === lnk.url && sm.media_type === detectedMediaType)
                        : undefined;
                      const dlKey = detectedMediaType ? `${detectedMediaType}:${lnk.url}` : '';
                      const isDownloading = Boolean(dlKey && downloadingMediaKeys.has(dlKey));
                      return (
                        <div
                          key={lnk.url}
                          className="flex flex-col gap-2 py-2.5 sm:flex-row sm:items-center sm:justify-between"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="truncate text-xs font-medium text-[#f4f1ec]">
                                {lnk.text || extractDomain(lnk.url)}
                              </span>
                              {detectedMediaType && (
                                <span className="rounded border border-[#332f29] bg-[#151412] px-1.5 py-0.5 font-mono text-[9px] uppercase text-[#9d9589]">
                                  {detectedMediaType}
                                </span>
                              )}
                            </div>
                            <div className="truncate font-mono text-[11px] text-[#847d73]">
                              {lnk.url}
                            </div>
                          </div>
                          <div className="flex shrink-0 flex-wrap items-center gap-2">
                            {detectedMediaType && source?.id && (
                              savedMatch ? (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setActiveTab('media');
                                      setMediaSubTab(
                                        detectedMediaType === 'video'
                                          ? 'videos'
                                          : detectedMediaType === 'audio'
                                            ? 'audio'
                                            : 'images'
                                      );
                                    }}
                                    className="inline-flex items-center gap-1 rounded-lg border border-[#4ea876]/45 bg-[#4ea876]/15 px-2.5 py-1.5 text-[11px] font-medium text-[#72c697]"
                                  >
                                    <Check className="h-3 w-3" />
                                    Saved · View
                                  </button>
                                  <button
                                    type="button"
                                    disabled={deletingMediaKeys.has(`saved:${savedMatch.id}`)}
                                    onClick={() => void handleDeleteSavedItem({ id: savedMatch.id, label: savedMatch.label, media_type: savedMatch.media_type })}
                                    className="inline-flex items-center gap-1 rounded-lg border border-[#d45a4f]/40 bg-[#d45a4f]/10 px-2 py-1.5 text-[11px] text-[#ef877d] hover:bg-[#d45a4f]/20 disabled:opacity-50"
                                  >
                                    <Trash2 className="h-3 w-3" />
                                    Delete
                                  </button>
                                </>
                              ) : (
                                <button
                                  type="button"
                                  disabled={isDownloading}
                                  onClick={() =>
                                    void handleManualDownload(lnk.url, detectedMediaType, lnk.text || undefined)
                                  }
                                  className="inline-flex items-center gap-1 rounded-lg bg-[#e87a3d] px-2.5 py-1.5 text-[11px] font-semibold text-[#151412] transition hover:bg-[#f08b53] disabled:opacity-60"
                                >
                                  {isDownloading ? (
                                    <Loader2 className="h-3 w-3 animate-spin" />
                                  ) : (
                                    <Download className="h-3 w-3" />
                                  )}
                                  {isDownloading ? 'Downloading...' : 'Download'}
                                </button>
                              )
                            )}
                            <a
                              href={lnk.url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 rounded-lg border border-[#332f29] bg-[#151412] px-2.5 py-1.5 text-[11px] text-[#f4f1ec] hover:border-[#e87a3d]/60"
                            >
                              <ExternalLink className="h-3 w-3" />
                              Open Externally
                            </a>
                            <button
                              type="button"
                              onClick={() => copyText(`lnk-${lnk.url}`, lnk.url)}
                              title="Copy URL"
                              className="inline-flex items-center justify-center rounded-lg border border-[#332f29] bg-[#151412] p-1.5 text-[#b9b2a7] hover:text-[#f4f1ec]"
                            >
                              {copiedKey === `lnk-${lnk.url}` ? (
                                <Check className="h-3 w-3 text-[#4ea876]" />
                              ) : (
                                <Copy className="h-3 w-3" />
                              )}
                            </button>
                            {!detectedMediaType && (
                              createdId ? (
                                <button
                                  type="button"
                                  onClick={() => onOpenCapture?.(createdId)}
                                  className="inline-flex items-center gap-1 rounded-lg border border-[#4ea876]/45 bg-[#4ea876]/15 px-2.5 py-1.5 text-[11px] font-medium text-[#72c697]"
                                >
                                  <Check className="h-3 w-3" />
                                  Open Page
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  disabled={isAdding}
                                  onClick={() => void handleAddOutboundLink(lnk.url)}
                                  className="inline-flex items-center gap-1 rounded-lg border border-[#e87a3d]/45 bg-[#e87a3d]/12 px-2.5 py-1.5 text-[11px] font-medium text-[#f3a072] hover:bg-[#e87a3d]/20 disabled:opacity-50"
                                >
                                  {isAdding ? (
                                    <Loader2 className="h-3 w-3 animate-spin" />
                                  ) : (
                                    <Plus className="h-3 w-3" />
                                  )}
                                  Add to Extractor
                                </button>
                              )
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))
          )}
        </div>
      )}

      {/* TAB 4: EXTRACTED SIGNALS */}
      {activeTab === 'signals' && (
        <div className="space-y-6">
          {/* Visual OCR paired with frame thumbnails */}
          <div className="rounded-2xl border border-[#332f29] bg-[#1d1b18] p-5 sm:p-6">
            <div className="mb-3 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Eye className="h-4 w-4 text-[#6ba4e8]" />
                <h2 className="text-sm font-semibold text-[#f4f1ec]">Visual OCR Text</h2>
              </div>
              {visual?.combined_ocr_text && (
                <button
                  type="button"
                  onClick={() => copyText('ocr-all', visual.combined_ocr_text)}
                  className="inline-flex items-center gap-1 rounded-md border border-[#332f29] bg-[#151412] px-2.5 py-1 text-[11px] text-[#b9b2a7] hover:text-[#f4f1ec]"
                >
                  {copiedKey === 'ocr-all' ? <Check className="h-3 w-3 text-[#4ea876]" /> : <Copy className="h-3 w-3" />}
                  {copiedKey === 'ocr-all' ? 'Copied' : 'Copy OCR'}
                </button>
              )}
            </div>

            {ocrFrames.length > 0 && source?.id ? (
              <div className="space-y-3">
                {ocrFrames.map((f) => (
                  <div
                    key={`ocr-${f.index}`}
                    className="flex flex-col gap-3 rounded-xl border border-[#2b2722] bg-[#151412] p-3 sm:flex-row"
                  >
                    <img
                      src={`/api/visual-lab/${source.id}/frame/${encodeURIComponent(f.frame_filename)}`}
                      alt=""
                      className="h-24 w-40 shrink-0 rounded-lg border border-[#332f29] object-cover"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="mb-1 flex items-center gap-2 text-[11px] text-[#847d73]">
                        <span className="font-medium text-[#d8d1c7]">
                          {f.sample_reason === 'image_source' ? 'Page Image' : `Frame @ ${formatTimestampMs(f.at_ms)}`}
                        </span>
                        <span className="font-mono tabular-nums">{f.word_count} words</span>
                      </div>
                      <p className="whitespace-pre-wrap text-xs leading-relaxed text-[#d8d1c7]">
                        {f.ocr_text}
                      </p>
                    </div>
                  </div>
                ))}
              </div>
            ) : visual?.combined_ocr_text ? (
              <p className="whitespace-pre-wrap text-xs leading-relaxed text-[#d8d1c7]">
                {visual.combined_ocr_text}
              </p>
            ) : (
              <p className="text-xs text-[#847d73]">No readable text detected inside captured images or video frames.</p>
            )}
          </div>

          {/* Note pointing to Media tab for full audio & transcript */}
          {media?.transcript && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#4ea876]/30 bg-[#1d1b18] px-5 py-3.5 text-xs">
              <div className="flex items-center gap-2 text-[#d8d1c7]">
                <Headphones className="h-4 w-4 text-[#4ea876]" />
                <span>
                  Speech transcript available ({media.segments?.length || 0} segment{media.segments?.length === 1 ? '' : 's'})
                </span>
              </div>
              <button
                type="button"
                onClick={() => setActiveTab('media')}
                className="font-medium text-[#e87a3d] hover:underline"
              >
                Open in Media tab &rarr;
              </button>
            </div>
          )}

          {/* Document / Page Structure */}
          {(web?.structure?.headings?.length || repoDoc?.structure?.headings?.length || repoDoc?.file_tree?.length) && (
            <div className="rounded-2xl border border-[#332f29] bg-[#1d1b18] p-5 sm:p-6">
              <div className="mb-3 flex items-center gap-2">
                <Layers className="h-4 w-4 text-[#e87a3d]" />
                <h2 className="text-sm font-semibold text-[#f4f1ec]">Document &amp; Page Structure</h2>
              </div>

              {(web?.structure?.headings || repoDoc?.structure?.headings || []).length > 0 && (
                <div className="mb-4 space-y-1.5 rounded-xl border border-[#2b2722] bg-[#151412] p-3.5">
                  {(web?.structure?.headings || repoDoc?.structure?.headings || []).slice(0, 25).map((h, i) => (
                    <div
                      key={i}
                      style={{ paddingLeft: `${Math.max(0, (h.level - 1) * 14)}px` }}
                      className="text-xs text-[#d8d1c7]"
                    >
                      <span className="mr-2 font-mono text-[10px] text-[#847d73]">H{h.level}</span>
                      {h.text}
                    </div>
                  ))}
                </div>
              )}

              {repoDoc?.file_tree && repoDoc.file_tree.length > 0 && (
                <div className="rounded-xl border border-[#2b2722] bg-[#151412] p-3.5">
                  <div className="mb-2 flex items-center gap-1.5 text-xs font-medium text-[#b9b2a7]">
                    <FileCode2 className="h-3.5 w-3.5" />
                    Repository File Tree ({repoDoc.file_tree.length} entries shown)
                  </div>
                  <div className="max-h-60 space-y-1 overflow-y-auto font-mono text-[11px] text-[#9d9589]">
                    {repoDoc.file_tree.slice(0, 80).map((f) => (
                      <div key={f.path} className="flex items-center justify-between gap-2">
                        <span className="truncate">{f.path}</span>
                        {f.size != null && <span className="shrink-0 tabular-nums">{formatBytes(f.size)}</span>}
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Structured Entities & Product Specs */}
          <div className="rounded-2xl border border-[#332f29] bg-[#1d1b18] p-5 sm:p-6">
            <div className="mb-3 flex items-center gap-2">
              <Tag className="h-4 w-4 text-[#d9a043]" />
              <h2 className="text-sm font-semibold text-[#f4f1ec]">Structured Entities &amp; Attributes</h2>
            </div>

            {understanding?.entities && (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                {(
                  [
                    { label: 'People', items: understanding.entities.people },
                    { label: 'Organizations', items: understanding.entities.organizations },
                    { label: 'Locations', items: understanding.entities.locations },
                    { label: 'Concepts & Misc', items: understanding.entities.misc },
                  ] as const
                ).map((grp) => (
                  <div key={grp.label} className="rounded-xl border border-[#2b2722] bg-[#151412] p-3">
                    <div className="mb-1.5 text-[11px] font-semibold text-[#9d9589]">{grp.label}</div>
                    {grp.items.length > 0 ? (
                      <div className="flex flex-wrap gap-1">
                        {grp.items.map((v) => (
                          <span key={v} className="rounded border border-[#332f29] bg-[#1d1b18] px-1.5 py-0.5 text-[11px] text-[#f4f1ec]">
                            {v}
                          </span>
                        ))}
                      </div>
                    ) : (
                      <span className="text-[11px] text-[#6f685f]">None detected</span>
                    )}
                  </div>
                ))}
              </div>
            )}

            {productDetails?.specifications && Object.keys(productDetails.specifications).length > 0 && (
              <div className="mt-4 rounded-xl border border-[#2b2722] bg-[#151412] p-4">
                <div className="mb-2 text-xs font-semibold text-[#d8d1c7]">Product Specifications</div>
                <div className="grid grid-cols-1 gap-x-6 gap-y-1.5 text-xs sm:grid-cols-2">
                  {Object.entries(productDetails.specifications).map(([k, v]) => (
                    <div key={k} className="flex items-center justify-between gap-3 border-b border-[#26221d] py-1">
                      <span className="text-[#847d73]">{k}</span>
                      <span className="text-right text-[#f4f1ec]">{v}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 5: DATA (Complete Stage 1A–1I Technical, Provenance & Raw Record) */}
      {activeTab === 'data' && (
        <div className="space-y-6">
          {/* 1A–1H Complete Technical Matrix */}
          {(
            [
              {
                title: '1A · Input Capture',
                rows: [
                  { label: 'Capture ID', value: cap?.id },
                  { label: 'Capture Key', value: cap?.capture_key },
                  { label: 'Input Kind', value: cap?.input_kind },
                  { label: 'Original URL / Input', value: cap?.original_url },
                  { label: 'Original Filename', value: cap?.original_filename },
                  { label: 'Stored Filename', value: cap?.stored_filename },
                  { label: 'Storage Path', value: cap?.storage_rel_path },
                  { label: 'MIME Type', value: cap?.mime_type },
                  { label: 'File Extension', value: cap?.file_ext },
                  { label: 'File Size', value: cap?.file_size_bytes != null ? formatBytes(cap.file_size_bytes) : null },
                  { label: 'SHA-256', value: cap?.file_sha256 },
                  { label: 'Capture Source', value: cap?.capture_source },
                  { label: 'Status', value: cap?.status },
                  { label: 'Duplicate Count', value: cap?.duplicate_count },
                  { label: 'Linked Shortcode', value: cap?.linked_shortcode },
                  { label: 'Notes', value: cap?.notes },
                  { label: 'Created At', value: formatDateTime(cap?.created_at) },
                  { label: 'Updated At', value: formatDateTime(cap?.updated_at) },
                  { label: 'Deleted At (Recycle Bin)', value: cap?.deleted_at ? formatDateTime(cap.deleted_at) : null },
                ],
              },
              {
                title: '1B · Source Classification',
                rows: [
                  { label: 'Source ID', value: source?.id },
                  { label: 'Platform', value: source?.platform },
                  { label: 'Source Type', value: source?.source_type },
                  { label: 'Normalized URL', value: source?.normalized_url },
                  { label: 'Canonical Key', value: source?.canonical_key },
                  { label: 'Confidence', value: source?.confidence != null ? `${Math.round(source.confidence * 100)}%` : null },
                  { label: 'Classification Method', value: source?.classification_method },
                  { label: 'Support Status', value: source?.support_status },
                  { label: 'Tracking Params Removed', value: source?.tracking_params_removed?.length ? source.tracking_params_removed.join(', ') : null },
                ],
              },
              {
                title: '1C · Metadata & HTTP Provenance',
                rows: [
                  { label: 'Final Resolved URL', value: meta?.final_url },
                  { label: 'Canonical URL', value: meta?.canonical_url },
                  { label: 'HTTP Status', value: meta?.http_status },
                  { label: 'Provider', value: meta?.provider },
                  { label: 'Content Type / MIME', value: meta?.mime_type },
                  { label: 'Language', value: meta?.language },
                  { label: 'Title', value: meta?.title },
                  { label: 'Author', value: meta?.author },
                  { label: 'Published At', value: meta?.published_at },
                  { label: 'Status', value: meta?.status },
                  { label: 'Last Error', value: meta?.last_error },
                ],
              },
              {
                title: '1D · Media & Audio / ASR Lab',
                rows: [
                  { label: 'Status', value: media?.status },
                  { label: 'Acquisition Status', value: media?.acquisition_status },
                  { label: 'Acquisition Method', value: media?.acquisition_method },
                  { label: 'Media Path', value: media?.media_rel_path },
                  { label: 'Audio Path', value: media?.audio_rel_path },
                  { label: 'Media Size', value: media?.media_size_bytes != null ? formatBytes(media.media_size_bytes) : null },
                  { label: 'Audio Size', value: media?.audio_size_bytes != null ? formatBytes(media.audio_size_bytes) : null },
                  { label: 'Duration', value: media?.duration_seconds != null ? formatDurationSeconds(media.duration_seconds) : null },
                  { label: 'Resolution', value: media?.width && media?.height ? `${media.width}×${media.height}` : null },
                  { label: 'Has Video / Has Audio', value: `${media?.has_video ? 'yes' : 'no'} / ${media?.has_audio ? 'yes' : 'no'}` },
                  { label: 'ASR Model', value: media?.asr_model },
                  { label: 'ASR Status', value: media?.asr_status },
                  { label: 'Transcript Language', value: media?.language },
                  { label: 'Transcript Segments', value: media?.segments?.length ?? 0 },
                  { label: 'Processing Time', value: media?.processing_ms ? formatElapsedMs(media.processing_ms) : null },
                  { label: 'Last Error', value: media?.last_error },
                ],
              },
              {
                title: '1E · Visual Frames & OCR Lab',
                rows: [
                  { label: 'Status', value: visual?.status },
                  { label: 'Acquisition Status', value: visual?.acquisition_status },
                  { label: 'Acquisition Method', value: visual?.acquisition_method },
                  { label: 'Kept Frames Count', value: visual?.kept_frames_count },
                  { label: 'OCR Engine', value: visual?.ocr_engine },
                  { label: 'OCR Word Count', value: visual?.combined_ocr_text ? visual.combined_ocr_text.trim().split(/\s+/).filter(Boolean).length : 0 },
                  { label: 'Processing Time', value: visual?.processing_ms ? formatElapsedMs(visual.processing_ms) : null },
                  { label: 'Last Error', value: visual?.last_error },
                ],
              },
              {
                title: '1F · Web & Social Extraction',
                rows: [
                  { label: 'Status', value: web?.status },
                  { label: 'Provider', value: web?.provider },
                  { label: 'Final URL', value: web?.final_url },
                  { label: 'HTTP Status', value: web?.http_status },
                  { label: 'Language', value: web?.language },
                  { label: 'Word Count', value: web?.word_count },
                  { label: 'Reading Time (min)', value: web?.reading_time_min },
                  { label: 'Outbound Links Count', value: web?.links?.length ?? 0 },
                  { label: 'Comments Count', value: web?.social_meta?.comments?.length ?? 0 },
                  { label: 'Last Error', value: web?.last_error },
                ],
              },
              {
                title: '1G · Repository & Document Lab',
                rows: [
                  { label: 'Status', value: repoDoc?.status },
                  { label: 'Provider', value: repoDoc?.provider },
                  { label: 'Kind', value: repoDoc?.kind },
                  { label: 'Format / Language', value: [repoDoc?.format_label, repoDoc?.language].filter(Boolean).join(' · ') || null },
                  { label: 'License / Branch', value: [repoDoc?.license, repoDoc?.default_branch].filter(Boolean).join(' · ') || null },
                  { label: 'Owner / Author', value: repoDoc?.owner_or_author },
                  { label: 'Word Count', value: repoDoc?.word_count },
                  { label: 'File Tree Entries', value: repoDoc?.file_tree?.length ?? 0 },
                  { label: 'Last Error', value: repoDoc?.last_error },
                ],
              },
              {
                title: '1H · Understanding Synthesis',
                rows: [
                  { label: 'Status', value: understanding?.status },
                  { label: 'Headline', value: understanding?.headline },
                  { label: 'Topics Count', value: understanding?.topics?.length ?? 0 },
                  { label: 'Keywords Count', value: understanding?.keywords?.length ?? 0 },
                  { label: 'Entities (P/O/L/M)', value: understanding?.entities ? `${understanding.entities.people.length}/${understanding.entities.organizations.length}/${understanding.entities.locations.length}/${understanding.entities.misc.length}` : '—' },
                  { label: 'Key Points Count', value: understanding?.insights?.key_points?.length ?? 0 },
                  { label: 'Actionable Items Count', value: understanding?.insights?.actionable_items?.length ?? 0 },
                ],
              },
            ] as { title: string; rows: { label: string; value: unknown }[] }[]
          ).map((section) => (
            <div key={section.title} className="rounded-2xl border border-[#332f29] bg-[#1d1b18] p-5">
              <div className="mb-3 flex items-center gap-2">
                <Database className="h-4 w-4 text-[#e87a3d]" />
                <h2 className="text-sm font-semibold text-[#f4f1ec]">{section.title}</h2>
              </div>
              <div className="divide-y divide-[#2b2722] text-xs">
                {section.rows.map((row) => (
                  <div
                    key={row.label}
                    className="flex flex-col gap-1 py-2 sm:flex-row sm:items-center sm:justify-between sm:gap-4"
                  >
                    <span className="shrink-0 text-[#847d73]">{row.label}</span>
                    <span className="min-w-0 break-all font-mono text-[11px] text-[#f4f1ec] sm:text-right">
                      {row.value === null || row.value === undefined || row.value === '' ? '—' : String(row.value)}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          ))}

          {/* 1I · Pipeline Run History */}
          <div className="rounded-2xl border border-[#332f29] bg-[#1d1b18] p-5">
            <div className="mb-3 flex items-center gap-2">
              <Terminal className="h-4 w-4 text-[#e87a3d]" />
              <h2 className="text-sm font-semibold text-[#f4f1ec]">
                1I · Pipeline Runs ({payload?.pipeline_runs?.length || 0})
              </h2>
            </div>
            {payload?.pipeline_runs && payload.pipeline_runs.length > 0 ? (
              <div className="space-y-2.5">
                {payload.pipeline_runs.map((run) => {
                  const isOpen = expandedRunId === run.id;
                  return (
                    <div key={run.id} className="rounded-xl border border-[#2b2722] bg-[#151412]">
                      <button
                        type="button"
                        onClick={() => setExpandedRunId(isOpen ? null : run.id)}
                        className="flex w-full flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-left text-xs"
                      >
                        <div className="flex items-center gap-2">
                          {isOpen ? (
                            <ChevronDown className="h-3.5 w-3.5 text-[#e87a3d]" />
                          ) : (
                            <ChevronRight className="h-3.5 w-3.5 text-[#847d73]" />
                          )}
                          <span className="font-mono font-semibold text-[#f4f1ec]">Run #{run.id}</span>
                          <span
                            className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${
                              run.status === 'completed'
                                ? 'border-[#4ea876]/45 text-[#72c697]'
                                : run.status === 'failed' || run.status === 'blocked'
                                  ? 'border-[#d45a4f]/45 text-[#ef877d]'
                                  : 'border-[#d9a043]/45 text-[#e7bb6f]'
                            }`}
                          >
                            {run.status}
                          </span>
                          <span className="text-[#847d73]">{run.trigger}</span>
                        </div>
                        <div className="flex items-center gap-3 font-mono text-[11px] text-[#847d73] tabular-nums">
                          <span>{formatElapsedMs(run.duration_ms)}</span>
                          <span>{formatDateTime(run.started_at)}</span>
                        </div>
                      </button>
                      {isOpen && (
                        <div className="divide-y divide-[#23201b] border-t border-[#2b2722] px-4 py-2 text-[11px]">
                          {run.last_error && (
                            <div className="py-2 text-[#ef877d]">Error: {run.last_error}</div>
                          )}
                          {(run.stages || []).map((st) => (
                            <div key={st.stage} className="flex flex-col gap-1 py-2 sm:flex-row sm:items-center sm:justify-between">
                              <div className="flex items-center gap-2">
                                <span className="font-mono font-semibold text-[#d8d1c7]">{st.stage}</span>
                                <span className="text-[#9d9589]">{st.status}</span>
                              </div>
                              <div className="flex items-center gap-3 text-[#847d73]">
                                <span className="max-w-md truncate">{st.error_message || st.output_summary || '—'}</span>
                                <span className="shrink-0 font-mono tabular-nums">{formatElapsedMs(st.duration_ms)}</span>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            ) : (
              <p className="text-xs text-[#847d73]">No pipeline runs logged yet.</p>
            )}
          </div>

          {/* Toggleable Raw Text / Markdown */}
          <div className="rounded-2xl border border-[#332f29] bg-[#1d1b18] p-5 sm:p-6">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => setShowRawText((v) => !v)}
                className="flex items-center gap-2 text-sm font-semibold text-[#f4f1ec]"
              >
                {showRawText ? <ChevronDown className="h-4 w-4 text-[#e87a3d]" /> : <ChevronRight className="h-4 w-4 text-[#847d73]" />}
                Raw Extracted Text
              </button>
              {cleanText && (
                <button
                  type="button"
                  onClick={() => copyText('raw-text', cleanText)}
                  className="inline-flex items-center gap-1 rounded-md border border-[#332f29] bg-[#151412] px-2.5 py-1 text-[11px] text-[#b9b2a7] hover:text-[#f4f1ec]"
                >
                  {copiedKey === 'raw-text' ? <Check className="h-3 w-3 text-[#4ea876]" /> : <Copy className="h-3 w-3" />}
                  {copiedKey === 'raw-text' ? 'Copied' : 'Copy Text'}
                </button>
              )}
            </div>
            {showRawText && (
              <pre className="max-h-96 overflow-auto rounded-xl border border-[#2b2722] bg-[#151412] p-4 font-mono text-[11px] leading-relaxed text-[#b9b2a7] whitespace-pre-wrap">
                {cleanText || '(No extracted text available)'}
              </pre>
            )}
          </div>

          {/* Collapsible Raw JSON */}
          <div className="rounded-2xl border border-[#332f29] bg-[#1d1b18] p-5 sm:p-6">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => setShowRawJson((v) => !v)}
                className="flex items-center gap-2 text-sm font-semibold text-[#f4f1ec]"
              >
                {showRawJson ? <ChevronDown className="h-4 w-4 text-[#e87a3d]" /> : <ChevronRight className="h-4 w-4 text-[#847d73]" />}
                Complete Raw JSON Payload (1A–1I)
              </button>
              <button
                type="button"
                onClick={() => copyText('raw-json', JSON.stringify(payload, null, 2))}
                className="inline-flex items-center gap-1 rounded-md border border-[#332f29] bg-[#151412] px-2.5 py-1 text-[11px] text-[#b9b2a7] hover:text-[#f4f1ec]"
              >
                {copiedKey === 'raw-json' ? <Check className="h-3 w-3 text-[#4ea876]" /> : <Copy className="h-3 w-3" />}
                {copiedKey === 'raw-json' ? 'Copied JSON' : 'Copy JSON'}
              </button>
            </div>
            {showRawJson && (
              <pre className="mt-3 max-h-[520px] overflow-auto rounded-xl border border-[#2b2722] bg-[#151412] p-4 font-mono text-[11px] leading-relaxed text-[#b9b2a7]">
                {JSON.stringify(payload, null, 2)}
              </pre>
            )}
          </div>
        </div>
      )}

      {/* Lightbox Modal for Gallery */}
      {lightboxIndex !== null && galleryItems[lightboxIndex] && (
        <div
          role="dialog"
          aria-modal="true"
          onClick={() => setLightboxIndex(null)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4 backdrop-blur-sm"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="relative flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-[#332f29] bg-[#151412] shadow-2xl"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#2b2722] px-4 py-3">
              <div className="flex items-center gap-2 text-xs">
                <span className="font-semibold text-[#f4f1ec]">
                  {galleryItems[lightboxIndex].label}
                </span>
                <span className="font-mono text-[#847d73] tabular-nums">
                  {lightboxIndex + 1} / {galleryItems.length}
                </span>
              </div>
              <div className="flex items-center gap-2">
                {(() => {
                  const activeItem = galleryItems[lightboxIndex];
                  const extSafe = safeHttpUrl(activeItem.remoteUrl || (!activeItem.isLocal ? activeItem.src : null));
                  return (
                    <>
                      {!activeItem.isLocal && activeItem.remoteUrl && source?.id && (
                        <button
                          type="button"
                          disabled={downloadingMediaKeys.has(`image:${activeItem.remoteUrl}`)}
                          onClick={() => void handleManualDownload(activeItem.remoteUrl!, 'image', activeItem.label)}
                          className="inline-flex items-center gap-1 rounded-lg bg-[#e87a3d] px-2.5 py-1 text-[11px] font-semibold text-[#151412] hover:bg-[#f08b53] disabled:opacity-60"
                        >
                          <Download className="h-3 w-3" />
                          {downloadingMediaKeys.has(`image:${activeItem.remoteUrl}`) ? 'Saving...' : 'Download'}
                        </button>
                      )}
                      {activeItem.isLocal && (
                        <a
                          href={activeItem.src}
                          download
                          className="inline-flex items-center gap-1 rounded-lg border border-[#332f29] bg-[#1d1b18] px-2.5 py-1 text-[11px] text-[#b9b2a7] hover:text-[#f4f1ec]"
                        >
                          <Download className="h-3 w-3" />
                          Save
                        </a>
                      )}
                      {extSafe && (
                        <a
                          href={extSafe}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 rounded-lg border border-[#332f29] bg-[#1d1b18] px-2.5 py-1 text-[11px] text-[#b9b2a7] hover:text-[#f4f1ec]"
                        >
                          <ExternalLink className="h-3 w-3" />
                          Open Externally
                        </a>
                      )}
                      {activeItem.isLocal && (activeItem.savedId || activeItem.filename) && (
                        <button
                          type="button"
                          onClick={() => {
                            if (activeItem.savedId) {
                              void handleDeleteSavedItem({ id: activeItem.savedId, label: activeItem.label, media_type: 'image' });
                            } else if (activeItem.filename) {
                              void handleDeleteAttachment(activeItem.filename, activeItem.label);
                            }
                            if (!activeItem.remoteUrl) {
                              setLightboxIndex(null);
                            }
                          }}
                          className="inline-flex items-center gap-1 rounded-lg border border-[#d45a4f]/40 bg-[#d45a4f]/10 px-2.5 py-1 text-[11px] text-[#ef877d] hover:bg-[#d45a4f]/20"
                        >
                          <Trash2 className="h-3 w-3" />
                          Delete
                        </button>
                      )}
                    </>
                  );
                })()}
                <button
                  type="button"
                  onClick={() => setLightboxIndex(null)}
                  className="rounded-lg p-1 text-[#b9b2a7] hover:bg-[#1d1b18] hover:text-[#f4f1ec]"
                  aria-label="Close lightbox"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            <div className="relative flex min-h-0 flex-1 items-center justify-center bg-black p-3">
              <img
                src={galleryItems[lightboxIndex].src}
                alt={galleryItems[lightboxIndex].label}
                className="max-h-[70vh] w-auto max-w-full rounded object-contain"
              />
              {galleryItems.length > 1 && (
                <>
                  <button
                    type="button"
                    onClick={() =>
                      setLightboxIndex((lightboxIndex - 1 + galleryItems.length) % galleryItems.length)
                    }
                    className="absolute left-3 top-1/2 -translate-y-1/2 rounded-full border border-[#3a342c] bg-[#151412]/85 p-2 text-[#f4f1ec] hover:border-[#e87a3d]"
                    aria-label="Previous image"
                  >
                    <ChevronLeft className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setLightboxIndex((lightboxIndex + 1) % galleryItems.length)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 rounded-full border border-[#3a342c] bg-[#151412]/85 p-2 text-[#f4f1ec] hover:border-[#e87a3d]"
                    aria-label="Next image"
                  >
                    <ChevronRight className="h-4 w-4" />
                  </button>
                </>
              )}
            </div>

            {galleryItems[lightboxIndex].ocrText.trim() && (
              <div className="border-t border-[#2b2722] bg-[#1d1b18] px-4 py-3 text-xs text-[#b9b2a7]">
                <span className="mr-2 font-semibold text-[#d8d1c7]">Detected Text:</span>
                {galleryItems[lightboxIndex].ocrText.trim()}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
