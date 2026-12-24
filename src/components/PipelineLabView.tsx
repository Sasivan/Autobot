import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  Clock,
  ExternalLink,
  FileUp,
  History,
  Layers,
  Loader2,
  Play,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Workflow,
  X,
} from 'lucide-react';
import type {
  PipelineCaptureMatrixItem,
  PipelineLabListResponse,
  PipelineLabSummary,
  PipelineRunRecord,
  PipelineStage,
  PipelineStageDefinition,
} from '../types';

interface Props {
  onOpenReel: (shortcode: string) => void;
  onOpenCapture: () => void;
  onOpenCaptureDetail: (captureId: number) => void;
}

type InspectorTab = 'stages' | 'events' | 'details';

const RUN_STATUS_CLASS: Record<string, string> = {
  completed: 'border-[#4ea876]/40 bg-[#4ea876]/10 text-[#4ea876]',
  partial: 'border-[#d9a043]/40 bg-[#d9a043]/10 text-[#d9a043]',
  blocked: 'border-[#d9a043]/40 bg-[#d9a043]/10 text-[#d9a043]',
  failed: 'border-[#d45a4f]/40 bg-[#d45a4f]/10 text-[#d45a4f]',
  running: 'border-[#e87a3d]/40 bg-[#e87a3d]/10 text-[#e87a3d]',
  queued: 'border-[#5a534a] bg-[#24211d] text-[#b9b2a7]',
  never_run: 'border-[#332f29] bg-[#151412] text-[#847d73]',
};

const STAGE_STATUS_TEXT: Record<string, string> = {
  completed: 'text-[#4ea876]',
  extracted: 'text-[#4ea876]',
  cached: 'text-[#4ea876]',
  partial: 'text-[#d9a043]',
  unavailable: 'text-[#b9b2a7]',
  insufficient_content: 'text-[#b9b2a7]',
  blocked: 'text-[#d9a043]',
  failed: 'text-[#d45a4f]',
  running: 'text-[#e87a3d]',
  skipped: 'text-[#847d73]',
  pending: 'text-[#6c655c]',
};

const STAGE_SHORT_LABEL: Record<PipelineStage, string> = {
  capture: '1A',
  classify: '1B',
  metadata: '1C',
  media: '1D',
  visual: '1E',
  web: '1F',
  repo_doc: '1G',
  understanding: '1H',
};

const DEFAULT_STAGE_DEFS: PipelineStageDefinition[] = [
  { stage: 'capture', code: '1A', label: 'Capture Check', depends_on: [], max_retries: 1 },
  { stage: 'classify', code: '1B', label: 'Source Classify', depends_on: ['capture'], max_retries: 1 },
  { stage: 'metadata', code: '1C', label: 'Metadata', depends_on: ['classify'], max_retries: 2 },
  { stage: 'media', code: '1D', label: 'Media / ASR', depends_on: ['classify'], max_retries: 1 },
  { stage: 'visual', code: '1E', label: 'Visual / OCR', depends_on: ['classify'], max_retries: 1 },
  { stage: 'web', code: '1F', label: 'Web & Social', depends_on: ['classify'], max_retries: 2 },
  { stage: 'repo_doc', code: '1G', label: 'Repo & Document', depends_on: ['classify'], max_retries: 2 },
  { stage: 'understanding', code: '1H', label: 'Understanding', depends_on: ['metadata', 'media', 'visual', 'web', 'repo_doc'], max_retries: 2 },
];

