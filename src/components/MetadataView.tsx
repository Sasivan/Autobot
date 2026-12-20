import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  Clock,
  ExternalLink,
  FileSearch,
  Loader2,
  Play,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldAlert,
  Sparkles,
  X,
} from 'lucide-react';
import type {
  MetadataListResponse,
  MetadataStatus,
  MetadataSummary,
  SourceMetadataRecord,
} from '../types';

interface Props {
  onOpenReel: (shortcode: string) => void;
  onOpenSources: () => void;
}

const STATUS_BADGE: Record<MetadataStatus, string> = {
  extracted: 'border-[#4ea876]/40 bg-[#4ea876]/10 text-[#4ea876]',
  partial: 'border-[#d9a043]/40 bg-[#d9a043]/10 text-[#d9a043]',
  unavailable: 'border-[#847d73]/40 bg-[#847d73]/10 text-[#b9b2a7]',
  failed: 'border-[#d45a4f]/40 bg-[#d45a4f]/10 text-[#d45a4f]',
};

function safeHttpOrMediaUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  if (raw.startsWith('/media/')) return raw;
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

function formatBytes(bytes: number | null | undefined): string {
  if (bytes == null || bytes < 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatCacheState(item: SourceMetadataRecord): { label: string; active: boolean } {
  const nowS = Math.floor(Date.now() / 1000);
  if (item.cached_until && item.cached_until > nowS && (item.status === 'extracted' || item.status === 'partial')) {
    const hrs = Math.max(1, Math.round((item.cached_until - nowS) / 3600));
    return { label: `Cached (~${hrs}h left)`, active: true };
  }
  return { label: 'Expired / uncached', active: false };
}

export const MetadataView: React.FC<Props> = ({ onOpenReel, onOpenSources }) => {
  const [items, setItems] = useState<SourceMetadataRecord[]>([]);
  const [summary, setSummary] = useState<MetadataSummary>({
    total_rows: 0,
    pending_sources: 0,
    extracted_count: 0,
    partial_count: 0,
    unavailable_count: 0,
    failed_count: 0,
    preserved_count: 0,
    providers: [],
    platforms: [],
  });
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [runningBatch, setRunningBatch] = useState(false);
  const [runningOneId, setRunningOneId] = useState<number | null>(null);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'warn' | 'error'; text: string } | null>(null);

  // Filters
  const [q, setQ] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [providerFilter, setProviderFilter] = useState('');
  const [platformFilter, setPlatformFilter] = useState('');

  // Inspector
  const [selected, setSelected] = useState<SourceMetadataRecord | null>(null);
  const [brokenThumb, setBrokenThumb] = useState<Set<string>>(() => new Set());

  const loadMetadata = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      const params = new URLSearchParams();
      if (q.trim()) params.set('q', q.trim());
      if (statusFilter) params.set('status', statusFilter);
      if (providerFilter) params.set('provider', providerFilter);
      if (platformFilter) params.set('platform', platformFilter);
      const res = await fetch(`/api/metadata?${params.toString()}`);
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        setLoadError(body?.error || `Failed to load metadata (HTTP ${res.status}).`);
        return;
      }
      const data = (await res.json()) as MetadataListResponse;
      setItems(data.items || []);
      if (data.summary) setSummary(data.summary);
      setSelected((prev) => {
        if (!prev) return null;
        return (data.items || []).find((m) => m.source_id === prev.source_id) || prev;
      });
    } catch (err) {
      setLoadError(`Could not reach /api/metadata: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setLoading(false);
    }
  }, [q, statusFilter, providerFilter, platformFilter]);

  useEffect(() => {
    void loadMetadata();
  }, [loadMetadata]);

  const handleBatchExtract = async (mode: 'pending' | 'all' | 'failed', force: boolean) => {
    if (runningBatch) return;
    setRunningBatch(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/metadata/extract-pending', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode, force }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setFeedback({ kind: 'error', text: data?.error || `Batch metadata extraction failed (HTTP ${res.status}).` });
        return;
      }
      if (data.scanned === 0) {
        setFeedback({ kind: 'warn', text: mode === 'pending' ? 'All classified sources already have metadata records. Use "Refresh (cached)" or "Force refresh all".' : 'No matching sources found for this action.' });
      } else {
        setFeedback({
          kind: data.failed_or_unavailable > 0 && data.extracted === 0 && data.cached === 0 ? 'warn' : 'ok',
          text: `Scanned ${data.scanned} source(s): ${data.extracted} extracted/updated, ${data.cached} served from cache, ${data.failed_or_unavailable} failed/unavailable.`,
        });
      }
      await loadMetadata();
    } catch (err) {
      setFeedback({ kind: 'error', text: `Metadata extraction request failed: ${err instanceof Error ? err.message : String(err)}` });
    } finally {
      setRunningBatch(false);
    }
  };

  const handleExtractOne = async (sourceId: number, force: boolean) => {
    if (runningOneId === sourceId) return;
    setRunningOneId(sourceId);
    setFeedback(null);
    try {
      const res = await fetch(`/api/metadata/${sourceId}/extract`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ force }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        setFeedback({ kind: 'error', text: data?.error || `Metadata extraction failed for source #${sourceId}.` });
        return;
      }
      const meta = data.metadata as SourceMetadataRecord | undefined;
      if (meta) setSelected(meta);
      setFeedback({
        kind: meta?.status === 'failed' ? 'warn' : 'ok',
        text: data.cached
          ? `Source #${sourceId} served from 24h cache (no network call made).`
          : `Source #${sourceId} refreshed: status "${meta?.status}"${meta?.preserved_previous ? ' (previous valid metadata preserved)' : ''}.`,
      });
      await loadMetadata();
    } catch (err) {
      setFeedback({ kind: 'error', text: `Request failed: ${err instanceof Error ? err.message : String(err)}` });
    } finally {
      setRunningOneId(null);
    }
  };

  return (
    <div className="mx-auto max-w-6xl px-4 py-6">
      {/* Header */}
      <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-lg font-semibold text-[#f4f1ec]">
            <FileSearch className="h-5 w-5 text-[#e87a3d]" />
            Metadata Verification
          </h1>
          <p className="mt-0.5 text-xs text-[#847d73]">
            Stage 1C universal metadata extraction with per-field provenance, 24-hour caching, and safe failure handling that preserves prior valid data.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={runningBatch}
            onClick={() => void handleBatchExtract('pending', false)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#e87a3d] px-3 py-1.5 text-xs font-semibold text-[#151412] hover:bg-[#f08b53] disabled:opacity-60"
          >
            {runningBatch ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
            Extract pending{summary.pending_sources > 0 ? ` (${summary.pending_sources})` : ''}
          </button>
          <button
            type="button"
            disabled={runningBatch}
            onClick={() => void handleBatchExtract('all', false)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#332f29] bg-[#1d1b18] px-3 py-1.5 text-xs text-[#b9b2a7] hover:border-[#e87a3d] hover:text-[#f4f1ec] disabled:opacity-60"
          >
            <Clock className="h-3.5 w-3.5" />
            Refresh (cached)
          </button>
          <button
            type="button"
            disabled={runningBatch}
            onClick={() => void handleBatchExtract('all', true)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#332f29] bg-[#1d1b18] px-3 py-1.5 text-xs text-[#b9b2a7] hover:border-[#e87a3d] hover:text-[#f4f1ec] disabled:opacity-60"
          >
            <Sparkles className="h-3.5 w-3.5" />
            Force refresh all
          </button>
          <button
            type="button"
            onClick={() => void loadMetadata()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#332f29] bg-[#1d1b18] px-3 py-1.5 text-xs text-[#b9b2a7] hover:border-[#e87a3d] hover:text-[#f4f1ec]"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Reload
          </button>
        </div>
      </div>

      {/* Scope disclaimer */}
      <div className="mb-5 rounded-xl border border-[#332f29] bg-[#1d1b18]/60 px-4 py-2.5 text-[11px] text-[#b9b2a7]">
        <span className="font-semibold text-[#f4f1ec]">Stage 1C scope:</span> Extracts lightweight public metadata and local file headers/properties (via GitHub API, YouTube/X oEmbed, Reddit JSON, arXiv Atom, HTML meta, HTTP HEAD, local file scan, and ffprobe) with zero paid APIs. Media downloading, transcription, OCR, and full content extraction belong to Stages 1D–1H.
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
          <div className="text-[10px] uppercase tracking-wider text-[#847d73]">Extracted</div>
          <div className="mt-1 font-mono text-lg font-semibold text-[#4ea876]">{summary.extracted_count}</div>
        </div>
        <div className="rounded-xl border border-[#332f29] bg-[#1d1b18] p-3">
          <div className="text-[10px] uppercase tracking-wider text-[#847d73]">Pending</div>
          <div className={`mt-1 font-mono text-lg font-semibold ${summary.pending_sources > 0 ? 'text-[#d9a043]' : 'text-[#847d73]'}`}>
            {summary.pending_sources}
          </div>
        </div>
        <div className="rounded-xl border border-[#332f29] bg-[#1d1b18] p-3">
          <div className="text-[10px] uppercase tracking-wider text-[#847d73]">Partial</div>
          <div className="mt-1 font-mono text-lg font-semibold text-[#d9a043]">{summary.partial_count}</div>
        </div>
        <div className="rounded-xl border border-[#332f29] bg-[#1d1b18] p-3">
          <div className="text-[10px] uppercase tracking-wider text-[#847d73]">Unavailable</div>
          <div className="mt-1 font-mono text-lg font-semibold text-[#b9b2a7]">{summary.unavailable_count}</div>
        </div>
        <div className="rounded-xl border border-[#332f29] bg-[#1d1b18] p-3">
          <div className="text-[10px] uppercase tracking-wider text-[#847d73]">Failed</div>
          <div className={`mt-1 font-mono text-lg font-semibold ${summary.failed_count > 0 ? 'text-[#d45a4f]' : 'text-[#847d73]'}`}>
            {summary.failed_count}
          </div>
        </div>
        <div className="rounded-xl border border-[#332f29] bg-[#1d1b18] p-3">
          <div className="text-[10px] uppercase tracking-wider text-[#847d73]">Preserved</div>
          <div className="mt-1 font-mono text-lg font-semibold text-[#f4f1ec]">{summary.preserved_count}</div>
        </div>
      </div>

      {/* Filters */}
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <div className="relative min-w-[220px] flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#847d73]" />
          <input
            type="text"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search title, description, author, URL, provider..."
            className="w-full rounded-xl border border-[#332f29] bg-[#1d1b18] py-2 pl-9 pr-3 text-xs text-[#f4f1ec] placeholder:text-[#847d73] outline-none focus:border-[#e87a3d]"
          />
        </div>
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="rounded-xl border border-[#332f29] bg-[#1d1b18] px-3 py-2 text-xs text-[#f4f1ec] outline-none focus:border-[#e87a3d]"
        >
          <option value="">All statuses</option>
          <option value="extracted">Extracted</option>
          <option value="partial">Partial</option>
          <option value="unavailable">Unavailable</option>
          <option value="failed">Failed</option>
        </select>
        <select
          value={providerFilter}
          onChange={(e) => setProviderFilter(e.target.value)}
          className="rounded-xl border border-[#332f29] bg-[#1d1b18] px-3 py-2 text-xs text-[#f4f1ec] outline-none focus:border-[#e87a3d]"
        >
          <option value="">All providers</option>
          {summary.providers.map((p) => (
            <option key={p.name} value={p.name}>
              {p.name} ({p.count})
            </option>
          ))}
        </select>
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
      </div>

      {loadError && (
        <div className="mb-4 rounded-xl border border-[#d45a4f]/40 bg-[#d45a4f]/10 px-4 py-3 text-xs text-[#d45a4f]">
          {loadError}
        </div>
      )}

      {/* List + Inspector (min-w-0 prevents mobile horizontal overflow) */}
      <div className="grid gap-4 lg:grid-cols-3">
        <div className={selected ? 'min-w-0 lg:col-span-2' : 'min-w-0 lg:col-span-3'}>
          {loading ? (
            <div className="flex items-center justify-center py-14 text-sm text-[#847d73]">
              <Loader2 className="mr-2 h-4 w-4 animate-spin text-[#e87a3d]" />
              Loading extracted metadata...
            </div>
          ) : items.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-[#332f29] bg-[#1d1b18]/50 px-6 py-14 text-center">
              <p className="text-sm font-medium text-[#f4f1ec]">
                {summary.pending_sources > 0
                  ? `${summary.pending_sources} classified source(s) awaiting Stage 1C metadata extraction.`
                  : 'No metadata records match your current view.'}
              </p>
              <p className="mx-auto mt-1.5 max-w-md text-xs text-[#847d73]">
                {summary.pending_sources > 0
                  ? 'Click "Extract pending" above to collect lightweight metadata with provenance and caching.'
                  : 'Classify captures on the Sources tab first, then extract metadata here.'}
              </p>
              {summary.pending_sources === 0 && summary.total_rows === 0 && (
                <button
                  type="button"
                  onClick={onOpenSources}
                  className="mt-4 rounded-xl border border-[#332f29] bg-[#1d1b18] px-4 py-2 text-xs font-medium text-[#f4f1ec] hover:border-[#e87a3d]"
                >
                  Open Sources Tab
                </button>
              )}
            </div>
          ) : (
            <div className="space-y-2.5">
              {items.map((item) => {
                const isSelected = selected?.source_id === item.source_id;
                const cache = formatCacheState(item);
                return (
                  <article
                    key={item.source_id}
                    onClick={() => setSelected(item)}
                    className={`cursor-pointer rounded-xl border p-3.5 transition ${
                      isSelected
                        ? 'border-[#e87a3d] bg-[#1d1b18]'
                        : 'border-[#332f29] bg-[#1d1b18]/80 hover:border-[#e87a3d]/60'
                    }`}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-mono text-[10px] text-[#847d73]">src #{item.source_id}</span>
                          <span className="rounded bg-[#e87a3d]/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase text-[#e87a3d]">
                            {item.platform || 'unknown'}
                          </span>
                          <span className={`rounded border px-1.5 py-0.5 text-[10px] ${STATUS_BADGE[item.status]}`}>
                            {item.status}
                          </span>
                          <span className="rounded bg-[#26231f] px-1.5 py-0.5 font-mono text-[10px] text-[#b9b2a7]">
                            {item.provider || 'no_provider'}
                          </span>
                          {item.preserved_previous && (
                            <span className="inline-flex items-center gap-0.5 rounded border border-[#d9a043]/40 bg-[#d9a043]/10 px-1.5 py-0.5 text-[10px] text-[#d9a043]">
                              <ShieldAlert className="h-2.5 w-2.5" />
                              preserved
                            </span>
                          )}
                        </div>
                        <h3 className="mt-1.5 truncate text-sm font-semibold text-[#f4f1ec]">
                          {item.title || item.capture_title || item.original_input || `Source #${item.source_id}`}
                        </h3>
                        {item.description && (
                          <p className="mt-0.5 line-clamp-2 text-xs text-[#b9b2a7]">{item.description}</p>
                        )}
                        {!item.description && item.last_error && (
                          <p className="mt-0.5 flex items-center gap-1 text-[11px] text-[#d45a4f]">
                            <AlertCircle className="h-3 w-3 shrink-0" />
                            <span className="truncate">{item.last_error}</span>
                          </p>
                        )}
                        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 font-mono text-[10px] text-[#847d73]">
                          {item.author && <span>by {item.author}</span>}
                          {item.site_name && <span>{item.site_name}</span>}
                          <span>{Object.keys(item.provenance || {}).length} provenance field(s)</span>
                          <span className={cache.active ? 'text-[#4ea876]' : 'text-[#847d73]'}>{cache.label}</span>
                        </div>
                      </div>
                      <div className="shrink-0 text-right font-mono text-[10px] text-[#847d73]">
                        <div>{formatTs(item.last_checked_at)}</div>
                        <div className="mt-0.5">
                          {item.http_status ? `HTTP ${item.http_status}` : `tries: ${item.attempt_count}`}
                        </div>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>

        {/* Sticky Inspector */}
        {selected && (
          <aside className="min-w-0 rounded-2xl border border-[#332f29] bg-[#1d1b18] p-4 text-xs lg:sticky lg:top-20 lg:self-start">
            <div className="flex items-start justify-between gap-2 border-b border-[#332f29] pb-3">
              <div className="min-w-0">
                <div className="font-mono text-[10px] text-[#e87a3d]">
                  Source #{selected.source_id} · {selected.platform} / {selected.source_type}
                </div>
                <h2 className="mt-0.5 truncate text-sm font-semibold text-[#f4f1ec]">
                  {selected.title || 'No title extracted'}
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setSelected(null)}
                className="rounded p-1 text-[#847d73] hover:text-[#f4f1ec]"
                aria-label="Close metadata inspector"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {safeHttpOrMediaUrl(selected.thumbnail_url) && !brokenThumb.has(selected.thumbnail_url!) && (
              <div className="mt-3 overflow-hidden rounded-lg border border-[#332f29] bg-[#151412]">
                <img
                  src={safeHttpOrMediaUrl(selected.thumbnail_url)!}
                  alt=""
                  loading="lazy"
                  referrerPolicy="no-referrer"
                  onError={() =>
                    setBrokenThumb((prev) => new Set(prev).add(selected.thumbnail_url!))
                  }
                  className="max-h-40 w-full object-cover"
                />
              </div>
            )}

            <dl className="mt-3 space-y-2.5">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className={`rounded border px-2 py-0.5 text-[10px] ${STATUS_BADGE[selected.status]}`}>
                  {selected.status}
                </span>
                <span className="rounded bg-[#26231f] px-2 py-0.5 font-mono text-[10px] text-[#b9b2a7]">
                  {selected.provider || 'none'}
                </span>
                <span className="font-mono text-[10px] text-[#847d73]">
                  attempts: {selected.attempt_count}
                </span>
              </div>

              {selected.last_error && (
                <div className="rounded-lg border border-[#d45a4f]/40 bg-[#d45a4f]/10 px-2.5 py-2 text-[11px] text-[#d45a4f]">
                  {selected.last_error}
                  {selected.preserved_previous && (
                    <div className="mt-1 text-[#d9a043]">Previous valid metadata was preserved.</div>
                  )}
                </div>
              )}

              {selected.description && (
                <div>
                  <dt className="text-[10px] uppercase tracking-wider text-[#847d73]">Description</dt>
                  <dd className="mt-0.5 text-[#b9b2a7]">{selected.description}</dd>
                </div>
              )}

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <dt className="text-[10px] uppercase tracking-wider text-[#847d73]">Author</dt>
                  <dd className="mt-0.5 break-all text-[#f4f1ec]">{selected.author || '—'}</dd>
                </div>
                <div>
                  <dt className="text-[10px] uppercase tracking-wider text-[#847d73]">Site / Container</dt>
                  <dd className="mt-0.5 break-all text-[#f4f1ec]">{selected.site_name || '—'}</dd>
                </div>
                <div>
                  <dt className="text-[10px] uppercase tracking-wider text-[#847d73]">Published</dt>
                  <dd className="mt-0.5 break-all font-mono text-[10px] text-[#b9b2a7]">{selected.published_at || '—'}</dd>
                </div>
                <div>
                  <dt className="text-[10px] uppercase tracking-wider text-[#847d73]">Language</dt>
                  <dd className="mt-0.5 font-mono text-[#f4f1ec]">{selected.language || '—'}</dd>
                </div>
                <div>
                  <dt className="text-[10px] uppercase tracking-wider text-[#847d73]">Size / MIME</dt>
                  <dd className="mt-0.5 break-all font-mono text-[10px] text-[#b9b2a7]">
                    {selected.file_size_bytes != null ? formatBytes(selected.file_size_bytes) : '—'}
                    {selected.mime_type ? ` · ${selected.mime_type}` : ''}
                  </dd>
                </div>
                <div>
                  <dt className="text-[10px] uppercase tracking-wider text-[#847d73]">Dimensions / Duration</dt>
                  <dd className="mt-0.5 font-mono text-[10px] text-[#b9b2a7]">
                    {selected.width && selected.height ? `${selected.width}×${selected.height}` : '—'}
                    {selected.duration_seconds != null ? ` · ${selected.duration_seconds}s` : ''}
                  </dd>
                </div>
              </div>

              {selected.canonical_url && (
                <div>
                  <dt className="text-[10px] uppercase tracking-wider text-[#847d73]">Canonical URL</dt>
                  <dd className="mt-0.5 break-all font-mono text-[10px] text-[#e87a3d]">
                    {safeHttpOrMediaUrl(selected.canonical_url)?.startsWith('http') ? (
                      <a
                        href={safeHttpOrMediaUrl(selected.canonical_url)!}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-start gap-1 hover:underline"
                      >
                        <span>{selected.canonical_url}</span>
                        <ExternalLink className="mt-0.5 h-3 w-3 shrink-0" />
                      </a>
                    ) : (
                      selected.canonical_url
                    )}
                  </dd>
                </div>
              )}

              <div>
                <dt className="text-[10px] uppercase tracking-wider text-[#847d73]">Cache &amp; Timestamps</dt>
                <dd className="mt-0.5 space-y-0.5 font-mono text-[10px] text-[#b9b2a7]">
                  <div>Last checked: {formatTs(selected.last_checked_at)}</div>
                  <div>Last success: {formatTs(selected.last_success_at)}</div>
                  <div>Cache until: {formatTs(selected.cached_until)}</div>
                </dd>
              </div>

              {Object.keys(selected.provenance || {}).length > 0 && (
                <div>
                  <dt className="text-[10px] uppercase tracking-wider text-[#847d73]">Field Provenance</dt>
                  <dd className="mt-1 space-y-1 rounded-lg border border-[#332f29] bg-[#151412] p-2 font-mono text-[10px]">
                    {Object.entries(selected.provenance).map(([field, origin]) => (
                      <div key={field} className="flex flex-wrap justify-between gap-1">
                        <span className="text-[#f4f1ec]">{field}</span>
                        <span className="text-[#4ea876]">{origin}</span>
                      </div>
                    ))}
                  </dd>
                </div>
              )}

              {Object.keys(selected.extra || {}).length > 0 && (
                <div>
                  <dt className="text-[10px] uppercase tracking-wider text-[#847d73]">Type-Specific Metadata</dt>
                  <dd className="mt-1 rounded-lg border border-[#332f29] bg-[#151412] p-2 font-mono text-[10px] text-[#b9b2a7]">
                    <pre className="whitespace-pre-wrap break-all">
                      {JSON.stringify(selected.extra, null, 2)}
                    </pre>
                  </dd>
                </div>
              )}

              {selected.linked_shortcode && (
                <button
                  type="button"
                  onClick={() => onOpenReel(selected.linked_shortcode!)}
                  className="inline-flex items-center gap-1 font-mono text-xs text-[#4ea876] hover:underline"
                >
                  Open {selected.linked_shortcode} in Library
                  <ExternalLink className="h-3 w-3" />
                </button>
              )}

              <div className="flex gap-2 border-t border-[#332f29] pt-3">
                <button
                  type="button"
                  disabled={runningOneId === selected.source_id}
                  onClick={() => void handleExtractOne(selected.source_id, false)}
                  className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg border border-[#332f29] bg-[#151412] px-2.5 py-2 text-[11px] font-medium text-[#f4f1ec] hover:border-[#e87a3d] disabled:opacity-60"
                >
                  <Clock className="h-3 w-3" />
                  Refresh (cached)
                </button>
                <button
                  type="button"
                  disabled={runningOneId === selected.source_id}
                  onClick={() => void handleExtractOne(selected.source_id, true)}
                  className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg border border-[#e87a3d]/50 bg-[#e87a3d]/10 px-2.5 py-2 text-[11px] font-medium text-[#e87a3d] hover:bg-[#e87a3d]/20 disabled:opacity-60"
                >
                  {runningOneId === selected.source_id ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <RotateCcw className="h-3 w-3" />
                  )}
                  Force refresh
                </button>
              </div>
            </dl>
          </aside>
        )}
      </div>
    </div>
  );
};
