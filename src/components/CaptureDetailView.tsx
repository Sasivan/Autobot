import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Code2,
  Database,
  Download,
  ExternalLink,
  Eye,
  FileCode2,
  FileText,
  FileUp,
  Film,
  Globe,
  Layers,
  Loader2,
  Play,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  Sparkles,
  Tag,
  Workflow,
  X,
} from 'lucide-react';
import type {
  CaptureRecord,
  MediaAnalysisRecord,
  PipelineRunRecord,
  PipelineStage,
  RepoDocExtractionRecord,
  SourceMetadataRecord,
  SourceRecord,
  UnderstandingRecord,
  VisualAnalysisRecord,
  WebExtractionRecord,
} from '../types';

interface Props {
  captureId: number;
  onBack: () => void;
  onOpenReel: (shortcode: string) => void;
}

type DetailTab =
  | 'overview'
  | 'metadata'
  | 'web'
  | 'media'
  | 'visual'
  | 'repo_doc'
  | 'understanding'
  | 'runs'
  | 'errors'
  | 'stage2'
  | 'raw';

interface ErrorEventLike {
  id: number;
  stage?: string | null;
  category?: string | null;
  error_code?: string | null;
  outcome_kind?: string | null;
  severity?: string | null;
  resolution_status?: string | null;
  http_status?: number | null;
  provider?: string | null;
  retryable?: boolean | number | null;
  root_cause?: string | null;
  actionable_hint?: string | null;
  original_message?: string | null;
  raw_message?: string | null;
  occurred_at?: number | null;
  created_at?: number | null;
  [key: string]: unknown;
}

interface UniversalAttachmentLike {
  filename?: string | null;
  saved_filename?: string | null;
  local_filename?: string | null;
  url?: string | null;
  original_url?: string | null;
  media_type?: string | null;
  mime_type?: string | null;
  content_type?: string | null;
  status?: string | null;
  download_status?: string | null;
  bytes?: number | null;
  size_bytes?: number | null;
  width?: number | null;
  height?: number | null;
  order_index?: number | null;
  error?: string | null;
  last_error?: string | null;
  provenance?: string | null;
  [key: string]: unknown;
}

interface UniversalMediaLike {
  id?: number;
  source_id?: number;
  status?: string;
  extraction_status?: string;
  adapter?: string | null;
  provider?: string | null;
  title?: string | null;
  description?: string | null;
  author?: string | null;
  text_content?: string | null;
  attachments?: UniversalAttachmentLike[];
  missing_attachments?: unknown[];
  last_error?: string | null;
  updated_at?: number | null;
  [key: string]: unknown;
}

interface CaptureFullResponse {
  ok: boolean;
  capture: CaptureRecord;
  source: SourceRecord | null;
  metadata: SourceMetadataRecord | null;
  media: MediaAnalysisRecord | null;
  universal_media: UniversalMediaLike | null;
  visual: VisualAnalysisRecord | null;
  web: WebExtractionRecord | null;
  repo_doc: RepoDocExtractionRecord | null;
  understanding: UnderstandingRecord | null;
  pipeline_runs: PipelineRunRecord[];
  errors: ErrorEventLike[];
  errors_total: number;
  stage2: {
    explicit_discovery: Record<string, unknown> | null;
    entity_recognition: Record<string, unknown> | null;
    implicit_discovery: Record<string, unknown> | null;
    classification: Record<string, unknown> | null;
  };
}

const STATUS_BADGE: Record<string, string> = {
  completed: 'border-[#4ea876]/40 bg-[#4ea876]/10 text-[#4ea876]',
  extracted: 'border-[#4ea876]/40 bg-[#4ea876]/10 text-[#4ea876]',
  cached: 'border-[#4ea876]/40 bg-[#4ea876]/10 text-[#4ea876]',
  captured: 'border-[#4ea876]/40 bg-[#4ea876]/10 text-[#4ea876]',
  linked_instagram: 'border-[#4ea876]/40 bg-[#4ea876]/10 text-[#4ea876]',
  supported: 'border-[#4ea876]/40 bg-[#4ea876]/10 text-[#4ea876]',
  partial: 'border-[#d9a043]/40 bg-[#d9a043]/10 text-[#d9a043]',
  limited: 'border-[#d9a043]/40 bg-[#d9a043]/10 text-[#d9a043]',
  blocked: 'border-[#d9a043]/40 bg-[#d9a043]/10 text-[#d9a043]',
  unavailable: 'border-[#5a534a] bg-[#24211d] text-[#b9b2a7]',
  insufficient_content: 'border-[#5a534a] bg-[#24211d] text-[#b9b2a7]',
  skipped: 'border-[#332f29] bg-[#151412] text-[#847d73]',
  pending: 'border-[#332f29] bg-[#151412] text-[#847d73]',
  running: 'border-[#e87a3d]/40 bg-[#e87a3d]/10 text-[#e87a3d]',
  failed: 'border-[#d45a4f]/40 bg-[#d45a4f]/10 text-[#d45a4f]',
  unsupported: 'border-[#d45a4f]/40 bg-[#d45a4f]/10 text-[#d45a4f]',
};

const STAGE_SHORT: Record<string, string> = {
  capture: '1A',
  classify: '1B',
  metadata: '1C',
  media: '1D',
  visual: '1E',
  web: '1F',
  repo_doc: '1G',
  understanding: '1H',
};

function badgeClass(status: string | null | undefined): string {
  const key = String(status || 'pending').toLowerCase();
  return STATUS_BADGE[key] || STATUS_BADGE.pending;
}

