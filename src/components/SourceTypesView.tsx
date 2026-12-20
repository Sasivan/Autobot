import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ExternalLink,
  FlaskConical,
  GitBranch,
  Loader2,
  Play,
  RefreshCw,
  Search,
  Sparkles,
  X,
} from 'lucide-react';
import type {
  SourceCapabilities,
  SourcePreviewResult,
  SourceRecord,
  SourcesListResponse,
  SourcesSummary,
  SourceSupportStatus,
} from '../types';

interface Props {
  onOpenReel: (shortcode: string) => void;
  onOpenCapture: () => void;
}

const CAPABILITY_LABELS: { key: keyof SourceCapabilities; label: string }[] = [
  { key: 'supports_metadata', label: 'Metadata' },
  { key: 'supports_media', label: 'Media' },
  { key: 'supports_web_extract', label: 'Web extract' },
  { key: 'supports_repo_extract', label: 'Repo extract' },
  { key: 'supports_doc_extract', label: 'Doc extract' },
  { key: 'supports_ocr', label: 'OCR' },
  { key: 'supports_transcription', label: 'Transcription' },
];

const SUPPORT_BADGE: Record<SourceSupportStatus, string> = {
  supported: 'border-[#4ea876]/40 bg-[#4ea876]/10 text-[#4ea876]',
  limited: 'border-[#d9a043]/40 bg-[#d9a043]/10 text-[#d9a043]',
  unsupported: 'border-[#d45a4f]/40 bg-[#d45a4f]/10 text-[#d45a4f]',
};

const QUICK_TEST_URLS = [
  'https://twitter.com/exampledev/status/9876543210?s=20&utm_source=share',
  'https://youtu.be/dQw4w9WgXcQ?t=42&si=abc123',
  'https://evil.com/github.com/owner/repo',
  'https://notinstagram.com/reel/FAKE12345/',
  'https://arxiv.org/pdf/2303.08774.pdf',
];

function isSafeHttpUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const u = new URL(raw);
    return u.protocol === 'http:' || u.protocol === 'https:' ? raw : null;
  } catch {
    return null;
  }
}