function formatTs(ts: number | null | undefined): string {
  if (!ts) return '—';
  const d = new Date(ts * 1000);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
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

export const PipelineLabView: React.FC<Props> = ({ onOpenReel, onOpenCapture, onOpenCaptureDetail }) => {
  const [runs, setRuns] = useState<PipelineRunRecord[]>([]);
  const [captures, setCaptures] = useState<PipelineCaptureMatrixItem[]>([]);
  const [stageDefs, setStageDefs] = useState<PipelineStageDefinition[]>(DEFAULT_STAGE_DEFS);
  const [summary, setSummary] = useState<PipelineLabSummary>({
    total_runs: 0,
    captures_total: 0,
    captures_covered: 0,
    captures_pending: 0,
    completed_runs: 0,
    partial_runs: 0,
    failed_runs: 0,
    blocked_runs: 0,
    running_runs: 0,
    cached_or_skipped_stages: 0,
    retried_stages: 0,
    recovered_events: 0,
  });

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [busyBatch, setBusyBatch] = useState(false);
  const [busyRecover, setBusyRecover] = useState(false);
  const [importTarget, setImportTarget] = useState<PipelineCaptureMatrixItem | null>(null);
  const [importTitle, setImportTitle] = useState('');
  const [importAuthor, setImportAuthor] = useState('');
  const [importContent, setImportContent] = useState('');
  const [importMethod, setImportMethod] = useState<'user_paste' | 'user_file'>('user_paste');
  const [busyImport, setBusyImport] = useState(false);
  const [busyCaptureId, setBusyCaptureId] = useState<number | null>(null);
  const [busyRetryKey, setBusyRetryKey] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'warn' | 'error'; text: string } | null>(null);

  const [q, setQ] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [selectedRun, setSelectedRun] = useState<PipelineRunRecord | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [activeTab, setActiveTab] = useState<InspectorTab>('stages');

  const loadAll = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    setLoadError('');
    try {
      const params = new URLSearchParams();
      if (q.trim()) params.set('q', q.trim());
      if (statusFilter) params.set('status', statusFilter);

      const res = await fetch(`/api/pipeline?${params.toString()}`);
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        setLoadError(errData.error || `Failed to load Pipeline Lab (HTTP ${res.status}).`);
        return;
      }
      const data = (await res.json()) as PipelineLabListResponse;
      setRuns(data.runs || []);
      setCaptures(data.captures || []);
      if (Array.isArray(data.stage_definitions) && data.stage_definitions.length > 0) {
        setStageDefs(data.stage_definitions);
      }
      setSummary(data.summary);
    } catch (err) {
      setLoadError(`Could not reach Pipeline API: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      if (!silent) setLoading(false);
    }
  }, [q, statusFilter]);

  useEffect(() => {
    void loadAll(false);
  }, [loadAll]);

  const openRunInspector = useCallback(async (runId: number) => {
    setLoadingDetail(true);
    setActiveTab('stages');
    try {
      const res = await fetch(`/api/pipeline/runs/${runId}`);
      if (!res.ok) {
        setFeedback({ kind: 'error', text: `Could not load pipeline run #${runId} (HTTP ${res.status}).` });
        return;
      }
      const data = await res.json();
      if (data.run) {
        setSelectedRun(data.run as PipelineRunRecord);
      }
    } catch (err) {
      setFeedback({ kind: 'error', text: `Failed to fetch run detail: ${err instanceof Error ? err.message : String(err)}` });
    } finally {
      setLoadingDetail(false);
    }
  }, []);

  const handleRunPending = useCallback(async () => {
    if (busyBatch) return;
    setBusyBatch(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/pipeline/run-all', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'pending' }),
      });
      const data = await res.json();
      if (!res.ok) {
        setFeedback({ kind: 'error', text: data.error || `Batch run failed (HTTP ${res.status}).` });
        return;
      }
      setFeedback({
        kind: data.failed > 0 ? 'error' : data.partial > 0 ? 'warn' : 'ok',
        text: `Processed ${data.scanned} capture(s): ${data.completed} completed, ${data.partial} partial, ${data.idempotent} idempotent, ${data.failed} failed.`,
      });
      await loadAll(true);
    } catch (err) {
      setFeedback({ kind: 'error', text: `Batch request failed: ${err instanceof Error ? err.message : String(err)}` });
    } finally {
      setBusyBatch(false);
    }
  }, [busyBatch, loadAll]);

  const handleRunCapture = useCallback(async (captureId: number, force = false) => {
    if (busyCaptureId !== null || busyBatch) return;
    setBusyCaptureId(captureId);
    setFeedback(null);
    try {
      const res = await fetch(`/api/pipeline/run/${captureId}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ force }),
      });
      const data = await res.json();
      if (!res.ok) {
        setFeedback({ kind: 'error', text: data.error || `Pipeline run failed (HTTP ${res.status}).` });
        return;
      }
      const run = data.run as PipelineRunRecord | undefined;
      if (run) {
        setSelectedRun(run);
        setActiveTab('stages');
        setFeedback({
          kind: run.status === 'completed' ? 'ok' : run.status === 'partial' || run.status === 'blocked' ? 'warn' : 'error',
          text: `Capture #${captureId} → Run #${run.id}: ${run.status} in ${run.duration_ms}ms${data.idempotent_hit ? ' (idempotent hit — reused existing run)' : ''}.`,
        });
      }
      await loadAll(true);
    } catch (err) {
      setFeedback({ kind: 'error', text: `Request failed: ${err instanceof Error ? err.message : String(err)}` });
    } finally {
      setBusyCaptureId(null);
    }
  }, [busyCaptureId, busyBatch, loadAll]);

  const handleRetryRun = useCallback(async (runId: number, stage?: PipelineStage) => {
    const key = `${runId}:${stage || 'all'}`;
    if (busyRetryKey) return;
    setBusyRetryKey(key);
    setFeedback(null);
    try {
      const res = await fetch(`/api/pipeline/runs/${runId}/retry`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ stage: stage || undefined, force: Boolean(stage) }),
      });
      const data = await res.json();
      if (!res.ok) {
        setFeedback({ kind: 'error', text: data.error || `Retry failed (HTTP ${res.status}).` });
        return;
      }
      const updated = data.run as PipelineRunRecord | undefined;
      if (updated) {
        setSelectedRun(updated);
        setFeedback({
          kind: updated.status === 'completed' ? 'ok' : updated.status === 'partial' ? 'warn' : 'error',
          text: `Retried Run #${runId}${stage ? ` from stage ${STAGE_SHORT_LABEL[stage]} (${stage})` : ''} → ${updated.status} (attempt ${updated.attempt_count}).`,
        });
      }
      await loadAll(true);
    } catch (err) {
      setFeedback({ kind: 'error', text: `Retry failed: ${err instanceof Error ? err.message : String(err)}` });
    } finally {
      setBusyRetryKey(null);
    }
  }, [busyRetryKey, loadAll]);

  const handleRecover = useCallback(async () => {
    if (busyRecover) return;
    setBusyRecover(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/pipeline/recover', { method: 'POST' });
      const data = await res.json();
      if (!res.ok) {
        setFeedback({ kind: 'error', text: data.error || `Recovery check failed (HTTP ${res.status}).` });
        return;
      }
      setFeedback({
        kind: data.recovered_count > 0 ? 'warn' : 'ok',
        text: data.recovered_count > 0
          ? `Recovered ${data.recovered_count} interrupted run(s): ${data.recovered_run_ids.join(', ')}. They are now safe to retry.`
          : 'No interrupted or stale runs found.',
      });
      await loadAll(true);
    } catch (err) {
      setFeedback({ kind: 'error', text: `Recovery request failed: ${err instanceof Error ? err.message : String(err)}` });
    } finally {
      setBusyRecover(false);
    }
  }, [busyRecover, loadAll]);

  const handleImportSubmit = useCallback(async (e: React.FormEvent) => {
    e.preventDefault();
    if (!importTarget || busyImport) return;
    if (importContent.trim().length < 10) {
      setFeedback({ kind: 'error', text: 'Paste or load at least 10 characters of content before importing.' });
      return;
    }
    setBusyImport(true);
    setFeedback(null);
    try {
      const res = await fetch(`/api/captures/${importTarget.capture_id}/manual-content`, {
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
      const data = await res.json();
      if (!res.ok) {
        setFeedback({ kind: 'error', text: data.error || `Manual import failed (HTTP ${res.status}).` });
        return;
      }
      setFeedback({
        kind: 'ok',
        text: `Imported ${data.word_count} words into Capture #${importTarget.capture_id} (manual_import)${data.understanding?.status ? ` — Understanding: ${data.understanding.status}` : ''}.`,
      });
      setImportTarget(null);
      setImportTitle('');
      setImportAuthor('');
      setImportContent('');
      setImportMethod('user_paste');
      await loadAll(true);
    } catch (err) {
      setFeedback({ kind: 'error', text: `Manual import failed: ${err instanceof Error ? err.message : String(err)}` });
    } finally {
      setBusyImport(false);
    }
  }, [importTarget, busyImport, importTitle, importAuthor, importContent, importMethod, loadAll]);

  const handleImportFileChange = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setImportContent(reader.result.slice(0, 100_000));
        setImportMethod('user_file');
        if (!importTitle.trim()) {
          setImportTitle(file.name.replace(/\.[^.]+$/, ''));
        }
      }
    };
    reader.readAsText(file);
  }, [importTitle]);

  const hasFilters = Boolean(q.trim() || statusFilter);
  const selectedUrl = selectedRun ? safeHttpUrl(selectedRun.capture_original_url) : null;

  return (
    <div className="mx-auto max-w-6xl space-y-5 px-3 py-5 sm:px-4 sm:py-6">
      {/* Header & Controls */}
      <section className="rounded-2xl border border-[#332f29] bg-[#1d1b18] p-4 sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <Workflow className="h-4 w-4 shrink-0 text-[#e87a3d]" />
              <h1 className="text-base font-semibold text-[#f4f1ec]">Unified Pipeline Lab</h1>
              <span className="text-[11px] font-mono text-[#847d73]">Stage 1I</span>
            </div>
            <p className="mt-1 max-w-3xl text-xs leading-relaxed text-[#b9b2a7]">
              Orchestrates Stages 1A through 1H in a dependency-aware workflow with idempotency keys, caching, automatic transient retries, selective stage retries, and stale-run recovery. Stops before Stage 2.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={busyBatch || summary.captures_pending === 0}
              onClick={() => void handleRunPending()}
              className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl bg-[#e87a3d] px-3.5 py-2 text-xs font-semibold text-[#151412] transition hover:bg-[#f08b53] disabled:cursor-not-allowed disabled:opacity-50"
            >
              {busyBatch ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
              Run Pending ({summary.captures_pending})
            </button>
            <button
              type="button"
              disabled={busyRecover}
              onClick={() => void handleRecover()}
              className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl border border-[#332f29] bg-[#151412] px-3 py-2 text-xs font-medium text-[#b9b2a7] hover:border-[#e87a3d]/60 hover:text-[#f4f1ec] disabled:opacity-50"
            >
              {busyRecover ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ShieldCheck className="h-3.5 w-3.5" />}
              Recover Stale
            </button>
            <button
              type="button"
              disabled={loading || busyBatch}
              onClick={() => void loadAll(false)}
              className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl border border-[#332f29] bg-[#151412] px-3 py-2 text-xs font-medium text-[#b9b2a7] hover:border-[#e87a3d]/60 hover:text-[#f4f1ec] disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              Reload
            </button>
          </div>
        </div>

        {/* Dependency Flow Strip */}
        <div className="mt-4 flex flex-wrap items-center gap-x-2 gap-y-1 border-t border-[#332f29]/70 pt-3 text-[11px] text-[#b9b2a7]">
          <span className="font-mono text-[#f4f1ec]">1A Capture</span>
          <ArrowRight className="h-3 w-3 text-[#6c655c]" />
          <span className="font-mono text-[#f4f1ec]">1B Classify</span>
          <ArrowRight className="h-3 w-3 text-[#6c655c]" />
          <span className="font-mono text-[#847d73]">1C Metadata · 1D Media · 1E Visual · 1F Web · 1G Repo/Doc</span>
          <ArrowRight className="h-3 w-3 text-[#6c655c]" />
          <span className="font-mono text-[#e87a3d]">1H Understanding</span>
        </div>

        {/* Summary Counters */}
        <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
          {[
            { label: 'Completed runs', value: summary.completed_runs, accent: 'text-[#4ea876]' },
            { label: 'Partial runs', value: summary.partial_runs, accent: 'text-[#d9a043]' },
            { label: 'Failed / blocked', value: summary.failed_runs + summary.blocked_runs, accent: summary.failed_runs + summary.blocked_runs > 0 ? 'text-[#d45a4f]' : 'text-[#b9b2a7]' },
            { label: 'Captures covered', value: `${summary.captures_covered}/${summary.captures_total}`, accent: 'text-[#f4f1ec]' },
            { label: 'Cached / skipped', value: summary.cached_or_skipped_stages, accent: 'text-[#4ea876]' },
            { label: 'Recovered events', value: summary.recovered_events, accent: summary.recovered_events > 0 ? 'text-[#d9a043]' : 'text-[#847d73]' },
          ].map((stat) => (
            <div key={stat.label} className="rounded-xl border border-[#332f29] bg-[#151412] px-3 py-2">
              <div className="text-[11px] text-[#847d73]">{stat.label}</div>
              <div className={`mt-0.5 font-mono text-base font-semibold tabular-nums ${stat.accent}`}>{stat.value}</div>
            </div>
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
            <span className="min-w-0 break-words">{feedback.text}</span>
          </div>
        )}
      </section>

      {/* Captures Stage Matrix */}
      <section className="rounded-2xl border border-[#332f29] bg-[#1d1b18] p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-xs font-semibold text-[#f4f1ec]">
              Capture Pipeline Matrix ({captures.length})
            </h2>
            <p className="text-[11px] text-[#847d73]">
              Live stage state across existing Stages 1A–1H records. Click any row to open its full page with all info and data, Run to reuse cached results idempotently, or the run badge to inspect.
            </p>
          </div>
          <button
            type="button"
            onClick={onOpenCapture}
            className="shrink-0 whitespace-nowrap rounded-lg border border-[#332f29] bg-[#151412] px-2.5 py-1 text-[11px] text-[#b9b2a7] hover:border-[#e87a3d]/60 hover:text-[#f4f1ec]"
          >
            Capture new source
          </button>
        </div>

        <div className="overflow-x-auto rounded-xl border border-[#332f29] bg-[#151412]">
          <table className="w-full min-w-[680px] border-collapse text-left text-[11px]">
            <thead>
              <tr className="border-b border-[#332f29] text-[#847d73]">
                <th className="px-3 py-2 font-medium">Capture</th>
                {stageDefs.map((d) => (
                  <th key={d.stage} className="px-2 py-2 text-center font-mono font-medium" title={d.label}>
                    {d.code}
                  </th>
                ))}
                <th className="px-3 py-2 font-medium">Latest Run</th>
                <th className="px-3 py-2 text-right font-medium">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#332f29]/60">
              {captures.map((cap) => {
                const isBusy = busyCaptureId === cap.capture_id;
                return (
                  <tr
                    key={cap.capture_id}
                    onClick={() => onOpenCaptureDetail(cap.capture_id)}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        onOpenCaptureDetail(cap.capture_id);
                      }
                    }}
                    className="group cursor-pointer transition-colors hover:bg-[#24211d]"
                    title={`Open full page for Capture #${cap.capture_id}`}
                  >
                    <td className="max-w-[240px] px-3 py-2">
                      <div className="flex items-center gap-1.5 truncate text-[#f4f1ec]">
                        <span className="font-mono text-[#847d73]">#{cap.capture_id}</span>
                        <span className="truncate font-medium group-hover:text-[#e87a3d]">{cap.title}</span>
                        <ArrowRight className="h-3 w-3 shrink-0 text-[#6c655c] opacity-0 transition group-hover:text-[#e87a3d] group-hover:opacity-100" />
                      </div>
                      <div className="truncate text-[10px] text-[#847d73]">
                        {cap.platform || cap.input_kind} · {cap.source_type || 'unclassified'}
                      </div>
                    </td>
                    {stageDefs.map((d) => {
                      const st = cap.stage_states[d.stage] || 'pending';
                      const short = st === 'completed' || st === 'extracted' || st === 'cached'
                        ? 'ok'
                        : st === 'partial'
                          ? 'part'
                          : st === 'unavailable' || st === 'insufficient_content'
                            ? 'n/a'
                            : st === 'failed'
                              ? 'fail'
                              : st === 'skipped'
                                ? 'skip'
                                : '—';
                      return (
                        <td key={d.stage} className="px-2 py-2 text-center font-mono tabular-nums">
                          <span className={STAGE_STATUS_TEXT[st] || 'text-[#6c655c]'} title={`${d.label}: ${st}`}>
                            {short}
                          </span>
                        </td>
                      );
                    })}
                    <td className="px-3 py-2 font-mono tabular-nums" onClick={(e) => e.stopPropagation()}>
                      {cap.latest_run_id ? (
                        <button
                          type="button"
                          onClick={() => void openRunInspector(cap.latest_run_id!)}
                          className={`rounded border px-1.5 py-0.5 text-[10px] ${RUN_STATUS_CLASS[cap.latest_run_status] || RUN_STATUS_CLASS.never_run}`}
                        >
                          #{cap.latest_run_id} {cap.latest_run_status}
                        </button>
                      ) : (
                        <span className="text-[10px] text-[#847d73]">never run</span>
                      )}
                    </td>
                    <td className="px-3 py-2 text-right" onClick={(e) => e.stopPropagation()}>
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => onOpenCaptureDetail(cap.capture_id)}
                          className="inline-flex items-center gap-1 rounded-lg border border-[#332f29] bg-[#1d1b18] px-2 py-1 text-[10px] text-[#b9b2a7] hover:border-[#e87a3d] hover:text-[#f4f1ec]"
                          title="Open full page with all info and data"
                        >
                          <ArrowRight className="h-3 w-3" />
                          Open
                        </button>
                        <button
                          type="button"
                          disabled={isBusy || busyBatch}
                          onClick={() => void handleRunCapture(cap.capture_id, false)}
                          className="inline-flex items-center gap-1 rounded-lg border border-[#332f29] bg-[#1d1b18] px-2 py-1 text-[10px] font-medium text-[#f4f1ec] hover:border-[#e87a3d] disabled:opacity-50"
                        >
                          {isBusy ? <Loader2 className="h-3 w-3 animate-spin" /> : <Play className="h-3 w-3" />}
                          Run
                        </button>
                        <button
                          type="button"
                          disabled={isBusy || busyBatch}
                          onClick={() => void handleRunCapture(cap.capture_id, true)}
                          className="inline-flex items-center gap-1 rounded-lg border border-[#332f29] bg-[#1d1b18] px-2 py-1 text-[10px] text-[#b9b2a7] hover:border-[#e87a3d] hover:text-[#f4f1ec] disabled:opacity-50"
                          title="Force re-run all applicable stages"
                        >
                          <RotateCcw className="h-3 w-3" />
                          Force
                        </button>
                        <button
                          type="button"
                          disabled={isBusy || busyBatch}
                          onClick={() => {
                            setImportTarget(cap);
                            setImportTitle(cap.title || '');
                            setImportAuthor('');
                            setImportContent('');
                            setImportMethod('user_paste');
                          }}
                          className="inline-flex items-center gap-1 rounded-lg border border-[#332f29] bg-[#1d1b18] px-2 py-1 text-[10px] text-[#b9b2a7] hover:border-[#e87a3d] hover:text-[#f4f1ec] disabled:opacity-50"
                          title="Import text or file linked to this capture (for blocked/404/JS-walled sources)"
                        >
                          <FileUp className="h-3 w-3" />
                          Import
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* Run History Filters */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-[200px] flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#847d73]" />
          <input
            type="text"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Filter runs by capture title, platform, error, or idempotency key..."
            className="w-full rounded-xl border border-[#332f29] bg-[#1d1b18] py-2 pl-9 pr-3 text-xs text-[#f4f1ec] placeholder:text-[#847d73] outline-none focus:border-[#e87a3d]"
          />
        </div>
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="rounded-xl border border-[#332f29] bg-[#1d1b18] px-3 py-2 text-xs text-[#f4f1ec] outline-none focus:border-[#e87a3d]"
        >
          <option value="">All run statuses</option>
          <option value="completed">Completed</option>
          <option value="partial">Partial</option>
          <option value="failed">Failed</option>
          <option value="blocked">Blocked</option>
          <option value="running">Running</option>
        </select>
        {hasFilters && (
          <button
            type="button"
            onClick={() => {
              setQ('');
              setStatusFilter('');
            }}
            className="inline-flex items-center gap-1 rounded-xl border border-[#332f29] bg-[#1d1b18] px-3 py-2 text-xs text-[#b9b2a7] hover:text-[#f4f1ec]"
          >
            <X className="h-3.5 w-3.5" />
            Clear
          </button>
        )}
      </div>

      {/* Runs List & Sticky Inspector */}
      {loadError ? (
        <div className="rounded-xl border border-[#d45a4f]/40 bg-[#d45a4f]/10 p-4 text-xs text-[#f4f1ec]">
          {loadError}
        </div>
      ) : loading ? (
        <div className="flex items-center justify-center py-14 text-xs text-[#847d73]">
          <Loader2 className="mr-2 h-4 w-4 animate-spin text-[#e87a3d]" />
          Loading pipeline runs...
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-5">
          <div className={`min-w-0 space-y-3 ${selectedRun ? 'lg:col-span-3' : 'lg:col-span-5'}`}>
            {runs.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-[#332f29] bg-[#1d1b18]/60 px-6 py-12 text-center">
                <p className="text-sm font-medium text-[#f4f1ec]">
                  {hasFilters ? 'No pipeline runs match your filters.' : 'No unified pipeline runs recorded yet.'}
                </p>
                <p className="mt-1 text-xs text-[#847d73]">
                  Use &ldquo;Run Pending&rdquo; or click Run on any capture in the matrix above.
                </p>
              </div>
            ) : (
              runs.map((run) => {
                const isSelected = selectedRun?.id === run.id;
                return (
                  <article
                    key={run.id}
                    onClick={() => void openRunInspector(run.id)}
                    className={`cursor-pointer rounded-2xl border p-4 transition ${
                      isSelected ? 'border-[#e87a3d] bg-[#1d1b18]' : 'border-[#332f29] bg-[#1d1b18] hover:border-[#e87a3d]/60'
                    }`}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2 text-[11px]">
                          <span className="font-mono text-[#847d73]">Run #{run.id}</span>
                          <span aria-hidden="true" className="text-[#5a534a]">·</span>
                          <span className="font-mono text-[#b9b2a7]">Capture #{run.capture_id}</span>
                          <span aria-hidden="true" className="text-[#5a534a]">·</span>
                          <span className="text-[#847d73]">{run.trigger} / {run.mode}</span>
                          <span className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${RUN_STATUS_CLASS[run.status] || RUN_STATUS_CLASS.never_run}`}>
                            {run.status}
                          </span>
                        </div>
                        <h3 className="mt-1.5 truncate text-sm font-semibold text-[#f4f1ec]">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onOpenCaptureDetail(run.capture_id);
                            }}
                            className="max-w-full truncate text-left hover:text-[#e87a3d]"
                            title={`Open full page for Capture #${run.capture_id}`}
                          >
                            {run.capture_title || run.capture_original_filename || run.capture_original_url || `Capture #${run.capture_id}`}
                          </button>
                        </h3>
                      </div>
                      <span className="shrink-0 font-mono text-[11px] tabular-nums text-[#847d73]">
                        {run.duration_ms} ms
                      </span>
                    </div>

                    {/* Compact 8-stage progress breakdown */}
                    {run.stages && run.stages.length > 0 && (
                      <div className="mt-2.5 flex flex-wrap gap-x-3 gap-y-1 font-mono text-[10px] tabular-nums">
                        {run.stages.map((st) => (
                          <span key={st.stage} className={STAGE_STATUS_TEXT[st.status] || 'text-[#847d73]'}>
                            {STAGE_SHORT_LABEL[st.stage]}:{st.status}
                          </span>
                        ))}
                      </div>
                    )}

                    {run.last_error && (
                      <p className="mt-2 line-clamp-2 text-[11px] text-[#d9a043]">{run.last_error}</p>
                    )}

                    <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[#847d73] tabular-nums">
                      <span>{run.stages_completed} ok/cached</span>
                      <span aria-hidden="true">·</span>
                      <span>{run.stages_skipped} skipped</span>
                      <span aria-hidden="true">·</span>
                      <span>{run.stages_failed} failed/blocked</span>
                      <span aria-hidden="true">·</span>
                      <span>{run.attempt_count} attempt(s)</span>
                      <span aria-hidden="true">·</span>
                      <span>{formatTs(run.finished_at || run.updated_at)}</span>
                    </div>
                  </article>
                );
              })
            )}
          </div>

          {/* Sticky Run Inspector */}
          {selectedRun && (
            <aside className="min-w-0 lg:col-span-2">
              <div className="sticky top-20 space-y-3 rounded-2xl border border-[#332f29] bg-[#1d1b18] p-4">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-mono text-[11px] text-[#847d73]">Run #{selectedRun.id}</span>
                      <span className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${RUN_STATUS_CLASS[selectedRun.status] || RUN_STATUS_CLASS.never_run}`}>
                        {selectedRun.status}
                      </span>
                    </div>
                    <h2 className="mt-1 break-words text-sm font-semibold text-[#f4f1ec]">
                      {selectedRun.capture_title || selectedRun.capture_original_filename || selectedRun.capture_original_url || `Capture #${selectedRun.capture_id}`}
                    </h2>
                    <p className="mt-0.5 text-[11px] text-[#847d73] tabular-nums">
                      Capture #{selectedRun.capture_id} · {selectedRun.duration_ms}ms · {selectedRun.attempt_count} attempt(s)
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setSelectedRun(null)}
                    className="shrink-0 rounded p-1 text-[#847d73] hover:text-[#f4f1ec]"
                    title="Close inspector"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>

                {/* Actions */}
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={Boolean(busyRetryKey) || busyBatch}
                    onClick={() => void handleRetryRun(selectedRun.id)}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[#e87a3d] px-3 py-1.5 text-[11px] font-semibold text-[#151412] hover:bg-[#f08b53] disabled:opacity-50"
                  >
                    {busyRetryKey === `${selectedRun.id}:all` ? <Loader2 className="h-3 w-3 animate-spin" /> : <RotateCcw className="h-3 w-3" />}
                    Retry / Resume
                  </button>
                  <button
                    type="button"
                    onClick={() => onOpenCaptureDetail(selectedRun.capture_id)}
                    className="inline-flex items-center gap-1 rounded-lg border border-[#e87a3d]/60 bg-[#e87a3d]/10 px-2.5 py-1.5 text-[11px] font-medium text-[#e87a3d] hover:bg-[#e87a3d]/20"
                  >
                    <Layers className="h-3 w-3" />
                    Open Full Page
                  </button>
                  {selectedUrl && (
                    <a
                      href={selectedUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 rounded-lg border border-[#332f29] bg-[#151412] px-2.5 py-1.5 text-[11px] text-[#b9b2a7] hover:border-[#e87a3d]/60 hover:text-[#f4f1ec]"
                    >
                      <ExternalLink className="h-3 w-3" />
                      Open Source
                    </a>
                  )}
                  {selectedRun.linked_shortcode && (
                    <button
                      type="button"
                      onClick={() => onOpenReel(selectedRun.linked_shortcode!)}
                      className="inline-flex items-center gap-1 rounded-lg border border-[#332f29] bg-[#151412] px-2.5 py-1.5 text-[11px] text-[#b9b2a7] hover:border-[#e87a3d]/60 hover:text-[#f4f1ec]"
                    >
                      <Layers className="h-3 w-3" />
                      Reel {selectedRun.linked_shortcode}
                    </button>
                  )}
                </div>

                {/* Inspector Tabs */}
                <div className="flex flex-wrap gap-1 border-b border-[#332f29] pb-2">
                  {(
                    [
                      { id: 'stages', label: 'Stages & DAG', count: selectedRun.stages?.length || 0 },
                      { id: 'events', label: 'Audit Log', count: selectedRun.events?.length || 0 },
                      { id: 'details', label: 'Details', count: 1 },
                    ] as { id: InspectorTab; label: string; count: number }[]
                  ).map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setActiveTab(tab.id)}
                      className={`shrink-0 whitespace-nowrap rounded-lg border px-2 py-1 text-[10px] font-medium transition ${
                        activeTab === tab.id
                          ? 'border-[#e87a3d] bg-[#e87a3d]/15 text-[#e87a3d]'
                          : 'border-[#332f29] bg-[#151412] text-[#b9b2a7] hover:text-[#f4f1ec]'
                      }`}
                    >
                      {tab.id === 'events' ? `${tab.label} (${tab.count})` : tab.id === 'stages' ? `${tab.label} (${tab.count})` : tab.label}
                    </button>
                  ))}
                </div>

                {loadingDetail ? (
                  <div className="flex items-center justify-center py-8 text-xs text-[#847d73]">
                    <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin text-[#e87a3d]" />
                    Loading run details...
                  </div>
                ) : (
                  <div className="max-h-[460px] space-y-2 overflow-y-auto pr-1 text-xs">
                    {activeTab === 'stages' && (
                      <div className="divide-y divide-[#332f29]/70 rounded-xl border border-[#332f29] bg-[#151412]">
                        {(selectedRun.stages || []).map((st) => {
                          const retryKey = `${selectedRun.id}:${st.stage}`;
                          const def = stageDefs.find((d) => d.stage === st.stage);
                          return (
                            <div key={st.stage} className="space-y-1 p-2.5 text-[11px]">
                              <div className="flex items-center justify-between gap-2">
                                <div className="flex min-w-0 items-center gap-1.5">
                                  <span className="font-mono text-[#847d73]">{STAGE_SHORT_LABEL[st.stage]}</span>
                                  <span className="truncate font-medium text-[#f4f1ec]">{def?.label || st.stage}</span>
                                  <span className={`font-mono text-[10px] ${STAGE_STATUS_TEXT[st.status] || 'text-[#847d73]'}`}>
                                    {st.status}
                                  </span>
                                </div>
                                <div className="flex shrink-0 items-center gap-1.5 tabular-nums">
                                  <span className="font-mono text-[10px] text-[#847d73]">{st.duration_ms}ms</span>
                                  <button
                                    type="button"
                                    disabled={Boolean(busyRetryKey) || busyBatch}
                                    onClick={() => void handleRetryRun(selectedRun.id, st.stage)}
                                    className="rounded border border-[#332f29] bg-[#1d1b18] px-1.5 py-0.5 text-[10px] text-[#b9b2a7] hover:border-[#e87a3d] hover:text-[#f4f1ec] disabled:opacity-50"
                                    title={`Retry ${st.stage} and dependent downstream stages`}
                                  >
                                    {busyRetryKey === retryKey ? '...' : 'Retry'}
                                  </button>
                                </div>
                              </div>
                              <div className="text-[10px] text-[#847d73] tabular-nums">
                                Depends on: {st.depends_on.length ? st.depends_on.join(', ') : 'none'} · Attempts: {st.attempt_count}/{st.max_retries + 1}
                              </div>
                              {st.output_summary && (
                                <p className="break-words text-[11px] text-[#b9b2a7]">{st.output_summary}</p>
                              )}
                              {st.error_message && (
                                <p className="break-words text-[10px] text-[#d9a043]">{st.error_message}</p>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}

                    {activeTab === 'events' && (
                      <div className="divide-y divide-[#332f29]/70 rounded-xl border border-[#332f29] bg-[#151412]">
                        {selectedRun.events && selectedRun.events.length > 0 ? (
                          selectedRun.events.map((ev) => (
                            <div key={ev.id} className="space-y-0.5 px-3 py-2 text-[11px]">
                              <div className="flex items-center justify-between gap-2">
                                <span
                                  className={`font-mono text-[10px] ${
                                    ev.level === 'error'
                                      ? 'text-[#d45a4f]'
                                      : ev.level === 'warn'
                                        ? 'text-[#d9a043]'
                                        : 'text-[#4ea876]'
                                  }`}
                                >
                                  {ev.event_type}{ev.stage ? ` · ${STAGE_SHORT_LABEL[ev.stage]}` : ''}
                                </span>
                                <span className="shrink-0 font-mono text-[10px] tabular-nums text-[#847d73]">
                                  {formatTs(ev.created_at)}
                                </span>
                              </div>
                              <p className="break-words text-[#b9b2a7]">{ev.message}</p>
                            </div>
                          ))
                        ) : (
                          <div className="p-3 text-[#847d73]">No audit events recorded for this run.</div>
                        )}
                      </div>
                    )}

                    {activeTab === 'details' && (
                      <div className="space-y-2 rounded-xl border border-[#332f29] bg-[#151412] p-3 text-[11px]">
                        {[
                          { label: 'Run ID', value: `#${selectedRun.id}`, icon: History },
                          { label: 'Capture ID', value: `#${selectedRun.capture_id}`, icon: Layers },
                          { label: 'Source ID', value: selectedRun.source_id ? `#${selectedRun.source_id}` : '—', icon: Layers },
                          { label: 'Trigger / Mode', value: `${selectedRun.trigger} / ${selectedRun.mode}`, icon: Workflow },
                          { label: 'Idempotency key', value: selectedRun.idempotency_key || 'auto (capture state)', icon: ShieldCheck },
                          { label: 'Started', value: formatTs(selectedRun.started_at), icon: Clock },
                          { label: 'Finished', value: formatTs(selectedRun.finished_at), icon: Clock },
                          { label: 'Duration', value: `${selectedRun.duration_ms} ms`, icon: Clock },
                        ].map((row) => (
                          <div key={row.label} className="flex items-center justify-between gap-2">
                            <span className="text-[#847d73]">{row.label}</span>
                            <span className="max-w-[200px] truncate font-mono tabular-nums text-[#f4f1ec]">
                              {row.value}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </aside>
          )}
        </div>
      )}

      {importTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
          <form
            onSubmit={handleImportSubmit}
            className="w-full max-w-lg space-y-3 rounded-2xl border border-[#332f29] bg-[#1d1b18] p-5 shadow-2xl"
          >
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-[#f4f1ec]">
                  Import content for Capture #{importTarget.capture_id}
                </h3>
                <p className="mt-0.5 text-[11px] text-[#847d73]">
                  Links user-supplied text or a local text/Markdown file to the original capture URL with <span className="font-mono text-[#b9b2a7]">manual_import</span> provenance, then runs Stage 1H Understanding.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setImportTarget(null)}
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
                placeholder="Author / handle (optional)"
                className="rounded-xl border border-[#332f29] bg-[#151412] px-3 py-2 text-xs text-[#f4f1ec] placeholder:text-[#847d73] outline-none focus:border-[#e87a3d]"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] text-[#b9b2a7]">
                Load from local file (.txt, .md, .csv, .json) or paste below
              </label>
              <input
                type="file"
                accept=".txt,.md,.markdown,.csv,.json,text/plain,text/markdown"
                onChange={handleImportFileChange}
                className="block w-full text-[11px] text-[#b9b2a7] file:mr-3 file:rounded-lg file:border file:border-[#332f29] file:bg-[#151412] file:px-2.5 file:py-1 file:text-[11px] file:text-[#f4f1ec]"
              />
            </div>
            <textarea
              value={importContent}
              onChange={(e) => {
                setImportContent(e.target.value);
                if (importMethod === 'user_file' && !e.target.value) setImportMethod('user_paste');
              }}
              rows={7}
              placeholder="Paste post text, transcript, article body, or product details..."
              className="w-full rounded-xl border border-[#332f29] bg-[#151412] p-3 text-xs text-[#f4f1ec] placeholder:text-[#847d73] outline-none focus:border-[#e87a3d]"
            />
            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setImportTarget(null)}
                className="rounded-xl border border-[#332f29] bg-[#151412] px-3 py-1.5 text-xs text-[#b9b2a7] hover:text-[#f4f1ec]"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busyImport || importContent.trim().length < 10}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[#e87a3d] px-3.5 py-1.5 text-xs font-semibold text-[#151412] hover:opacity-90 disabled:opacity-50"
              >
                {busyImport ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FileUp className="h-3.5 w-3.5" />}
                Import &amp; Analyze
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