function formatTs(ts: number | string | null | undefined): string {
  if (!ts) return '—';
  const d = typeof ts === 'number' ? new Date(ts < 1e12 ? ts * 1000 : ts) : new Date(ts);
  if (Number.isNaN(d.getTime())) return String(ts);
  return d.toLocaleString([], {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function formatBytes(bytes: number | null | undefined): string {
  if (bytes == null || !Number.isFinite(bytes)) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatDuration(seconds: number | null | undefined): string {
  if (seconds == null || !Number.isFinite(seconds)) return '—';
  const s = Math.max(0, Math.round(seconds));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return m > 0 ? `${m}m ${rem}s` : `${rem}s`;
}

function safeHttpUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const u = new URL(raw);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.toString() : null;
  } catch {
    return null;
  }
}

function safeMediaSrc(raw: string | null | undefined): string | null {
  if (!raw) return null;
  if (raw.startsWith('/')) return raw;
  return safeHttpUrl(raw);
}

const KeyValueRow: React.FC<{ label: string; value: React.ReactNode; mono?: boolean }> = ({ label, value, mono }) => (
  <div className="flex flex-col gap-0.5 border-b border-[#332f29]/50 py-2 text-[11px] last:border-b-0 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
    <span className="shrink-0 text-[#847d73]">{label}</span>
    <span className={`min-w-0 break-all text-[#f4f1ec] sm:text-right ${mono ? 'font-mono' : ''}`}>
      {value === null || value === undefined || value === '' ? '—' : value}
    </span>
  </div>
);

const RawJsonPanel: React.FC<{ title?: string; data: unknown; defaultOpen?: boolean }> = ({
  title = 'Raw JSON data',
  data,
  defaultOpen = false,
}) => {
  const [open, setOpen] = useState(defaultOpen);
  if (data === null || data === undefined) return null;
  return (
    <div className="rounded-xl border border-[#332f29] bg-[#151412]">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-[11px] font-medium text-[#b9b2a7] hover:text-[#f4f1ec]"
      >
        <span className="inline-flex items-center gap-1.5">
          <Code2 className="h-3.5 w-3.5 text-[#e87a3d]" />
          {title}
        </span>
        {open ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
      </button>
      {open && (
        <pre className="max-h-[480px] overflow-auto border-t border-[#332f29] p-3 font-mono text-[10px] leading-relaxed text-[#b9b2a7]">
          {JSON.stringify(data, null, 2)}
        </pre>
      )}
    </div>
  );
};

const EmptyState: React.FC<{ title: string; subtitle: string }> = ({ title, subtitle }) => (
  <div className="rounded-2xl border border-dashed border-[#332f29] bg-[#151412]/70 px-6 py-10 text-center">
    <p className="text-xs font-medium text-[#f4f1ec]">{title}</p>
    <p className="mt-1 text-[11px] text-[#847d73]">{subtitle}</p>
  </div>
);

export const CaptureDetailView: React.FC<Props> = ({ captureId, onBack, onOpenReel }) => {
  const [data, setData] = useState<CaptureFullResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [activeTab, setActiveTab] = useState<DetailTab>('overview');
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'warn' | 'error'; text: string } | null>(null);
  const [expandedRunId, setExpandedRunId] = useState<number | null>(null);

  // Manual import modal
  const [showImport, setShowImport] = useState(false);
  const [importTitle, setImportTitle] = useState('');
  const [importAuthor, setImportAuthor] = useState('');
  const [importContent, setImportContent] = useState('');
  const [importMethod, setImportMethod] = useState<'user_paste' | 'user_file'>('user_paste');

  const loadFull = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    setError('');
    try {
      let res = await fetch(`/api/captures/${captureId}/full`);
      // Retry once automatically on transient restart/proxy/lock 502/503/504
      if (res.status === 502 || res.status === 503 || res.status === 504) {
        await new Promise((r) => setTimeout(r, 900));
        res = await fetch(`/api/captures/${captureId}/full`);
      }
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        const hint =
          res.status === 503 || res.status === 502 || res.status === 504
            ? ' The backend was temporarily busy or restarting — click Retry in a moment.'
            : '';
        setError((json.error || `Failed to load capture #${captureId} (HTTP ${res.status}).`) + hint);
        return;
      }
      setData(json as CaptureFullResponse);
      if (Array.isArray(json.pipeline_runs) && json.pipeline_runs.length > 0) {
        setExpandedRunId((prev) => prev ?? json.pipeline_runs[0].id);
      }
    } catch (err) {
      setError(`Could not reach API: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      if (!silent) setLoading(false);
    }
  }, [captureId]);

  useEffect(() => {
    setActiveTab('overview');
    setExpandedRunId(null);
    void loadFull(false);
  }, [loadFull]);

  const handleRunPipeline = useCallback(async (force: boolean) => {
    if (busyAction) return;
    setBusyAction(force ? 'force' : 'run');
    setFeedback(null);
    try {
      const res = await fetch(`/api/pipeline/run/${captureId}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ force }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setFeedback({ kind: 'error', text: json.error || `Pipeline run failed (HTTP ${res.status}).` });
        return;
      }
      const run = json.run as PipelineRunRecord | undefined;
      setFeedback({
        kind: run?.status === 'completed' ? 'ok' : run?.status === 'failed' ? 'error' : 'warn',
        text: run
          ? `Run #${run.id} finished: ${run.status} in ${run.duration_ms}ms${json.idempotent_hit ? ' (reused completed run)' : ''}.`
          : 'Pipeline run finished.',
      });
      await loadFull(true);
      if (run) setExpandedRunId(run.id);
    } catch (err) {
      setFeedback({ kind: 'error', text: `Request failed: ${err instanceof Error ? err.message : String(err)}` });
    } finally {
      setBusyAction(null);
    }
  }, [busyAction, captureId, loadFull]);

  const handleRetryRun = useCallback(async (runId: number, stage?: PipelineStage) => {
    if (busyAction) return;
    const key = `retry:${runId}:${stage || 'all'}`;
    setBusyAction(key);
    setFeedback(null);
    try {
      const res = await fetch(`/api/pipeline/runs/${runId}/retry`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ stage: stage || undefined, force: Boolean(stage) }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setFeedback({ kind: 'error', text: json.error || `Retry failed (HTTP ${res.status}).` });
        return;
      }
      setFeedback({
        kind: json.run?.status === 'completed' ? 'ok' : json.run?.status === 'failed' ? 'error' : 'warn',
        text: `Retried Run #${runId}${stage ? ` from ${STAGE_SHORT[stage] || stage}` : ''} → ${json.run?.status || 'done'}.`,
      });
      await loadFull(true);
    } catch (err) {
      setFeedback({ kind: 'error', text: `Retry failed: ${err instanceof Error ? err.message : String(err)}` });
    } finally {
      setBusyAction(null);
    }
  }, [busyAction, loadFull]);

  const handleRetryAttachments = useCallback(async (sourceId: number) => {
    if (busyAction) return;
    setBusyAction('retry-attachments');
    setFeedback(null);
    try {
      const res = await fetch(`/api/media-lab/${sourceId}/universal/retry-attachments`, {
        method: 'POST',
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setFeedback({ kind: 'error', text: json.error || `Retry attachments failed (HTTP ${res.status}).` });
        return;
      }
      setFeedback({ kind: 'ok', text: 'Retried missing attachments.' });
      await loadFull(true);
    } catch (err) {
      setFeedback({ kind: 'error', text: `Retry failed: ${err instanceof Error ? err.message : String(err)}` });
    } finally {
      setBusyAction(null);
    }
  }, [busyAction, loadFull]);

  const handleImportSubmit = useCallback(async (e: React.FormEvent) => {
    e.preventDefault();
    if (busyAction || importContent.trim().length < 10) {
      setFeedback({ kind: 'error', text: 'Paste or load at least 10 characters of content before importing.' });
      return;
    }
    setBusyAction('import');
    setFeedback(null);
    try {
      const res = await fetch(`/api/captures/${captureId}/manual-content`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: importTitle.trim() || undefined,
          author: importAuthor.trim() || undefined,
          content: importContent.trim(),
          source_method: importMethod,
          run_understanding: true,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setFeedback({ kind: 'error', text: json.error || `Manual import failed (HTTP ${res.status}).` });
        return;
      }
      setFeedback({
        kind: 'ok',
        text: `Imported ${json.word_count} words into Capture #${captureId}${json.understanding?.status ? ` — Understanding: ${json.understanding.status}` : ''}.`,
      });
      setShowImport(false);
      setImportContent('');
      await loadFull(true);
    } catch (err) {
      setFeedback({ kind: 'error', text: `Import failed: ${err instanceof Error ? err.message : String(err)}` });
    } finally {
      setBusyAction(null);
    }
  }, [busyAction, captureId, importAuthor, importContent, importMethod, importTitle, loadFull]);

  const handleImportFile = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setImportContent(reader.result.slice(0, 100_000));
        setImportMethod('user_file');
        if (!importTitle.trim()) setImportTitle(file.name.replace(/\.[^.]+$/, ''));
      }
    };
    reader.readAsText(file);
  }, [importTitle]);

  if (loading) {
    return (
      <div className="mx-auto flex max-w-6xl items-center justify-center px-4 py-20 text-xs text-[#847d73]">
        <Loader2 className="mr-2 h-4 w-4 animate-spin text-[#e87a3d]" />
        Loading all data for capture #{captureId}...
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="mx-auto max-w-4xl space-y-4 px-4 py-8">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1.5 rounded-xl border border-[#332f29] bg-[#1d1b18] px-3 py-1.5 text-xs text-[#b9b2a7] hover:border-[#e87a3d]/60 hover:text-[#f4f1ec]"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back to Pipeline Lab
        </button>
        <div className="rounded-2xl border border-[#d45a4f]/40 bg-[#d45a4f]/10 p-5 text-xs text-[#f4f1ec] space-y-3">
          <p>{error || `Capture #${captureId} was not found.`}</p>
          <button
            type="button"
            onClick={() => void loadFull(false)}
            className="inline-flex items-center gap-1.5 rounded-xl border border-[#332f29] bg-[#1d1b18] px-3 py-1.5 text-xs text-[#f4f1ec] hover:border-[#e87a3d]"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Retry
          </button>
        </div>
      </div>
    );
  }

  const { capture, source, metadata, media, universal_media: univ, visual, web, repo_doc: repoDoc, understanding, pipeline_runs: runs, errors, stage2 } = data;
  const displayTitle =
    metadata?.title ||
    web?.title ||
    repoDoc?.title ||
    understanding?.headline ||
    capture.title ||
    capture.original_filename ||
    capture.original_url ||
    `Capture #${capture.id}`;
  const openUrl = safeHttpUrl(source?.normalized_url || metadata?.final_url || capture.original_url);
  const thumbSrc = safeMediaSrc(metadata?.thumbnail_url);
  const latestRun = runs[0] || null;
  const manifest = (metadata?.extra as Record<string, unknown> | undefined)?.media_manifest ||
    (web?.structure as unknown as Record<string, unknown> | undefined)?.media_manifest ||
    null;

  const stage2Count = [
    stage2.explicit_discovery,
    stage2.entity_recognition,
    stage2.implicit_discovery,
    stage2.classification,
  ].filter(Boolean).length;

  const attachments: UniversalAttachmentLike[] = Array.isArray(univ?.attachments) ? univ!.attachments! : [];

  const stageSummaryCards: { code: string; label: string; status: string; tab: DetailTab; detail: string }[] = [
    { code: '1A', label: 'Capture', status: capture.status || 'captured', tab: 'overview', detail: capture.input_kind },
    { code: '1B', label: 'Classify', status: source?.support_status || (source ? 'supported' : 'pending'), tab: 'overview', detail: source ? `${source.platform} · ${source.source_type}` : 'unclassified' },
    { code: '1C', label: 'Metadata', status: metadata?.status || 'pending', tab: 'metadata', detail: metadata?.provider || '—' },
    { code: '1F', label: 'Web / Social', status: web?.status || 'pending', tab: 'web', detail: web ? `${web.word_count} words` : '—' },
    { code: '1D', label: 'Media / ASR', status: media?.status || (univ?.status ? String(univ.status) : 'pending'), tab: 'media', detail: media?.asr_status || (attachments.length ? `${attachments.length} file(s)` : '—') },
    { code: '1E', label: 'Visual / OCR', status: visual?.status || 'pending', tab: 'visual', detail: visual ? `${visual.kept_frames_count} frame(s)` : '—' },
    { code: '1G', label: 'Repo / Doc', status: repoDoc?.status || 'pending', tab: 'repo_doc', detail: repoDoc ? `${repoDoc.word_count} words` : '—' },
    { code: '1H', label: 'Understanding', status: understanding?.status || 'pending', tab: 'understanding', detail: understanding ? `${understanding.topics.length} topics` : '—' },
  ];

  const tabs: { id: DetailTab; label: string; icon: React.ComponentType<{ className?: string }>; badge?: string | number }[] = [
    { id: 'overview', label: 'Overview', icon: Layers },
    { id: 'metadata', label: 'Metadata (1C)', icon: Tag, badge: metadata ? metadata.status : undefined },
    { id: 'web', label: 'Web & Social (1F)', icon: Globe, badge: web ? `${web.word_count}w` : undefined },
    { id: 'media', label: 'Media & ASR (1D)', icon: Film, badge: attachments.length ? `${attachments.length} files` : media?.status },
    { id: 'visual', label: 'Visual & OCR (1E)', icon: Eye, badge: visual ? `${visual.kept_frames_count}f` : undefined },
    { id: 'repo_doc', label: 'Repo & Doc (1G)', icon: FileCode2, badge: repoDoc?.status },
    { id: 'understanding', label: 'Understanding (1H)', icon: Sparkles, badge: understanding?.status },
    { id: 'runs', label: 'Pipeline Runs', icon: Workflow, badge: runs.length },
    { id: 'errors', label: 'Errors & Logs', icon: ShieldAlert, badge: errors.length },
    ...(stage2Count > 0 ? [{ id: 'stage2' as DetailTab, label: 'Stage 2 Data', icon: Database, badge: stage2Count }] : []),
    { id: 'raw', label: 'All Raw JSON', icon: Code2 },
  ];

  return (
    <div className="mx-auto max-w-6xl space-y-4 px-3 py-5 sm:px-4 sm:py-6">
      {/* Top Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1.5 rounded-xl border border-[#332f29] bg-[#1d1b18] px-3 py-1.5 text-xs font-medium text-[#b9b2a7] hover:border-[#e87a3d]/60 hover:text-[#f4f1ec]"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back to Pipeline Lab
        </button>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={Boolean(busyAction)}
            onClick={() => void handleRunPipeline(false)}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[#e87a3d] px-3 py-1.5 text-xs font-semibold text-[#151412] hover:bg-[#f08b53] disabled:opacity-50"
          >
            {busyAction === 'run' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
            Run Pipeline
          </button>
          <button
            type="button"
            disabled={Boolean(busyAction)}
            onClick={() => void handleRunPipeline(true)}
            className="inline-flex items-center gap-1.5 rounded-xl border border-[#332f29] bg-[#1d1b18] px-3 py-1.5 text-xs text-[#b9b2a7] hover:border-[#e87a3d]/60 hover:text-[#f4f1ec] disabled:opacity-50"
          >
            {busyAction === 'force' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RotateCcw className="h-3.5 w-3.5" />}
            Force Re-run
          </button>
          <button
            type="button"
            disabled={Boolean(busyAction)}
            onClick={() => {
              setImportTitle(displayTitle);
              setImportAuthor(metadata?.author || web?.author || '');
              setShowImport(true);
            }}
            className="inline-flex items-center gap-1.5 rounded-xl border border-[#332f29] bg-[#1d1b18] px-3 py-1.5 text-xs text-[#b9b2a7] hover:border-[#e87a3d]/60 hover:text-[#f4f1ec] disabled:opacity-50"
          >
            <FileUp className="h-3.5 w-3.5" />
            Import Text
          </button>
          <button
            type="button"
            onClick={() => void loadFull(false)}
            className="inline-flex items-center gap-1.5 rounded-xl border border-[#332f29] bg-[#1d1b18] px-3 py-1.5 text-xs text-[#b9b2a7] hover:border-[#e87a3d]/60 hover:text-[#f4f1ec]"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Refresh
          </button>
        </div>
      </div>

      {/* Hero Header */}
      <section className="rounded-2xl border border-[#332f29] bg-[#1d1b18] p-4 sm:p-5">
        <div className="flex flex-col gap-4 md:flex-row md:items-start">
          {thumbSrc && (
            <div className="h-28 w-full shrink-0 overflow-hidden rounded-xl border border-[#332f29] bg-[#151412] md:w-44">
              <img
                src={thumbSrc}
                alt={displayTitle}
                className="h-full w-full object-cover"
                loading="lazy"
              />
            </div>
          )}
          <div className="min-w-0 flex-1 space-y-2">
            <div className="flex flex-wrap items-center gap-2 text-[11px]">
              <span className="font-mono text-[#e87a3d]">Capture #{capture.id}</span>
              {source && <span className="font-mono text-[#847d73]">Source #{source.id}</span>}
              <span className="rounded border border-[#332f29] bg-[#151412] px-1.5 py-0.5 text-[10px] font-medium text-[#b9b2a7]">
                {source?.platform || capture.input_kind} · {source?.source_type || 'unclassified'}
              </span>
              {latestRun && (
                <span className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${badgeClass(latestRun.status)}`}>
                  Run #{latestRun.id}: {latestRun.status}
                </span>
              )}
              {capture.duplicate_count > 0 && (
                <span className="text-[10px] text-[#847d73]">
                  {capture.duplicate_count} duplicate hit(s)
                </span>
              )}
            </div>
            <h1 className="break-words text-lg font-semibold leading-snug text-[#f4f1ec]">
              {displayTitle}
            </h1>
            {(metadata?.description || understanding?.brief_summary || web?.excerpt) && (
              <p className="max-w-4xl text-xs leading-relaxed text-[#b9b2a7]">
                {understanding?.brief_summary || metadata?.description || web?.excerpt}
              </p>
            )}
            <div className="flex flex-wrap items-center gap-3 pt-1 text-[11px] text-[#847d73]">
              {openUrl && (
                <a
                  href={openUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex max-w-full items-center gap-1 text-[#e87a3d] hover:underline"
                >
                  <ExternalLink className="h-3 w-3 shrink-0" />
                  <span className="truncate">{openUrl}</span>
                </a>
              )}
              {capture.input_kind === 'file' && capture.stored_filename && (
                <a
                  href={`/api/captures/${capture.id}/file`}
                  className="inline-flex items-center gap-1 text-[#e87a3d] hover:underline"
                >
                  <Download className="h-3 w-3" />
                  Download {capture.original_filename || capture.stored_filename}
                </a>
              )}
              {capture.linked_shortcode && (
                <button
                  type="button"
                  onClick={() => onOpenReel(capture.linked_shortcode!)}
                  className="inline-flex items-center gap-1 rounded border border-[#332f29] bg-[#151412] px-2 py-0.5 text-[10px] text-[#f4f1ec] hover:border-[#e87a3d]"
                >
                  <Layers className="h-3 w-3 text-[#e87a3d]" />
                  Open Reel {capture.linked_shortcode}
                </button>
              )}
              <span>Captured {formatTs(capture.created_at)}</span>
            </div>
          </div>
        </div>

        {/* Stage 1A–1H Quick Matrix */}
        <div className="mt-4 grid grid-cols-2 gap-2 border-t border-[#332f29]/70 pt-3 sm:grid-cols-4 lg:grid-cols-8">
          {stageSummaryCards.map((card) => (
            <button
              key={card.code}
              type="button"
              onClick={() => setActiveTab(card.tab)}
              className={`rounded-xl border px-2.5 py-2 text-left transition hover:border-[#e87a3d]/70 ${badgeClass(card.status)}`}
            >
              <div className="flex items-center justify-between gap-1 font-mono text-[10px]">
                <span className="font-semibold">{card.code}</span>
                <span className="truncate opacity-80">{card.status}</span>
              </div>
              <div className="mt-0.5 truncate text-[11px] font-medium text-[#f4f1ec]">{card.label}</div>
              <div className="truncate text-[10px] text-[#b9b2a7]">{card.detail}</div>
            </button>
          ))}
        </div>

        {feedback && (
          <div
            role="status"
            className={`mt-3 flex items-start gap-2 rounded-lg border px-3 py-2 text-xs ${
              feedback.kind === 'ok'
                ? 'border-[#4ea876]/40 bg-[#4ea876]/10 text-[#4ea876]'
                : feedback.kind === 'warn'
                  ? 'border-[#d9a043]/40 bg-[#d9a043]/10 text-[#d9a043]'
                  : 'border-[#d45a4f]/40 bg-[#d45a4f]/10 text-[#d45a4f]'
            }`}
          >
            {feedback.kind === 'ok' ? (
              <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            ) : feedback.kind === 'warn' ? (
              <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            ) : (
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            )}
            <span>{feedback.text}</span>
          </div>
        )}
      </section>

      {/* Tabs */}
      <nav className="flex flex-wrap gap-1.5 rounded-2xl border border-[#332f29] bg-[#1d1b18] p-2">
        {tabs.map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl border px-2.5 py-1.5 text-[11px] font-medium transition ${
                active
                  ? 'border-[#e87a3d] bg-[#e87a3d]/15 text-[#e87a3d]'
                  : 'border-transparent bg-[#151412] text-[#b9b2a7] hover:border-[#332f29] hover:text-[#f4f1ec]'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              <span>{tab.label}</span>
              {tab.badge !== undefined && tab.badge !== null && tab.badge !== '' && (
                <span className="rounded bg-[#24211d] px-1 py-0.5 font-mono text-[9px] text-[#b9b2a7]">
                  {tab.badge}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      {/* Tab Body */}
      <section className="space-y-4">
        {/* OVERVIEW */}
        {activeTab === 'overview' && (
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <div className="rounded-2xl border border-[#332f29] bg-[#1d1b18] p-4">
              <h2 className="mb-2 text-xs font-semibold text-[#f4f1ec]">Capture Record (Stage 1A)</h2>
              <KeyValueRow label="Capture ID" value={`#${capture.id}`} mono />
              <KeyValueRow label="Input kind" value={capture.input_kind} />
              <KeyValueRow label="Status" value={capture.status} />
              <KeyValueRow label="Capture source" value={capture.capture_source} />
              <KeyValueRow label="Original URL" value={capture.original_url} mono />
              <KeyValueRow label="Filename" value={capture.original_filename} mono />
              <KeyValueRow label="MIME type" value={capture.mime_type} mono />
              <KeyValueRow label="File size" value={formatBytes(capture.file_size_bytes)} mono />
              <KeyValueRow label="SHA-256" value={capture.file_sha256} mono />
              <KeyValueRow label="Capture key" value={capture.capture_key} mono />
              <KeyValueRow label="Notes" value={capture.notes} />
              <KeyValueRow label="Created" value={formatTs(capture.created_at)} />
              <KeyValueRow label="Updated" value={formatTs(capture.updated_at)} />
            </div>

            <div className="rounded-2xl border border-[#332f29] bg-[#1d1b18] p-4">
              <h2 className="mb-2 text-xs font-semibold text-[#f4f1ec]">Source Classification (Stage 1B)</h2>
              {source ? (
                <>
                  <KeyValueRow label="Source ID" value={`#${source.id}`} mono />
                  <KeyValueRow label="Platform" value={source.platform} />
                  <KeyValueRow label="Source type" value={source.source_type} />
                  <KeyValueRow label="Support status" value={source.support_status} />
                  <KeyValueRow label="Confidence" value={`${Math.round((source.confidence || 0) * 100)}%`} mono />
                  <KeyValueRow label="Method" value={source.classification_method} mono />
                  <KeyValueRow label="Normalized URL" value={source.normalized_url} mono />
                  <KeyValueRow label="Canonical key" value={source.canonical_key} mono />
                  <KeyValueRow label="Tracking params removed" value={source.tracking_params_removed?.join(', ') || 'None'} mono />
                  <KeyValueRow label="Uncertainty note" value={source.uncertainty_note} />
                  <div className="mt-3 flex flex-wrap gap-1.5">
                    {Object.entries(source.capabilities || {}).map(([k, v]) => (
                      <span
                        key={k}
                        className={`rounded border px-1.5 py-0.5 font-mono text-[10px] ${
                          v
                            ? 'border-[#4ea876]/40 bg-[#4ea876]/10 text-[#4ea876]'
                            : 'border-[#332f29] bg-[#151412] text-[#6c655c]'
                        }`}
                      >
                        {k.replace(/^supports_/, '')}: {v ? 'yes' : 'no'}
                      </span>
                    ))}
                  </div>
                </>
              ) : (
                <EmptyState title="Not classified yet" subtitle="Run the pipeline to classify this capture in Stage 1B." />
              )}
            </div>

            {understanding && (
              <div className="rounded-2xl border border-[#332f29] bg-[#1d1b18] p-4 lg:col-span-2">
                <div className="mb-2 flex items-center justify-between gap-2">
                  <h2 className="text-xs font-semibold text-[#f4f1ec]">Understanding Snapshot (Stage 1H)</h2>
                  <button
                    type="button"
                    onClick={() => setActiveTab('understanding')}
                    className="text-[11px] text-[#e87a3d] hover:underline"
                  >
                    Open full analysis
                  </button>
                </div>
                {understanding.brief_summary && (
                  <p className="text-xs leading-relaxed text-[#f4f1ec]">{understanding.brief_summary}</p>
                )}
                {understanding.insights?.key_points?.length > 0 && (
                  <ul className="mt-3 list-disc space-y-1 pl-5 text-xs text-[#b9b2a7]">
                    {understanding.insights.key_points.slice(0, 6).map((pt, idx) => (
                      <li key={idx}>{pt}</li>
                    ))}
                  </ul>
                )}
                {understanding.topics?.length > 0 && (
                  <div className="mt-3 flex flex-wrap gap-1.5">
                    {understanding.topics.slice(0, 10).map((t) => (
                      <span
                        key={t.topic}
                        className="rounded border border-[#e87a3d]/30 bg-[#e87a3d]/10 px-2 py-0.5 text-[10px] text-[#e87a3d]"
                      >
                        {t.topic} ({t.score.toFixed(2)})
                      </span>
                    ))}
                  </div>
                )}
              </div>
            )}

            {manifest && (
              <div className="rounded-2xl border border-[#332f29] bg-[#1d1b18] p-4 lg:col-span-2">
                <h2 className="mb-2 text-xs font-semibold text-[#f4f1ec]">Discovered Media Manifest (1C + 1F)</h2>
                <RawJsonPanel title="View discovered media manifest JSON" data={manifest} defaultOpen />
              </div>
            )}
          </div>
        )}

        {/* METADATA (1C) */}
        {activeTab === 'metadata' && (
          metadata ? (
            <div className="space-y-4">
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                <div className="rounded-2xl border border-[#332f29] bg-[#1d1b18] p-4">
                  <h2 className="mb-2 text-xs font-semibold text-[#f4f1ec]">Extracted Metadata</h2>
                  <KeyValueRow label="Status" value={metadata.status} />
                  <KeyValueRow label="Provider" value={metadata.provider} mono />
                  <KeyValueRow label="Title" value={metadata.title} />
                  <KeyValueRow label="Description" value={metadata.description} />
                  <KeyValueRow label="Author" value={metadata.author} />
                  <KeyValueRow label="Author URL" value={metadata.author_url} mono />
                  <KeyValueRow label="Site name" value={metadata.site_name} />
                  <KeyValueRow label="Canonical URL" value={metadata.canonical_url} mono />
                  <KeyValueRow label="Final URL" value={metadata.final_url} mono />
                  <KeyValueRow label="Published at" value={metadata.published_at} />
                  <KeyValueRow label="Language" value={metadata.language} />
                  <KeyValueRow label="HTTP status" value={metadata.http_status} mono />
                  <KeyValueRow label="Duration" value={formatDuration(metadata.duration_seconds)} mono />
                  <KeyValueRow label="Dimensions" value={metadata.width && metadata.height ? `${metadata.width} × ${metadata.height}` : null} mono />
                  <KeyValueRow label="MIME / Size" value={[metadata.mime_type, metadata.file_size_bytes != null ? formatBytes(metadata.file_size_bytes) : null].filter(Boolean).join(' · ')} mono />
                  <KeyValueRow label="Attempts" value={metadata.attempt_count} mono />
                  <KeyValueRow label="Last checked" value={formatTs(metadata.last_checked_at)} />
                  <KeyValueRow label="Last error" value={metadata.last_error} />
                </div>

                <div className="space-y-4">
                  <div className="rounded-2xl border border-[#332f29] bg-[#1d1b18] p-4">
                    <h2 className="mb-2 text-xs font-semibold text-[#f4f1ec]">Field Provenance</h2>
                    {Object.keys(metadata.provenance || {}).length > 0 ? (
                      Object.entries(metadata.provenance).map(([k, v]) => (
                        <KeyValueRow key={k} label={k} value={String(v)} mono />
                      ))
                    ) : (
                      <p className="text-[11px] text-[#847d73]">No provenance entries recorded.</p>
                    )}
                  </div>
                  <RawJsonPanel title="Metadata extra & diagnostics JSON" data={metadata.extra} defaultOpen />
                </div>
              </div>
              <RawJsonPanel title="Complete Metadata (1C) JSON" data={metadata} />
            </div>
          ) : (
            <EmptyState title="No Stage 1C metadata recorded yet" subtitle="Run the pipeline to extract metadata for this capture." />
          )
        )}

        {/* WEB & SOCIAL (1F) */}
        {activeTab === 'web' && (
          web ? (
            <div className="space-y-4">
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
                <div className="rounded-2xl border border-[#332f29] bg-[#1d1b18] p-4 lg:col-span-2 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h2 className="text-xs font-semibold text-[#f4f1ec]">Extracted Text & Content</h2>
                    <span className="font-mono text-[10px] text-[#847d73]">
                      {web.word_count} words · {web.reading_time_min} min read · {web.provider || '—'}
                    </span>
                  </div>
                  {web.last_error && (
                    <p className="rounded-lg border border-[#d9a043]/40 bg-[#d9a043]/10 px-3 py-2 text-[11px] text-[#d9a043]">
                      {web.last_error}
                    </p>
                  )}
                  <div className="max-h-[540px] overflow-y-auto whitespace-pre-wrap rounded-xl border border-[#332f29] bg-[#151412] p-3.5 text-xs leading-relaxed text-[#f4f1ec]">
                    {web.clean_text || web.excerpt || '(No text extracted)'}
                  </div>
                </div>

                <div className="space-y-4">
                  <div className="rounded-2xl border border-[#332f29] bg-[#1d1b18] p-4">
                    <h2 className="mb-2 text-xs font-semibold text-[#f4f1ec]">Web Metadata</h2>
                    <KeyValueRow label="Status" value={web.status} />
                    <KeyValueRow label="Provider" value={web.provider} mono />
                    <KeyValueRow label="Author" value={web.author} />
                    <KeyValueRow label="Site" value={web.site_name} />
                    <KeyValueRow label="Published" value={web.published_at} />
                    <KeyValueRow label="Language" value={web.language} />
                    <KeyValueRow label="HTTP status" value={web.http_status} mono />
                    <KeyValueRow label="Final URL" value={web.final_url} mono />
                    <KeyValueRow label="Paragraphs" value={web.structure?.paragraph_count} mono />
                    <KeyValueRow label="List items" value={web.structure?.list_item_count} mono />
                    <KeyValueRow label="Code blocks" value={web.structure?.code_block_count} mono />
                    <KeyValueRow label="Tables" value={web.structure?.table_count} mono />
                  </div>

                  {web.social_meta && (
                    <div className="rounded-2xl border border-[#332f29] bg-[#1d1b18] p-4">
                      <h2 className="mb-2 text-xs font-semibold text-[#f4f1ec]">Social Details</h2>
                      <KeyValueRow label="Platform" value={web.social_meta.platform} />
                      <KeyValueRow label="Handle" value={web.social_meta.handle} />
                      <KeyValueRow label="Subreddit" value={web.social_meta.subreddit} />
                      <KeyValueRow label="Score" value={web.social_meta.score} mono />
                      <KeyValueRow label="Comments" value={web.social_meta.num_comments} mono />
                      <KeyValueRow label="External link" value={web.social_meta.external_link} mono />
                    </div>
                  )}
                </div>
              </div>

              {web.social_meta?.comments?.length ? (
                <div className="rounded-2xl border border-[#332f29] bg-[#1d1b18] p-4">
                  <h2 className="mb-2 text-xs font-semibold text-[#f4f1ec]">
                    Comments ({web.social_meta.comments.length})
                  </h2>
                  <div className="max-h-96 space-y-2 overflow-y-auto">
                    {web.social_meta.comments.map((c, idx) => (
                      <div key={idx} className="rounded-xl border border-[#332f29] bg-[#151412] p-3 text-xs">
                        <div className="flex items-center justify-between gap-2 text-[10px] text-[#847d73]">
                          <span className="font-mono text-[#e87a3d]">{c.author}</span>
                          <span>{c.score != null ? `score ${c.score}` : ''} {c.created_at || ''}</span>
                        </div>
                        <p className="mt-1 whitespace-pre-wrap text-[#f4f1ec]">{c.body}</p>
                      </div>
                    ))}
                  </div>
                </div>
              ) : null}

              {web.links?.length > 0 && (
                <div className="rounded-2xl border border-[#332f29] bg-[#1d1b18] p-4">
                  <h2 className="mb-2 text-xs font-semibold text-[#f4f1ec]">Extracted Links ({web.links.length})</h2>
                  <div className="max-h-64 divide-y divide-[#332f29]/60 overflow-y-auto rounded-xl border border-[#332f29] bg-[#151412]">
                    {web.links.slice(0, 100).map((lnk, idx) => {
                      const href = safeHttpUrl(lnk.url);
                      return (
                        <div key={idx} className="flex items-center justify-between gap-3 px-3 py-1.5 text-[11px]">
                          <div className="min-w-0">
                            {href ? (
                              <a href={href} target="_blank" rel="noopener noreferrer" className="truncate text-[#e87a3d] hover:underline">
                                {lnk.text || lnk.url}
                              </a>
                            ) : (
                              <span className="truncate text-[#b9b2a7]">{lnk.text || lnk.url}</span>
                            )}
                          </div>
                          <span className="shrink-0 font-mono text-[10px] text-[#847d73]">{lnk.kind}</span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {web.media_refs?.length > 0 && (
                <div className="rounded-2xl border border-[#332f29] bg-[#1d1b18] p-4">
                  <h2 className="mb-2 text-xs font-semibold text-[#f4f1ec]">Media References ({web.media_refs.length})</h2>
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
                    {web.media_refs.slice(0, 16).map((ref, idx) => {
                      const src = safeHttpUrl(ref.url);
                      if (!src) return null;
                      return (
                        <a
                          key={idx}
                          href={src}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="overflow-hidden rounded-xl border border-[#332f29] bg-[#151412] hover:border-[#e87a3d]"
                        >
                          {ref.type === 'image' ? (
                            <img src={src} alt={ref.alt || ''} className="h-28 w-full object-cover" loading="lazy" />
                          ) : (
                            <div className="flex h-28 items-center justify-center font-mono text-[10px] uppercase text-[#b9b2a7]">
                              {ref.type}
                            </div>
                          )}
                          <div className="truncate px-2 py-1 text-[10px] text-[#847d73]">{ref.alt || ref.url}</div>
                        </a>
                      );
                    })}
                  </div>
                </div>
              )}

              <RawJsonPanel title="Complete Web & Social (1F) JSON" data={web} />
            </div>
          ) : (
            <EmptyState title="No Stage 1F web extraction recorded yet" subtitle="Run the pipeline or check whether this source is local/binary/repo." />
          )
        )}

        {/* MEDIA & ASR (1D) */}
        {activeTab === 'media' && (
          media || univ ? (
            <div className="space-y-4">
              {media && (
                <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                  <div className="rounded-2xl border border-[#332f29] bg-[#1d1b18] p-4">
                    <h2 className="mb-2 text-xs font-semibold text-[#f4f1ec]">Media Analysis & FFprobe (Stage 1D)</h2>
                    <KeyValueRow label="Status" value={media.status} />
                    <KeyValueRow label="Acquisition status" value={media.acquisition_status} />
                    <KeyValueRow label="Method" value={media.acquisition_method} mono />
                    <KeyValueRow label="ASR status" value={media.asr_status} />
                    <KeyValueRow label="ASR model" value={media.asr_model} mono />
                    <KeyValueRow label="Language" value={media.language} />
                    <KeyValueRow label="Duration" value={formatDuration(media.duration_seconds)} mono />
                    <KeyValueRow label="Has video / audio" value={`${media.has_video ? 'yes' : 'no'} / ${media.has_audio ? 'yes' : 'no'}`} />
                    <KeyValueRow label="Dimensions" value={media.width && media.height ? `${media.width} × ${media.height}` : null} mono />
                    <KeyValueRow label="Video / Audio codec" value={[media.probe?.video_codec, media.probe?.audio_codec].filter(Boolean).join(' / ')} mono />
                    <KeyValueRow label="Media / Audio size" value={`${formatBytes(media.media_size_bytes)} / ${formatBytes(media.audio_size_bytes)}`} mono />
                    <KeyValueRow label="Processing time" value={`${media.processing_ms} ms`} mono />
                    <KeyValueRow label="Last error" value={media.last_error} />
                    {media.audio_rel_path && source && (
                      <div className="mt-3">
                        <audio controls src={`/api/media-lab/${source.id}/audio`} className="w-full" />
                      </div>
                    )}
                  </div>

                  <div className="rounded-2xl border border-[#332f29] bg-[#1d1b18] p-4 space-y-3">
                    <h2 className="text-xs font-semibold text-[#f4f1ec]">Transcript & Segments</h2>
                    <div className="max-h-72 overflow-y-auto whitespace-pre-wrap rounded-xl border border-[#332f29] bg-[#151412] p-3 text-xs leading-relaxed text-[#f4f1ec]">
                      {media.transcript || '(No transcript available)'}
                    </div>
                    {media.stage_log?.length > 0 && (
                      <div className="space-y-1">
                        <div className="text-[11px] font-medium text-[#b9b2a7]">Stage Log</div>
                        <div className="divide-y divide-[#332f29]/60 rounded-xl border border-[#332f29] bg-[#151412]">
                          {media.stage_log.map((entry, idx) => (
                            <div key={idx} className="px-2.5 py-1.5 text-[10px]">
                              <div className="flex justify-between font-mono">
                                <span className="text-[#f4f1ec]">{entry.stage} ({entry.status})</span>
                                <span className="text-[#847d73]">{entry.duration_ms}ms</span>
                              </div>
                              <div className="text-[#847d73]">{entry.detail}</div>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {univ && (
                <div className="rounded-2xl border border-[#332f29] bg-[#1d1b18] p-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h2 className="text-xs font-semibold text-[#f4f1ec]">
                        Universal Media & Attachments ({attachments.length})
                      </h2>
                      <p className="text-[11px] text-[#847d73]">
                        Status: {String(univ.status || univ.extraction_status || '—')} · Adapter: {univ.adapter || univ.provider || '—'}
                      </p>
                    </div>
                    {source && (
                      <button
                        type="button"
                        disabled={Boolean(busyAction)}
                        onClick={() => void handleRetryAttachments(source.id)}
                        className="inline-flex items-center gap-1 rounded-lg border border-[#332f29] bg-[#151412] px-2.5 py-1 text-[10px] text-[#f4f1ec] hover:border-[#e87a3d] disabled:opacity-50"
                      >
                        <RotateCcw className="h-3 w-3" />
                        Retry Missing Attachments
                      </button>
                    )}
                  </div>

                  {attachments.length > 0 && (
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                      {attachments.map((att, idx) => {
                        const savedName = att.saved_filename || att.local_filename || att.filename;
                        const localSrc = source && savedName ? `/api/media-lab/${source.id}/attachment/${encodeURIComponent(savedName)}` : null;
                        const mime = String(att.mime_type || att.content_type || att.media_type || '').toLowerCase();
                        const st = String(att.download_status || att.status || 'unknown');
                        const isImg = mime.startsWith('image') || /\.(jpg|jpeg|png|webp|gif|avif)$/i.test(String(savedName || ''));
                        const isVid = mime.startsWith('video') || /\.(mp4|webm|mov|mkv)$/i.test(String(savedName || ''));
                        return (
                          <div key={idx} className="overflow-hidden rounded-xl border border-[#332f29] bg-[#151412]">
                            {localSrc && st === 'downloaded' && isImg && (
                              <img src={localSrc} alt={String(savedName)} className="h-36 w-full object-cover" loading="lazy" />
                            )}
                            {localSrc && st === 'downloaded' && isVid && (
                              <video controls src={localSrc} className="h-36 w-full bg-black object-contain" />
                            )}
                            <div className="space-y-1 p-2.5 text-[10px]">
                              <div className="flex items-center justify-between gap-2">
                                <span className="truncate font-mono text-[#f4f1ec]">#{att.order_index ?? idx + 1} {savedName || 'attachment'}</span>
                                <span className={`shrink-0 rounded border px-1 py-0.5 ${badgeClass(st)}`}>{st}</span>
                              </div>
                              <div className="text-[#847d73]">
                                {formatBytes(att.size_bytes ?? att.bytes)} {att.width && att.height ? `· ${att.width}×${att.height}` : ''}
                              </div>
                              {(att.original_url || att.url) && (
                                <a
                                  href={safeHttpUrl(att.original_url || att.url) || '#'}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="block truncate text-[#e87a3d] hover:underline"
                                >
                                  {att.original_url || att.url}
                                </a>
                              )}
                              {(att.error || att.last_error) && (
                                <p className="text-[#d9a043]">{att.error || att.last_error}</p>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                  <RawJsonPanel title="Universal media JSON" data={univ} />
                </div>
              )}

              {media && <RawJsonPanel title="Complete Media Analysis (1D) JSON" data={media} />}
            </div>
          ) : (
            <EmptyState title="No Stage 1D media analysis recorded yet" subtitle="If this page has no video or audio stream, Stage 1D skips cleanly." />
          )
        )}

        {/* VISUAL & OCR (1E) */}
        {activeTab === 'visual' && (
          visual ? (
            <div className="space-y-4">
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
                <div className="rounded-2xl border border-[#332f29] bg-[#1d1b18] p-4">
                  <h2 className="mb-2 text-xs font-semibold text-[#f4f1ec]">Visual Summary</h2>
                  <KeyValueRow label="Status" value={visual.status} />
                  <KeyValueRow label="Acquisition" value={visual.acquisition_status} />
                  <KeyValueRow label="Method" value={visual.acquisition_method} mono />
                  <KeyValueRow label="Strategy" value={visual.sampling_strategy} mono />
                  <KeyValueRow label="Frames kept / dropped" value={`${visual.kept_frames_count} / ${visual.dedup_dropped_count}`} mono />
                  <KeyValueRow label="Scene changes" value={visual.scene_changes_detected} mono />
                  <KeyValueRow label="OCR engine" value={visual.ocr_engine} mono />
                  <KeyValueRow label="Text density" value={visual.analysis_summary?.text_density} />
                  <KeyValueRow label="Total OCR words" value={visual.analysis_summary?.total_words} mono />
                  <KeyValueRow label="Last error" value={visual.last_error} />
                  {visual.analysis_summary?.dominant_palette?.length > 0 && (
                    <div className="mt-3 flex flex-wrap gap-1.5">
                      {visual.analysis_summary.dominant_palette.map((hex) => (
                        <span
                          key={hex}
                          className="inline-flex items-center gap-1 rounded border border-[#332f29] bg-[#151412] px-1.5 py-0.5 font-mono text-[10px] text-[#b9b2a7]"
                        >
                          <span className="h-2.5 w-2.5 rounded-sm border border-[#332f29]" style={{ backgroundColor: hex }} />
                          {hex}
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                <div className="rounded-2xl border border-[#332f29] bg-[#1d1b18] p-4 lg:col-span-2">
                  <h2 className="mb-2 text-xs font-semibold text-[#f4f1ec]">Combined OCR Text</h2>
                  <div className="max-h-72 overflow-y-auto whitespace-pre-wrap rounded-xl border border-[#332f29] bg-[#151412] p-3 text-xs leading-relaxed text-[#f4f1ec]">
                    {visual.combined_ocr_text || '(No OCR text detected)'}
                  </div>
                  {visual.detected_urls?.length > 0 && (
                    <div className="mt-3">
                      <div className="mb-1 text-[11px] font-medium text-[#b9b2a7]">URLs detected in frames</div>
                      <div className="flex flex-wrap gap-1.5">
                        {visual.detected_urls.map((u) => (
                          <span key={u} className="rounded border border-[#332f29] bg-[#151412] px-2 py-0.5 font-mono text-[10px] text-[#e87a3d]">
                            {u}
                          </span>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              </div>

              {visual.frames?.length > 0 && source && (
                <div className="rounded-2xl border border-[#332f29] bg-[#1d1b18] p-4">
                  <h2 className="mb-3 text-xs font-semibold text-[#f4f1ec]">Sampled Keyframes ({visual.frames.length})</h2>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                    {visual.frames.map((frame) => (
                      <div key={frame.index} className="overflow-hidden rounded-xl border border-[#332f29] bg-[#151412]">
                        <img
                          src={`/api/visual-lab/${source.id}/frame/${encodeURIComponent(frame.frame_filename)}`}
                          alt={`Frame ${frame.index}`}
                          className="h-44 w-full bg-black object-contain"
                          loading="lazy"
                        />
                        <div className="space-y-1 p-2.5 text-[10px]">
                          <div className="flex justify-between font-mono text-[#b9b2a7]">
                            <span>#{frame.index} · {(frame.at_ms / 1000).toFixed(1)}s</span>
                            <span>{frame.frame_kind}</span>
                          </div>
                          <div className="text-[#847d73]">
                            {frame.sample_reason} · {frame.word_count} words · brightness {frame.brightness_label}
                          </div>
                          {frame.ocr_text && (
                            <p className="max-h-24 overflow-y-auto whitespace-pre-wrap rounded bg-[#1d1b18] p-1.5 text-[#f4f1ec]">
                              {frame.ocr_text}
                            </p>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <RawJsonPanel title="Complete Visual & OCR (1E) JSON" data={visual} />
            </div>
          ) : (
            <EmptyState title="No Stage 1E visual/OCR analysis recorded yet" subtitle="If no visual asset or keyframe was found, Stage 1E skips cleanly." />
          )
        )}

        {/* REPO & DOC (1G) */}
        {activeTab === 'repo_doc' && (
          repoDoc ? (
            <div className="space-y-4">
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
                <div className="rounded-2xl border border-[#332f29] bg-[#1d1b18] p-4">
                  <h2 className="mb-2 text-xs font-semibold text-[#f4f1ec]">
                    {repoDoc.kind === 'repository' ? 'Repository Metadata' : 'Document Metadata'}
                  </h2>
                  <KeyValueRow label="Kind / Status" value={`${repoDoc.kind} · ${repoDoc.status}`} />
                  <KeyValueRow label="Provider" value={repoDoc.provider} mono />
                  <KeyValueRow label="Owner / Author" value={repoDoc.owner_or_author} />
                  <KeyValueRow label="Language" value={repoDoc.language} />
                  <KeyValueRow label="License" value={repoDoc.license} />
                  <KeyValueRow label="Words / Lines" value={`${repoDoc.word_count} / ${repoDoc.line_count}`} mono />
                  <KeyValueRow label="Pages / Files" value={`${repoDoc.page_count ?? '—'} / ${repoDoc.file_count}`} mono />
                  <KeyValueRow label="Size" value={formatBytes(repoDoc.file_size_bytes)} mono />
                  {repoDoc.repo_meta && (
                    <>
                      <KeyValueRow label="Stars / Forks" value={`${repoDoc.repo_meta.stars ?? '—'} / ${repoDoc.repo_meta.forks ?? '—'}`} mono />
                      <KeyValueRow label="Open issues" value={repoDoc.repo_meta.open_issues} mono />
                      <KeyValueRow label="Default branch" value={repoDoc.default_branch} mono />
                    </>
                  )}
                  <KeyValueRow label="Last error" value={repoDoc.last_error} />
                </div>

                <div className="rounded-2xl border border-[#332f29] bg-[#1d1b18] p-4 lg:col-span-2">
                  <h2 className="mb-2 text-xs font-semibold text-[#f4f1ec]">Extracted Content</h2>
                  <div className="max-h-[520px] overflow-y-auto whitespace-pre-wrap rounded-xl border border-[#332f29] bg-[#151412] p-3 font-mono text-[11px] leading-relaxed text-[#f4f1ec]">
                    {repoDoc.clean_text || repoDoc.excerpt || '(No text extracted)'}
                  </div>
                </div>
              </div>
              <RawJsonPanel title="Complete Repo & Doc (1G) JSON" data={repoDoc} />
            </div>
          ) : (
            <EmptyState title="No Stage 1G repo/document extraction recorded" subtitle="Only applies to repositories, PDFs, DOCX, Markdown, and other documents." />
          )
        )}

        {/* UNDERSTANDING (1H) */}
        {activeTab === 'understanding' && (
          understanding ? (
            <div className="space-y-4">
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                <div className="rounded-2xl border border-[#332f29] bg-[#1d1b18] p-4 space-y-3">
                  <h2 className="text-xs font-semibold text-[#f4f1ec]">Summaries</h2>
                  <div>
                    <div className="text-[10px] uppercase text-[#847d73]">Headline</div>
                    <p className="mt-0.5 text-sm font-medium text-[#f4f1ec]">{understanding.headline || '—'}</p>
                  </div>
                  <div>
                    <div className="text-[10px] uppercase text-[#847d73]">Brief summary</div>
                    <p className="mt-0.5 text-xs leading-relaxed text-[#b9b2a7]">{understanding.brief_summary || '—'}</p>
                  </div>
                  <div>
                    <div className="text-[10px] uppercase text-[#847d73]">Detailed summary</div>
                    <p className="mt-0.5 whitespace-pre-wrap text-xs leading-relaxed text-[#b9b2a7]">{understanding.detailed_summary || '—'}</p>
                  </div>
                </div>

                <div className="rounded-2xl border border-[#332f29] bg-[#1d1b18] p-4 space-y-3">
                  <h2 className="text-xs font-semibold text-[#f4f1ec]">Insights & Metrics</h2>
                  <KeyValueRow label="Status" value={understanding.status} />
                  <KeyValueRow label="Category" value={understanding.insights?.content_category} />
                  <KeyValueRow label="Tone" value={understanding.insights?.tone} />
                  <KeyValueRow label="Input words / chars" value={`${understanding.total_input_words} / ${understanding.total_input_chars}`} mono />
                  <KeyValueRow label="Reading time" value={understanding.insights?.readability?.estimated_reading_min != null ? `${understanding.insights.readability.estimated_reading_min} min` : '—'} mono />
                  <KeyValueRow label="Summary / NER provider" value={`${understanding.summary_provider || '—'} / ${understanding.ner_provider || '—'}`} mono />
                  {understanding.insights?.key_points?.length > 0 && (
                    <div>
                      <div className="mb-1 text-[10px] uppercase text-[#847d73]">Key Points</div>
                      <ul className="list-disc space-y-1 pl-4 text-xs text-[#b9b2a7]">
                        {understanding.insights.key_points.map((kp, i) => <li key={i}>{kp}</li>)}
                      </ul>
                    </div>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                <div className="rounded-2xl border border-[#332f29] bg-[#1d1b18] p-4 space-y-3">
                  <h2 className="text-xs font-semibold text-[#f4f1ec]">Topics & Keywords</h2>
                  <div className="flex flex-wrap gap-1.5">
                    {understanding.topics?.map((t) => (
                      <span key={t.topic} className="rounded border border-[#e87a3d]/30 bg-[#e87a3d]/10 px-2 py-0.5 text-[10px] text-[#e87a3d]">
                        {t.topic} ({t.score.toFixed(2)})
                      </span>
                    ))}
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {understanding.keywords?.slice(0, 30).map((kw) => (
                      <span key={kw.term} className="rounded border border-[#332f29] bg-[#151412] px-2 py-0.5 text-[10px] text-[#b9b2a7]">
                        {kw.term} <span className="font-mono text-[#6c655c]">×{kw.count}</span>
                      </span>
                    ))}
                  </div>
                </div>

                <div className="rounded-2xl border border-[#332f29] bg-[#1d1b18] p-4 space-y-2">
                  <h2 className="text-xs font-semibold text-[#f4f1ec]">Entities & Signals</h2>
                  <KeyValueRow label="People" value={understanding.entities?.people?.join(', ')} />
                  <KeyValueRow label="Organizations" value={understanding.entities?.organizations?.join(', ')} />
                  <KeyValueRow label="Locations" value={understanding.entities?.locations?.join(', ')} />
                  <KeyValueRow label="Misc" value={understanding.entities?.misc?.join(', ')} />
                  <div className="pt-2">
                    <div className="mb-1 text-[10px] uppercase text-[#847d73]">Signal Contributions</div>
                    <div className="flex flex-wrap gap-1.5">
                      {understanding.signals?.map((sig) => (
                        <span
                          key={sig.signal}
                          className={`rounded border px-2 py-0.5 font-mono text-[10px] ${
                            sig.used
                              ? 'border-[#4ea876]/40 bg-[#4ea876]/10 text-[#4ea876]'
                              : 'border-[#332f29] bg-[#151412] text-[#6c655c]'
                          }`}
                        >
                          {sig.signal}: {sig.words}w
                        </span>
                      ))}
                    </div>
                  </div>
                </div>
              </div>

              <RawJsonPanel title="Complete Understanding (1H) JSON" data={understanding} />
            </div>
          ) : (
            <EmptyState title="No Stage 1H understanding record yet" subtitle="Run the pipeline to synthesize all extracted signals." />
          )
        )}

        {/* PIPELINE RUNS (1I) */}
        {activeTab === 'runs' && (
          runs.length > 0 ? (
            <div className="space-y-3">
              {runs.map((run) => {
                const open = expandedRunId === run.id;
                return (
                  <div key={run.id} className="rounded-2xl border border-[#332f29] bg-[#1d1b18]">
                    <button
                      type="button"
                      onClick={() => setExpandedRunId(open ? null : run.id)}
                      className="flex w-full flex-wrap items-center justify-between gap-2 px-4 py-3 text-left"
                    >
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        {open ? <ChevronDown className="h-3.5 w-3.5 text-[#847d73]" /> : <ChevronRight className="h-3.5 w-3.5 text-[#847d73]" />}
                        <span className="font-mono font-semibold text-[#f4f1ec]">Run #{run.id}</span>
                        <span className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${badgeClass(run.status)}`}>
                          {run.status}
                        </span>
                        <span className="text-[11px] text-[#847d73]">
                          {run.trigger} / {run.mode} · {run.attempt_count} attempt(s)
                        </span>
                      </div>
                      <span className="font-mono text-[11px] text-[#847d73]">
                        {run.duration_ms}ms · {formatTs(run.finished_at || run.updated_at)}
                      </span>
                    </button>

                    {open && (
                      <div className="space-y-3 border-t border-[#332f29] p-4">
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            disabled={Boolean(busyAction)}
                            onClick={() => void handleRetryRun(run.id)}
                            className="inline-flex items-center gap-1 rounded-lg bg-[#e87a3d] px-2.5 py-1 text-[11px] font-semibold text-[#151412] hover:bg-[#f08b53] disabled:opacity-50"
                          >
                            <RotateCcw className="h-3 w-3" />
                            Retry / Resume Run
                          </button>
                          {run.last_error && (
                            <span className="text-[11px] text-[#d9a043]">{run.last_error}</span>
                          )}
                        </div>

                        {run.stages && run.stages.length > 0 && (
                          <div className="divide-y divide-[#332f29]/70 rounded-xl border border-[#332f29] bg-[#151412]">
                            {run.stages.map((st) => (
                              <div key={st.stage} className="space-y-1 p-3 text-[11px]">
                                <div className="flex items-center justify-between gap-2">
                                  <div className="flex items-center gap-2">
                                    <span className="font-mono text-[#847d73]">{STAGE_SHORT[st.stage] || st.stage}</span>
                                    <span className="font-medium text-[#f4f1ec]">{st.stage}</span>
                                    <span className={`rounded border px-1.5 py-0.5 text-[10px] ${badgeClass(st.status)}`}>{st.status}</span>
                                  </div>
                                  <div className="flex items-center gap-2">
                                    <span className="font-mono text-[10px] text-[#847d73]">{st.duration_ms}ms</span>
                                    <button
                                      type="button"
                                      disabled={Boolean(busyAction)}
                                      onClick={() => void handleRetryRun(run.id, st.stage)}
                                      className="rounded border border-[#332f29] bg-[#1d1b18] px-1.5 py-0.5 text-[10px] text-[#b9b2a7] hover:border-[#e87a3d] hover:text-[#f4f1ec] disabled:opacity-50"
                                    >
                                      Retry
                                    </button>
                                  </div>
                                </div>
                                {st.output_summary && <p className="text-[#b9b2a7]">{st.output_summary}</p>}
                                {st.error_message && <p className="text-[10px] text-[#d9a043]">{st.error_message}</p>}
                              </div>
                            ))}
                          </div>
                        )}

                        {run.events && run.events.length > 0 && (
                          <div className="space-y-1">
                            <div className="text-[11px] font-medium text-[#b9b2a7]">Audit Events ({run.events.length})</div>
                            <div className="max-h-64 divide-y divide-[#332f29]/60 overflow-y-auto rounded-xl border border-[#332f29] bg-[#151412]">
                              {run.events.map((ev) => (
                                <div key={ev.id} className="px-3 py-1.5 text-[10px]">
                                  <div className="flex justify-between gap-2 font-mono">
                                    <span className={ev.level === 'error' ? 'text-[#d45a4f]' : ev.level === 'warn' ? 'text-[#d9a043]' : 'text-[#4ea876]'}>
                                      {ev.event_type}{ev.stage ? ` · ${STAGE_SHORT[ev.stage] || ev.stage}` : ''}
                                    </span>
                                    <span className="text-[#847d73]">{formatTs(ev.created_at)}</span>
                                  </div>
                                  <p className="text-[#b9b2a7]">{ev.message}</p>
                                </div>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          ) : (
            <EmptyState title="No pipeline runs recorded yet" subtitle="Click Run Pipeline above to execute Stages 1A–1H for this capture." />
          )
        )}

        {/* ERRORS & LOGS */}
        {activeTab === 'errors' && (
          errors.length > 0 ? (
            <div className="space-y-2">
              {errors.map((ev) => (
                <div key={ev.id} className="rounded-xl border border-[#332f29] bg-[#1d1b18] p-3 text-xs space-y-1">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5 font-mono text-[10px]">
                      <span className="text-[#847d73]">#{ev.id}</span>
                      {ev.stage && <span className="rounded border border-[#332f29] bg-[#151412] px-1.5 py-0.5 text-[#f4f1ec]">{ev.stage}</span>}
                      {ev.error_code && <span className="text-[#e87a3d]">{ev.error_code}</span>}
                      {ev.severity && (
                        <span className={`rounded border px-1.5 py-0.5 ${ev.severity === 'high' || ev.severity === 'critical' ? STATUS_BADGE.failed : ev.severity === 'medium' ? STATUS_BADGE.partial : STATUS_BADGE.skipped}`}>
                          {ev.severity}
                        </span>
                      )}
                      {ev.outcome_kind && <span className="text-[#847d73]">{ev.outcome_kind}</span>}
                    </div>
                    <span className="font-mono text-[10px] text-[#847d73]">{formatTs(ev.occurred_at || ev.created_at)}</span>
                  </div>
                  {ev.root_cause && <p className="text-[#f4f1ec]">{ev.root_cause}</p>}
                  {(ev.original_message || ev.raw_message) && (ev.original_message || ev.raw_message) !== ev.root_cause && (
                    <p className="font-mono text-[10px] text-[#847d73]">{ev.original_message || ev.raw_message}</p>
                  )}
                  {ev.actionable_hint && <p className="text-[11px] text-[#b9b2a7]">Hint: {ev.actionable_hint}</p>}
                </div>
              ))}
            </div>
          ) : (
            <EmptyState title="No error events recorded for this capture" subtitle="All recorded checks and runs completed without error observatory events." />
          )
        )}

        {/* STAGE 2 READ-ONLY DATA */}
        {activeTab === 'stage2' && (
          <div className="space-y-3">
            <RawJsonPanel title="Explicit Discovery (2A)" data={stage2.explicit_discovery} defaultOpen={Boolean(stage2.explicit_discovery)} />
            <RawJsonPanel title="Entity Recognition (2B)" data={stage2.entity_recognition} />
            <RawJsonPanel title="Implicit Discovery (2C)" data={stage2.implicit_discovery} />
            <RawJsonPanel title="Resource Classification (2D)" data={stage2.classification} />
          </div>
        )}

        {/* ALL RAW JSON */}
        {activeTab === 'raw' && (
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2 rounded-2xl border border-[#332f29] bg-[#1d1b18] px-4 py-3 text-xs text-[#b9b2a7]">
              <span className="inline-flex items-center gap-1.5">
                <FileText className="h-4 w-4 text-[#e87a3d]" />
                Complete aggregated JSON payload from <span className="font-mono text-[#f4f1ec]">/api/captures/{capture.id}/full</span>
              </span>
            </div>
            <RawJsonPanel title="Full Capture Payload JSON" data={data} defaultOpen />
          </div>
        )}
      </section>

      {/* Manual Import Modal */}
      {showImport && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
          <form
            onSubmit={handleImportSubmit}
            className="w-full max-w-lg space-y-3 rounded-2xl border border-[#332f29] bg-[#1d1b18] p-5 shadow-2xl"
          >
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-[#f4f1ec]">Import content for Capture #{capture.id}</h3>
                <p className="mt-0.5 text-[11px] text-[#847d73]">
                  Links pasted text or a local file with <span className="font-mono text-[#b9b2a7]">manual_import</span> provenance, then runs Stage 1H.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowImport(false)}
                className="rounded-lg p-1 text-[#847d73] hover:text-[#f4f1ec]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <input
                type="text"
                value={importTitle}
                onChange={(e) => setImportTitle(e.target.value)}
                placeholder="Title (optional)"
                className="rounded-xl border border-[#332f29] bg-[#151412] px-3 py-2 text-xs text-[#f4f1ec] placeholder:text-[#847d73] outline-none focus:border-[#e87a3d]"
              />
              <input
                type="text"
                value={importAuthor}
                onChange={(e) => setImportAuthor(e.target.value)}
                placeholder="Author (optional)"
                className="rounded-xl border border-[#332f29] bg-[#151412] px-3 py-2 text-xs text-[#f4f1ec] placeholder:text-[#847d73] outline-none focus:border-[#e87a3d]"
              />
            </div>
            <input
              type="file"
              accept=".txt,.md,.markdown,.csv,.json"
              onChange={handleImportFile}
              className="block w-full text-[11px] text-[#b9b2a7] file:mr-2 file:rounded-lg file:border file:border-[#332f29] file:bg-[#151412] file:px-2.5 file:py-1 file:text-[11px] file:text-[#f4f1ec]"
            />
            <textarea
              value={importContent}
              onChange={(e) => setImportContent(e.target.value)}
              rows={8}
              placeholder="Paste article text, transcript, or notes..."
              className="w-full rounded-xl border border-[#332f29] bg-[#151412] p-3 text-xs text-[#f4f1ec] placeholder:text-[#847d73] outline-none focus:border-[#e87a3d]"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowImport(false)}
                className="rounded-xl border border-[#332f29] bg-[#151412] px-3 py-1.5 text-xs text-[#b9b2a7] hover:text-[#f4f1ec]"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={Boolean(busyAction)}
                className="rounded-xl bg-[#e87a3d] px-3.5 py-1.5 text-xs font-semibold text-[#151412] hover:bg-[#f08b53] disabled:opacity-50"
              >
                {busyAction === 'import' ? 'Importing...' : 'Save & Analyze'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