function formatTs(ts: number | null | undefined): string {
  if (!ts) return '—';
  const d = new Date(ts * 1000);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function confidenceTone(conf: number): string {
  if (conf >= 0.9) return 'text-[#4ea876]';
  if (conf >= 0.75) return 'text-[#d9a043]';
  return 'text-[#b9b2a7]';
}

export const SourceTypesView: React.FC<Props> = ({ onOpenReel, onOpenCapture }) => {
  const [sources, setSources] = useState<SourceRecord[]>([]);
  const [summary, setSummary] = useState<SourcesSummary>({
    total_classified: 0,
    pending_captures: 0,
    supported_count: 0,
    limited_count: 0,
    unsupported_count: 0,
    platform_count: 0,
    unique_canonical_count: 0,
    duplicate_canonical_groups: 0,
    platforms: [],
    source_types: [],
  });
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [runningBatch, setRunningBatch] = useState(false);
  const [reclassifyingId, setReclassifyingId] = useState<number | null>(null);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'warn' | 'error'; text: string } | null>(null);

  // Filters
  const [q, setQ] = useState('');
  const [platformFilter, setPlatformFilter] = useState('');
  const [typeFilter, setTypeFilter] = useState('');
  const [supportFilter, setSupportFilter] = useState('');

  // Inspector
  const [selected, setSelected] = useState<SourceRecord | null>(null);

  // Live preview sandbox
  const [previewUrl, setPreviewUrl] = useState('');
  const [previewing, setPreviewing] = useState(false);
  const [previewResult, setPreviewResult] = useState<SourcePreviewResult | null>(null);
  const [previewError, setPreviewError] = useState('');

  const loadSources = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      const params = new URLSearchParams();
      if (q.trim()) params.set('q', q.trim());
      if (platformFilter) params.set('platform', platformFilter);
      if (typeFilter) params.set('source_type', typeFilter);
      if (supportFilter) params.set('support_status', supportFilter);
      const res = await fetch(`/api/sources?${params.toString()}`);
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        setLoadError(body?.error || `Failed to load sources (HTTP ${res.status}).`);
        return;
      }
      const data = (await res.json()) as SourcesListResponse;
      setSources(data.sources || []);
      if (data.summary) setSummary(data.summary);
      setSelected((prev) => {
        if (!prev) return null;
        return (data.sources || []).find((s) => s.id === prev.id) || prev;
      });
    } catch (err) {
      setLoadError(`Could not reach /api/sources: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setLoading(false);
    }
  }, [q, platformFilter, typeFilter, supportFilter]);

  useEffect(() => {
    void loadSources();
  }, [loadSources]);

  const handleClassifyPending = async (force: boolean) => {
    if (runningBatch) return;
    setRunningBatch(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/sources/classify-pending', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ force }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setFeedback({ kind: 'error', text: data?.error || `Classification failed (HTTP ${res.status}).` });
        return;
      }
      if (data.scanned === 0) {
        setFeedback({ kind: 'warn', text: 'All captured records are already classified. Use "Reclassify all" to re-run rules.' });
      } else {
        setFeedback({
          kind: data.errors?.length ? 'warn' : 'ok',
          text: `Processed ${data.scanned} capture(s): ${data.created} newly classified, ${data.updated} updated${data.errors?.length ? `, ${data.errors.length} error(s)` : ''}.`,
        });
      }
      await loadSources();
    } catch (err) {
      setFeedback({
        kind: 'error',
        text: `Classification request failed: ${err instanceof Error ? err.message : String(err)}`,
      });
    } finally {
      setRunningBatch(false);
    }
  };

  const handleReclassifyOne = async (captureId: number) => {
    if (reclassifyingId === captureId) return;
    setReclassifyingId(captureId);
    setFeedback(null);
    try {
      const res = await fetch(`/api/sources/${captureId}/classify`, { method: 'POST' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        setFeedback({ kind: 'error', text: data?.error || `Failed to reclassify capture #${captureId}.` });
        return;
      }
      if (data.source) setSelected(data.source as SourceRecord);
      setFeedback({ kind: 'ok', text: `Reclassified capture #${captureId} (${data.source?.platform} / ${data.source?.source_type}).` });
      await loadSources();
    } catch (err) {
      setFeedback({
        kind: 'error',
        text: `Reclassify request failed: ${err instanceof Error ? err.message : String(err)}`,
      });
    } finally {
      setReclassifyingId(null);
    }
  };

  const runPreview = async (inputUrl: string) => {
    const trimmed = inputUrl.trim();
    if (!trimmed || previewing) return;
    setPreviewing(true);
    setPreviewError('');
    setPreviewResult(null);
    try {
      const res = await fetch('/api/sources/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: trimmed }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        setPreviewError(data?.error || `Could not classify URL (HTTP ${res.status}).`);
        return;
      }
      setPreviewResult(data.result as SourcePreviewResult);
    } catch (err) {
      setPreviewError(`Preview request failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setPreviewing(false);
    }
  };

  return (
    <div className="mx-auto max-w-6xl px-4 py-6">
      {/* Header */}
      <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-lg font-semibold text-[#f4f1ec]">
            <GitBranch className="h-5 w-5 text-[#e87a3d]" />
            Source Types
          </h1>
          <p className="mt-0.5 text-xs text-[#847d73]">
            Stage 1B deterministic source identification, URL normalization, canonical key generation, and support capability mapping.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={runningBatch}
            onClick={() => void handleClassifyPending(false)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#e87a3d] px-3 py-1.5 text-xs font-semibold text-[#151412] hover:bg-[#f08b53] disabled:opacity-60"
          >
            {runningBatch ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
            Classify pending{summary.pending_captures > 0 ? ` (${summary.pending_captures})` : ''}
          </button>
          <button
            type="button"
            disabled={runningBatch}
            onClick={() => void handleClassifyPending(true)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#332f29] bg-[#1d1b18] px-3 py-1.5 text-xs text-[#b9b2a7] hover:border-[#e87a3d] hover:text-[#f4f1ec] disabled:opacity-60"
          >
            <Sparkles className="h-3.5 w-3.5" />
            Reclassify all
          </button>
          <button
            type="button"
            onClick={() => void loadSources()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#332f29] bg-[#1d1b18] px-3 py-1.5 text-xs text-[#b9b2a7] hover:border-[#e87a3d] hover:text-[#f4f1ec]"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      {/* Scope disclaimer */}
      <div className="mb-5 rounded-xl border border-[#332f29] bg-[#1d1b18]/60 px-4 py-2.5 text-[11px] text-[#b9b2a7]">
        <span className="font-semibold text-[#f4f1ec]">Stage 1B scope:</span> Pure deterministic classification and URL normalization with zero network requests and zero AI calls. Original verbatim inputs remain untouched in <span className="font-mono text-[#f4f1ec]">captures</span>; metadata scraping and content extraction belong to Stages 1C–1H.
      </div>

      {feedback && (
        <div
          role="status"
          className={`mb-5 rounded-xl border px-4 py-2.5 text-xs ${
            feedback.kind === 'ok'
              ? 'border-[#4ea876]/40 bg-[#4ea876]/10 text-[#4ea876]'
              : feedback.kind === 'warn'
                ? 'border-[#d9a043]/40 bg-[#d9a043]/10 text-[#d9a043]'
                : 'border-[#d45a4f]/40 bg-[#d45a4f]/10 text-[#d45a4f]'
          }`}
        >
          {feedback.text}
        </div>
      )}

      {/* Live SQLite summary counters */}
      <div className="mb-5 grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-6">
        <div className="rounded-xl border border-[#332f29] bg-[#1d1b18] p-3">
          <div className="text-[10px] uppercase tracking-wider text-[#847d73]">Classified</div>
          <div className="mt-1 font-mono text-lg font-semibold text-[#f4f1ec]">{summary.total_classified}</div>
        </div>
        <div className="rounded-xl border border-[#332f29] bg-[#1d1b18] p-3">
          <div className="text-[10px] uppercase tracking-wider text-[#847d73]">Pending</div>
          <div className={`mt-1 font-mono text-lg font-semibold ${summary.pending_captures > 0 ? 'text-[#d9a043]' : 'text-[#847d73]'}`}>
            {summary.pending_captures}
          </div>
        </div>
        <div className="rounded-xl border border-[#332f29] bg-[#1d1b18] p-3">
          <div className="text-[10px] uppercase tracking-wider text-[#847d73]">Supported</div>
          <div className="mt-1 font-mono text-lg font-semibold text-[#4ea876]">{summary.supported_count}</div>
        </div>
        <div className="rounded-xl border border-[#332f29] bg-[#1d1b18] p-3">
          <div className="text-[10px] uppercase tracking-wider text-[#847d73]">Limited</div>
          <div className="mt-1 font-mono text-lg font-semibold text-[#d9a043]">{summary.limited_count}</div>
        </div>
        <div className="rounded-xl border border-[#332f29] bg-[#1d1b18] p-3">
          <div className="text-[10px] uppercase tracking-wider text-[#847d73]">Unsupported</div>
          <div className="mt-1 font-mono text-lg font-semibold text-[#d45a4f]">{summary.unsupported_count}</div>
        </div>
        <div className="rounded-xl border border-[#332f29] bg-[#1d1b18] p-3">
          <div className="text-[10px] uppercase tracking-wider text-[#847d73]">Platforms</div>
          <div className="mt-1 font-mono text-lg font-semibold text-[#f4f1ec]">{summary.platform_count}</div>
        </div>
      </div>

      {/* Live Preview Sandbox (does not persist to DB) */}
      <section className="mb-6 rounded-2xl border border-[#332f29] bg-[#1d1b18] p-4 sm:p-5">
        <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <FlaskConical className="h-4 w-4 text-[#e87a3d]" />
            <h2 className="text-xs font-semibold uppercase tracking-wider text-[#f4f1ec]">
              Test URL Classifier (no save)
            </h2>
          </div>
          <span className="text-[11px] text-[#847d73]">
            Verify platform rules, alias normalization, tracking stripping &amp; hostname guards
          </span>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void runPreview(previewUrl);
          }}
          className="flex flex-col gap-2 sm:flex-row"
        >
          <input
            type="text"
            value={previewUrl}
            onChange={(e) => setPreviewUrl(e.target.value)}
            placeholder="Paste any URL to test classification & normalization..."
            className="flex-1 rounded-xl border border-[#332f29] bg-[#151412] px-3 py-2 text-xs text-[#f4f1ec] placeholder:text-[#847d73]/80 outline-none focus:border-[#e87a3d]"
          />
          <button
            type="submit"
            disabled={previewing || !previewUrl.trim()}
            className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-[#26231f] border border-[#332f29] px-4 py-2 text-xs font-medium text-[#f4f1ec] hover:border-[#e87a3d] disabled:opacity-50"
          >
            {previewing && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            Test Rule
          </button>
        </form>

        <div className="mt-2.5 flex flex-wrap gap-1.5">
          {QUICK_TEST_URLS.map((u) => (
            <button
              key={u}
              type="button"
              onClick={() => {
                setPreviewUrl(u);
                void runPreview(u);
              }}
              className="rounded-lg border border-[#332f29] bg-[#151412] px-2 py-1 font-mono text-[10px] text-[#b9b2a7] hover:border-[#e87a3d]/70 hover:text-[#f4f1ec]"
            >
              {u.replace(/^https?:\/\//, '').slice(0, 38)}
            </button>
          ))}
        </div>

        {previewError && (
          <div className="mt-3 flex items-center gap-2 rounded-lg border border-[#d45a4f]/40 bg-[#d45a4f]/10 px-3 py-2 text-xs text-[#d45a4f]">
            <AlertCircle className="h-3.5 w-3.5 shrink-0" />
            <span>{previewError}</span>
          </div>
        )}

        {previewResult && (
          <div className="mt-3 rounded-xl border border-[#332f29] bg-[#151412] p-3 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="rounded bg-[#e87a3d]/15 px-2 py-0.5 font-mono text-[10px] font-semibold uppercase text-[#e87a3d]">
                  {previewResult.platform}
                </span>
                <span className="rounded bg-[#26231f] px-2 py-0.5 font-mono text-[10px] uppercase text-[#f4f1ec]">
                  {previewResult.source_type}
                </span>
                <span className={`rounded border px-1.5 py-0.5 text-[10px] ${SUPPORT_BADGE[previewResult.support_status]}`}>
                  {previewResult.support_status}
                </span>
                <span className="font-mono text-[10px] text-[#847d73]">{previewResult.classification_method}</span>
              </div>
              <span className={`font-mono text-[11px] font-semibold ${confidenceTone(previewResult.confidence)}`}>
                {Math.round(previewResult.confidence * 100)}% conf
              </span>
            </div>
            <div className="mt-2 grid gap-2 sm:grid-cols-2">
              <div>
                <div className="text-[10px] uppercase tracking-wider text-[#847d73]">Normalized URL</div>
                <div className="mt-0.5 break-all font-mono text-[11px] text-[#f4f1ec]">
                  {previewResult.normalized_url || '—'}
                </div>
              </div>
              <div>
                <div className="text-[10px] uppercase tracking-wider text-[#847d73]">Canonical Key</div>
                <div className="mt-0.5 break-all font-mono text-[11px] text-[#b9b2a7]">
                  {previewResult.canonical_key}
                </div>
              </div>
            </div>
            {previewResult.tracking_params_removed.length > 0 && (
              <div className="mt-2 text-[11px] text-[#847d73]">
                Tracking params removed:{' '}
                <span className="font-mono text-[#d9a043]">
                  {previewResult.tracking_params_removed.join(', ')}
                </span>
              </div>
            )}
            {previewResult.uncertainty_note && (
              <div className="mt-1.5 text-[11px] text-[#d9a043]">{previewResult.uncertainty_note}</div>
            )}
          </div>
        )}
      </section>

      {/* Filters */}
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <div className="relative min-w-[220px] flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#847d73]" />
          <input
            type="text"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search input, normalized URL, platform, canonical key..."
            className="w-full rounded-xl border border-[#332f29] bg-[#1d1b18] py-2 pl-9 pr-3 text-xs text-[#f4f1ec] placeholder:text-[#847d73] outline-none focus:border-[#e87a3d]"
          />
        </div>
        <select
          value={platformFilter}
          onChange={(e) => setPlatformFilter(e.target.value)}
          className="rounded-xl border border-[#332f29] bg-[#1d1b18] px-3 py-2 text-xs text-[#f4f1ec] outline-none focus:border-[#e87a3d]"
        >
          <option value="">All platforms</option>
          {summary.platforms.map((p) => (
            <option key={p.name} value={p.name}>
              {p.name} ({p.count})
            </option>
          ))}
        </select>
        <select
          value={typeFilter}
          onChange={(e) => setTypeFilter(e.target.value)}
          className="rounded-xl border border-[#332f29] bg-[#1d1b18] px-3 py-2 text-xs text-[#f4f1ec] outline-none focus:border-[#e87a3d]"
        >
          <option value="">All source types</option>
          {summary.source_types.map((t) => (
            <option key={t.name} value={t.name}>
              {t.name} ({t.count})
            </option>
          ))}
        </select>
        <select
          value={supportFilter}
          onChange={(e) => setSupportFilter(e.target.value)}
          className="rounded-xl border border-[#332f29] bg-[#1d1b18] px-3 py-2 text-xs text-[#f4f1ec] outline-none focus:border-[#e87a3d]"
        >
          <option value="">All support levels</option>
          <option value="supported">Supported</option>
          <option value="limited">Limited</option>
          <option value="unsupported">Unsupported</option>
        </select>
      </div>

      {loadError && (
        <div className="mb-4 rounded-xl border border-[#d45a4f]/40 bg-[#d45a4f]/10 px-4 py-3 text-xs text-[#d45a4f]">
          {loadError}
        </div>
      )}

      {/* Persisted Source Records + Inspector */}
      <div className="grid gap-4 lg:grid-cols-3">
        <div className={selected ? 'min-w-0 lg:col-span-2' : 'min-w-0 lg:col-span-3'}>
          {loading ? (
            <div className="flex items-center justify-center py-14 text-sm text-[#847d73]">
              <Loader2 className="mr-2 h-4 w-4 animate-spin text-[#e87a3d]" />
              Loading classified sources...
            </div>
          ) : sources.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-[#332f29] bg-[#1d1b18]/50 px-6 py-14 text-center">
              <p className="text-sm font-medium text-[#f4f1ec]">
                {summary.pending_captures > 0
                  ? `${summary.pending_captures} captured record(s) awaiting Stage 1B classification.`
                  : 'No classified sources match your current view.'}
              </p>
              <p className="mx-auto mt-1.5 max-w-md text-xs text-[#847d73]">
                {summary.pending_captures > 0
                  ? 'Click "Classify pending" above to identify platforms, source types, canonical keys, and normalized URLs.'
                  : 'Capture URLs or files on the Capture tab first, then classify them here.'}
              </p>
              {summary.pending_captures === 0 && summary.total_classified === 0 && (
                <button
                  type="button"
                  onClick={onOpenCapture}
                  className="mt-4 rounded-xl border border-[#332f29] bg-[#1d1b18] px-4 py-2 text-xs font-medium text-[#f4f1ec] hover:border-[#e87a3d]"
                >
                  Open Capture Tab
                </button>
              )}
            </div>
          ) : (
            <div className="space-y-2.5">
              {sources.map((src) => {
                const isSelected = selected?.id === src.id;
                return (
                  <article
                    key={src.id}
                    onClick={() => setSelected(src)}
                    className={`cursor-pointer rounded-xl border p-3.5 transition ${
                      isSelected
                        ? 'border-[#e87a3d] bg-[#1d1b18]'
                        : 'border-[#332f29] bg-[#1d1b18]/80 hover:border-[#e87a3d]/60'
                    }`}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-mono text-[10px] text-[#847d73]">cap #{src.capture_id}</span>
                          <span className="rounded bg-[#e87a3d]/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase text-[#e87a3d]">
                            {src.platform}
                          </span>
                          <span className="rounded bg-[#26231f] px-1.5 py-0.5 font-mono text-[10px] uppercase text-[#f4f1ec]">
                            {src.source_type}
                          </span>
                          <span className={`rounded border px-1.5 py-0.5 text-[10px] ${SUPPORT_BADGE[src.support_status]}`}>
                            {src.support_status}
                          </span>
                          <span className="font-mono text-[10px] text-[#847d73]">
                            {src.classification_method}
                          </span>
                        </div>

                        <div className="mt-1.5 truncate text-xs font-medium text-[#f4f1ec]">
                          {src.capture_title || src.original_input}
                        </div>
                        <div className="mt-0.5 truncate font-mono text-[11px] text-[#847d73]">
                          {src.normalized_url || src.canonical_key}
                        </div>
                        {src.tracking_params_removed.length > 0 && (
                          <div className="mt-1 text-[10px] text-[#d9a043]">
                            Stripped: {src.tracking_params_removed.join(', ')}
                          </div>
                        )}
                      </div>

                      <div className="shrink-0 text-right">
                        <div className={`font-mono text-xs font-semibold ${confidenceTone(src.confidence)}`}>
                          {Math.round(src.confidence * 100)}%
                        </div>
                        <div className="mt-0.5 font-mono text-[10px] text-[#847d73]">
                          {formatTs(src.updated_at)}
                        </div>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>

        {/* Source Inspector */}
        {selected && (
          <aside className="min-w-0 rounded-2xl border border-[#332f29] bg-[#1d1b18] p-4 text-xs lg:sticky lg:top-20 lg:self-start">
            <div className="flex items-start justify-between gap-2 border-b border-[#332f29] pb-3">
              <div>
                <div className="font-mono text-[10px] text-[#e87a3d]">
                  Source #{selected.id} · Capture #{selected.capture_id}
                </div>
                <h2 className="mt-0.5 text-sm font-semibold text-[#f4f1ec]">
                  {selected.platform} / {selected.source_type}
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setSelected(null)}
                className="rounded p-1 text-[#847d73] hover:text-[#f4f1ec]"
                aria-label="Close source inspector"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <dl className="mt-3 space-y-2.5">
              <div>
                <dt className="text-[10px] uppercase tracking-wider text-[#847d73]">Original input (preserved)</dt>
                <dd className="mt-0.5 break-all font-mono text-[11px] text-[#b9b2a7]">
                  {selected.original_input}
                </dd>
              </div>
              {selected.normalized_url && (
                <div>
                  <dt className="text-[10px] uppercase tracking-wider text-[#847d73]">Normalized URL</dt>
                  <dd className="mt-0.5 break-all font-mono text-[11px] text-[#e87a3d]">
                    {isSafeHttpUrl(selected.normalized_url) ? (
                      <a
                        href={isSafeHttpUrl(selected.normalized_url)!}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-start gap-1 hover:underline"
                      >
                        <span>{selected.normalized_url}</span>
                        <ExternalLink className="mt-0.5 h-3 w-3 shrink-0" />
                      </a>
                    ) : (
                      selected.normalized_url
                    )}
                  </dd>
                </div>
              )}
              <div>
                <dt className="text-[10px] uppercase tracking-wider text-[#847d73]">Canonical key</dt>
                <dd className="mt-0.5 break-all font-mono text-[10px] text-[#f4f1ec]">
                  {selected.canonical_key}
                </dd>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <dt className="text-[10px] uppercase tracking-wider text-[#847d73]">Method</dt>
                  <dd className="mt-0.5 font-mono text-[10px] text-[#b9b2a7]">
                    {selected.classification_method}
                  </dd>
                </div>
                <div>
                  <dt className="text-[10px] uppercase tracking-wider text-[#847d73]">Confidence</dt>
                  <dd className={`mt-0.5 font-mono text-xs font-semibold ${confidenceTone(selected.confidence)}`}>
                    {Math.round(selected.confidence * 100)}%
                  </dd>
                </div>
              </div>
              {selected.uncertainty_note && (
                <div className="rounded-lg border border-[#d9a043]/30 bg-[#d9a043]/10 px-2.5 py-2 text-[11px] text-[#d9a043]">
                  {selected.uncertainty_note}
                </div>
              )}
              {selected.tracking_params_removed.length > 0 && (
                <div>
                  <dt className="text-[10px] uppercase tracking-wider text-[#847d73]">Tracking params stripped</dt>
                  <dd className="mt-1 flex flex-wrap gap-1">
                    {selected.tracking_params_removed.map((p) => (
                      <span
                        key={p}
                        className="rounded border border-[#d9a043]/30 bg-[#d9a043]/10 px-1.5 py-0.5 font-mono text-[10px] text-[#d9a043]"
                      >
                        {p}
                      </span>
                    ))}
                  </dd>
                </div>
              )}
              <div>
                <dt className="text-[10px] uppercase tracking-wider text-[#847d73]">Planned pipeline capabilities</dt>
                <dd className="mt-1.5 flex flex-wrap gap-1">
                  {CAPABILITY_LABELS.map(({ key, label }) => {
                    const enabled = Boolean(selected.capabilities?.[key]);
                    return (
                      <span
                        key={key}
                        className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] ${
                          enabled
                            ? 'border-[#4ea876]/40 bg-[#4ea876]/10 text-[#4ea876]'
                            : 'border-[#332f29] bg-[#151412] text-[#847d73]'
                        }`}
                      >
                        {enabled && <CheckCircle2 className="h-2.5 w-2.5" />}
                        {label}
                      </span>
                    );
                  })}
                </dd>
              </div>
              <div>
                <dt className="text-[10px] uppercase tracking-wider text-[#847d73]">Parsed structural metadata</dt>
                <dd className="mt-1 rounded-lg border border-[#332f29] bg-[#151412] p-2 font-mono text-[10px] text-[#b9b2a7]">
                  <pre className="whitespace-pre-wrap break-all">
                    {JSON.stringify(selected.source_meta, null, 2)}
                  </pre>
                </dd>
              </div>

              {selected.linked_shortcode && (
                <div>
                  <button
                    type="button"
                    onClick={() => onOpenReel(selected.linked_shortcode!)}
                    className="inline-flex items-center gap-1 font-mono text-xs text-[#4ea876] hover:underline"
                  >
                    Open {selected.linked_shortcode} in Library
                    <ExternalLink className="h-3 w-3" />
                  </button>
                </div>
              )}

              <div className="border-t border-[#332f29] pt-3">
                <button
                  type="button"
                  disabled={reclassifyingId === selected.capture_id}
                  onClick={() => void handleReclassifyOne(selected.capture_id)}
                  className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-[#332f29] bg-[#151412] px-3 py-2 text-xs font-medium text-[#f4f1ec] hover:border-[#e87a3d] disabled:opacity-60"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${reclassifyingId === selected.capture_id ? 'animate-spin' : ''}`} />
                  Reclassify capture #{selected.capture_id}
                </button>
              </div>
            </dl>
          </aside>
        )}
      </div>
    </div>
  );
};
