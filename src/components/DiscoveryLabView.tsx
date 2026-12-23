import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ExternalLink,
  Layers,
  Loader2,
  Play,
  Radar,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import type {
  ExplicitDiscoveryDiagnostics,
  ExplicitDiscoveryEligibleItem,
  ExplicitDiscoveryListResponse,
  ExplicitDiscoveryRunRecord,
  ExplicitDiscoverySummary,
  ExplicitResourceItem,
  ExplicitResourcesFlatResponse,
} from '../types';

interface Props {
  onOpenReel: (shortcode: string) => void;
  onOpenCapture: () => void;
}

type LabViewMode = 'sources' | 'resources' | 'queue';
type InspectorTab = 'resources' | 'provenance' | 'signals';

const STATUS_TEXT_CLASS: Record<string, string> = {
  completed: 'text-[#4ea876]',
  discovered: 'text-[#4ea876]',
  partial: 'text-[#d9a043]',
  needs_review: 'text-[#d9a043]',
  no_resources: 'text-[#b9b2a7]',
  pending: 'text-[#847d73]',
  failed: 'text-[#d45a4f]',
};

const TYPE_LABELS: Record<string, string> = {
  repository: 'Repository',
  website: 'Website',
  documentation: 'Documentation',
  article: 'Article',
  research: 'Research',
  package: 'Package',
  tool: 'Tool',
  software: 'Software',
  ai_tool: 'AI Tool',
  framework: 'Framework',
  api: 'API / Protocol',
  company: 'Company',
  person: 'Person / Handle',
  community: 'Community',
  standard: 'Standard',
  media: 'Media',
};

const SIGNAL_LABELS: Record<string, string> = {
  capture: 'Capture',
  metadata: 'Metadata',
  transcript: 'Transcript',
  ocr: 'Visual OCR',
  web_content: 'Web & Social',
  repository: 'Repository',
  document: 'Document',
  instagram_item: 'Instagram',
  understanding: 'Understanding',
};

const METHOD_LABELS: Record<string, string> = {
  repo_self_identity: 'Repo identity',
  structured_url: 'Structured URL',
  explicit_url_regex: 'URL mention',
  structured_link_href: 'Extracted link',
  repo_homepage: 'Repo homepage',
  social_external_link: 'Social link',
  arxiv_identifier: 'arXiv ID',
  doi_identifier: 'DOI ID',
  rfc_identifier: 'RFC ref',
  ocr_url_regex: 'OCR URL',
  manifest_dependency: 'Manifest dep',
  package_install_command: 'Install cmd',
  metadata_author: 'Author meta',
  social_handle_meta: 'Social handle',
  subreddit_mention: 'Subreddit',
  catalog_exact_match: 'Dictionary',
  handle_mention: '@Handle',
  local_ner_bert: 'Local NER',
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

function formatMs(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return '—';
  if (ms < 1000) return `${ms} ms`;
  return `${(ms / 1000).toFixed(2)} s`;
}

function formatConf(val: number): string {
  return `${Math.round(val * 100)}%`;
}

function formatTimeMs(atMs: number | null): string | null {
  if (atMs === null || atMs === undefined || atMs < 0) return null;
  const totalSec = Math.floor(atMs / 1000);
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

const EMPTY_SUMMARY: ExplicitDiscoverySummary = {
  sources_total: 0,
  sources_discovered: 0,
  sources_pending: 0,
  completed_count: 0,
  partial_count: 0,
  no_resources_count: 0,
  failed_count: 0,
  total_resources: 0,
  unique_canonical: 0,
  shared_across_sources: 0,
  total_occurrences: 0,
  total_tracking_stripped: 0,
  by_type: [],
  by_signal: [],
  top_shared: [],
};

export const DiscoveryLabView: React.FC<Props> = ({ onOpenReel, onOpenCapture }) => {
  const [viewMode, setViewMode] = useState<LabViewMode>('sources');
  const [runs, setRuns] = useState<ExplicitDiscoveryRunRecord[]>([]);
  const [eligible, setEligible] = useState<ExplicitDiscoveryEligibleItem[]>([]);
  const [flatResources, setFlatResources] = useState<ExplicitResourceItem[]>([]);
  const [summary, setSummary] = useState<ExplicitDiscoverySummary>(EMPTY_SUMMARY);
  const [diagnostics, setDiagnostics] = useState<ExplicitDiscoveryDiagnostics | null>(null);

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [busyBatch, setBusyBatch] = useState(false);
  const [busySourceId, setBusySourceId] = useState<number | null>(null);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'warn' | 'error'; text: string } | null>(null);

  const [q, setQ] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [typeFilter, setTypeFilter] = useState('');
  const [signalFilter, setSignalFilter] = useState('');
  const [sharedOnly, setSharedOnly] = useState(false);

  const [selectedSourceId, setSelectedSourceId] = useState<number | null>(null);
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>('resources');
  const [expandedResourceKey, setExpandedResourceKey] = useState<string | null>(null);

  const hasLoadedRef = useRef(false);

  const loadAll = useCallback(async (silent = false) => {
    if (!silent && !hasLoadedRef.current) setLoading(true);
    setLoadError('');
    try {
      const pRuns = new URLSearchParams();
      if (q.trim()) pRuns.set('q', q.trim());
      if (statusFilter) pRuns.set('status', statusFilter);
      if (typeFilter) pRuns.set('resource_type', typeFilter);
      if (signalFilter) pRuns.set('signal', signalFilter);

      const pFlat = new URLSearchParams();
      if (q.trim()) pFlat.set('q', q.trim());
      if (typeFilter) pFlat.set('resource_type', typeFilter);
      if (signalFilter) pFlat.set('signal', signalFilter);
      if (sharedOnly) pFlat.set('shared_only', 'true');

      const [rRuns, rElig, rFlat] = await Promise.all([
        fetch(`/api/discovery-lab?${pRuns.toString()}`),
        fetch('/api/discovery-lab/eligible'),
        fetch(`/api/discovery-lab/resources?${pFlat.toString()}`),
      ]);

      if (!rRuns.ok) {
        const d = await rRuns.json().catch(() => ({}));
        setLoadError(d.error || `Failed to load Resource Discovery Lab (HTTP ${rRuns.status}).`);
        return;
      }

      const dRuns = (await rRuns.json()) as ExplicitDiscoveryListResponse;
      setRuns(dRuns.items || []);
      setSummary(dRuns.summary || EMPTY_SUMMARY);
      setDiagnostics(dRuns.diagnostics || null);

      if (rElig.ok) {
        const dElig = await rElig.json();
        setEligible(dElig.items || []);
      }
      if (rFlat.ok) {
        const dFlat = (await rFlat.json()) as ExplicitResourcesFlatResponse;
        setFlatResources(dFlat.resources || []);
      }
    } catch (err) {
      setLoadError(`Could not reach Discovery API: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      hasLoadedRef.current = true;
      if (!silent) setLoading(false);
    }
  }, [q, statusFilter, typeFilter, signalFilter, sharedOnly]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const selectedRun = useMemo(() => {
    if (selectedSourceId !== null) {
      const found = runs.find((r) => r.source_id === selectedSourceId);
      if (found) return found;
    }
    return runs[0] || null;
  }, [runs, selectedSourceId]);

  const handleBatchDiscover = async (force: boolean) => {
    if (busyBatch) return;
    setBusyBatch(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/discovery-lab/discover-pending', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: force ? 'all' : 'pending', force }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setFeedback({ kind: 'error', text: data.error || `Batch discovery failed (HTTP ${res.status}).` });
        return;
      }
      setFeedback({
        kind: data.failed > 0 ? 'warn' : 'ok',
        text: `Scanned ${data.scanned} source(s): ${data.completed} completed, ${data.partial} partial, ${data.no_resources} empty, ${data.cached} cached, ${data.failed} failed.`,
      });
      await loadAll(true);
    } catch (err) {
      setFeedback({ kind: 'error', text: `Batch discovery error: ${err instanceof Error ? err.message : String(err)}` });
    } finally {
      setBusyBatch(false);
    }
  };

  const handleDiscoverSource = async (sourceId: number, force = false) => {
    if (busySourceId !== null) return;
    setBusySourceId(sourceId);
    setFeedback(null);
    try {
      const res = await fetch(`/api/discovery-lab/${sourceId}/discover`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ force }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setFeedback({ kind: 'error', text: data.error || `Discovery failed for source #${sourceId} (HTTP ${res.status}).` });
        return;
      }
      const item = data.item as ExplicitDiscoveryRunRecord | undefined;
      setFeedback({
        kind: item?.status === 'failed' ? 'error' : item?.status === 'partial' ? 'warn' : 'ok',
        text: data.cached
          ? `Source #${sourceId} unchanged — served cached result (${item?.resource_count ?? 0} resources).`
          : `Source #${sourceId} discovery ${item?.status || 'done'}: ${item?.resource_count ?? 0} explicit resource(s), ${item?.occurrence_count ?? 0} occurrence(s).`,
      });
      setSelectedSourceId(sourceId);
      setViewMode('sources');
      await loadAll(true);
    } catch (err) {
      setFeedback({ kind: 'error', text: `Discovery error: ${err instanceof Error ? err.message : String(err)}` });
    } finally {
      setBusySourceId(null);
    }
  };

  const hasFilters = Boolean(q.trim() || statusFilter || typeFilter || signalFilter || sharedOnly);
  const clearFilters = () => {
    setQ('');
    setStatusFilter('');
    setTypeFilter('');
    setSignalFilter('');
    setSharedOnly(false);
  };

  const flattenedProvenance = useMemo(() => {
    if (!selectedRun) return [];
    const rows: { resource: ExplicitResourceItem; occ: ExplicitResourceItem['occurrences'][number] }[] = [];
    for (const r of selectedRun.resources) {
      for (const occ of r.occurrences) {
        rows.push({ resource: r, occ });
      }
    }
    return rows;
  }, [selectedRun]);

  return (
    <div className="mx-auto max-w-6xl px-4 py-6">
      {/* Header */}
      <div className="mb-5 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          <div className="flex items-center gap-2 text-xs text-[#847d73]">
            <span>Stage 2A</span>
            <span aria-hidden="true">·</span>
            <span>Deterministic local extraction</span>
            {diagnostics && (
              <>
                <span aria-hidden="true">·</span>
                <span>{diagnostics.ner_cached ? 'Local BERT NER cached' : 'Rules engine only'}</span>
              </>
            )}
          </div>
          <h1 className="mt-1 flex items-center gap-2 text-xl font-semibold tracking-tight text-[#f4f1ec]">
            <Radar className="h-5 w-5 shrink-0 text-[#e87a3d]" />
            Resource Discovery Lab
          </h1>
          <p className="mt-1 max-w-2xl text-xs leading-relaxed text-[#b9b2a7]">
            Discovers explicitly mentioned URLs, repositories, packages, documentation, research IDs, tools, handles, and communities across all Stage 1 signals with full source provenance.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={busyBatch || loading}
            onClick={() => void handleBatchDiscover(false)}
            className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg bg-[#e87a3d] px-3.5 py-2 text-xs font-semibold text-[#151412] transition hover:bg-[#f08b53] disabled:opacity-50"
          >
            {busyBatch ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
            Run Pending ({summary.sources_pending})
          </button>
          <button
            type="button"
            disabled={busyBatch || loading}
            onClick={() => void handleBatchDiscover(true)}
            className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#332f29] bg-[#1d1b18] px-3 py-2 text-xs font-medium text-[#f4f1ec] transition hover:border-[#e87a3d]/70 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${busyBatch ? 'animate-spin' : ''}`} />
            Re-run All
          </button>
        </div>
      </div>

      {/* KPI Strip */}
      <div className="mb-5 grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-[#332f29] bg-[#332f29] sm:grid-cols-3 lg:grid-cols-6">
        <div className="bg-[#1d1b18] px-3.5 py-3">
          <div className="text-[11px] text-[#847d73]">Sources Scanned</div>
          <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-[#f4f1ec]">
            {summary.sources_discovered}
            <span className="ml-1 text-xs font-normal text-[#847d73]">/ {summary.sources_total}</span>
          </div>
        </div>
        <div className="bg-[#1d1b18] px-3.5 py-3">
          <div className="text-[11px] text-[#847d73]">Explicit Resources</div>
          <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-[#f4f1ec]">
            {summary.total_resources}
          </div>
        </div>
        <div className="bg-[#1d1b18] px-3.5 py-3">
          <div className="text-[11px] text-[#847d73]">Unique Canonical</div>
          <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-[#4ea876]">
            {summary.unique_canonical}
          </div>
        </div>
        <div className="bg-[#1d1b18] px-3.5 py-3">
          <div className="text-[11px] text-[#847d73]">Cross-Source Shared</div>
          <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-[#e87a3d]">
            {summary.shared_across_sources}
          </div>
        </div>
        <div className="bg-[#1d1b18] px-3.5 py-3">
          <div className="text-[11px] text-[#847d73]">Occurrences</div>
          <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-[#f4f1ec]">
            {summary.total_occurrences}
          </div>
        </div>
        <div className="bg-[#1d1b18] px-3.5 py-3">
          <div className="text-[11px] text-[#847d73]">Tracking Params Cut</div>
          <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-[#f4f1ec]">
            {summary.total_tracking_stripped}
          </div>
        </div>
      </div>

      {/* Feedback & Errors */}
      {feedback && (
        <div
          role="status"
          className={`mb-4 flex items-center justify-between gap-3 rounded-lg border px-3.5 py-2.5 text-xs ${
            feedback.kind === 'ok'
              ? 'border-[#4ea876]/40 bg-[#4ea876]/10 text-[#4ea876]'
              : feedback.kind === 'warn'
                ? 'border-[#d9a043]/40 bg-[#d9a043]/10 text-[#d9a043]'
                : 'border-[#d45a4f]/40 bg-[#d45a4f]/10 text-[#d45a4f]'
          }`}
        >
          <span>{feedback.text}</span>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="shrink-0 opacity-75 hover:opacity-100"
            aria-label="Dismiss message"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {loadError && (
        <div className="mb-4 flex items-center gap-2 rounded-lg border border-[#d45a4f]/40 bg-[#d45a4f]/10 px-3.5 py-2.5 text-xs text-[#d45a4f]">
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>{loadError}</span>
        </div>
      )}

      {/* Mode Switcher + Filter Toolbar */}
      <div className="mb-4 flex flex-col gap-3 border-b border-[#332f29] pb-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex w-full flex-wrap items-center gap-1 rounded-lg border border-[#332f29] bg-[#1d1b18] p-1 sm:w-fit sm:flex-nowrap">
          <button
            type="button"
            onClick={() => setViewMode('sources')}
            className={`whitespace-nowrap rounded-md px-2.5 py-1.5 text-xs font-medium transition sm:px-3 ${
              viewMode === 'sources'
                ? 'bg-[#e87a3d] text-[#151412]'
                : 'text-[#b9b2a7] hover:text-[#f4f1ec]'
            }`}
          >
            By Source ({runs.length})
          </button>
          <button
            type="button"
            onClick={() => setViewMode('resources')}
            className={`whitespace-nowrap rounded-md px-2.5 py-1.5 text-xs font-medium transition sm:px-3 ${
              viewMode === 'resources'
                ? 'bg-[#e87a3d] text-[#151412]'
                : 'text-[#b9b2a7] hover:text-[#f4f1ec]'
            }`}
          >
            Resource Index ({flatResources.length})
          </button>
          <button
            type="button"
            onClick={() => setViewMode('queue')}
            className={`whitespace-nowrap rounded-md px-2.5 py-1.5 text-xs font-medium transition sm:px-3 ${
              viewMode === 'queue'
                ? 'bg-[#e87a3d] text-[#151412]'
                : 'text-[#b9b2a7] hover:text-[#f4f1ec]'
            }`}
          >
            Sources Queue ({eligible.length})
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-[180px] flex-1 sm:w-56 sm:flex-none">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#847d73]" />
            <input
              type="text"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Search resource, domain, source..."
              className="w-full rounded-lg border border-[#332f29] bg-[#1d1b18] py-1.5 pl-8 pr-3 text-xs text-[#f4f1ec] placeholder:text-[#847d73] outline-none focus:border-[#e87a3d]"
            />
          </div>

          {viewMode === 'sources' && (
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="rounded-lg border border-[#332f29] bg-[#1d1b18] px-2.5 py-1.5 text-xs text-[#f4f1ec] outline-none focus:border-[#e87a3d]"
              aria-label="Filter by status"
            >
              <option value="">All statuses</option>
              <option value="completed">Completed</option>
              <option value="partial">Partial</option>
              <option value="no_resources">No resources</option>
              <option value="failed">Failed</option>
            </select>
          )}

          <select
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value)}
            className="rounded-lg border border-[#332f29] bg-[#1d1b18] px-2.5 py-1.5 text-xs text-[#f4f1ec] outline-none focus:border-[#e87a3d]"
            aria-label="Filter by resource type"
          >
            <option value="">All types</option>
            {(summary.by_type.length > 0
              ? summary.by_type
              : Object.keys(TYPE_LABELS).map((name) => ({ name, count: 0 }))
            ).map((t) => (
              <option key={t.name} value={t.name}>
                {TYPE_LABELS[t.name] || t.name} {t.count > 0 ? `(${t.count})` : ''}
              </option>
            ))}
          </select>

          <select
            value={signalFilter}
            onChange={(e) => setSignalFilter(e.target.value)}
            className="rounded-lg border border-[#332f29] bg-[#1d1b18] px-2.5 py-1.5 text-xs text-[#f4f1ec] outline-none focus:border-[#e87a3d]"
            aria-label="Filter by signal"
          >
            <option value="">All signals</option>
            {(summary.by_signal.length > 0
              ? summary.by_signal
              : Object.keys(SIGNAL_LABELS).map((name) => ({ name, count: 0 }))
            ).map((s) => (
              <option key={s.name} value={s.name}>
                {SIGNAL_LABELS[s.name] || s.name} {s.count > 0 ? `(${s.count})` : ''}
              </option>
            ))}
          </select>

          {viewMode === 'resources' && (
            <button
              type="button"
              onClick={() => setSharedOnly((v) => !v)}
              className={`whitespace-nowrap rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
                sharedOnly
                  ? 'border-[#e87a3d] bg-[#e87a3d]/15 text-[#e87a3d]'
                  : 'border-[#332f29] bg-[#1d1b18] text-[#b9b2a7] hover:text-[#f4f1ec]'
              }`}
            >
              Shared only
            </button>
          )}

          {hasFilters && (
            <button
              type="button"
              onClick={clearFilters}
              className="inline-flex items-center gap-1 whitespace-nowrap rounded-lg border border-[#332f29] px-2.5 py-1.5 text-xs text-[#b9b2a7] hover:text-[#f4f1ec]"
            >
              <X className="h-3 w-3" />
              Clear
            </button>
          )}
        </div>
      </div>

      {/* Top Cross-Source Shared Strip */}
      {summary.top_shared.length > 0 && viewMode !== 'queue' && (
        <div className="mb-5 flex flex-wrap items-center gap-x-4 gap-y-1.5 border-b border-[#332f29]/70 pb-3 text-xs">
          <span className="shrink-0 font-medium text-[#847d73]">Shared across sources:</span>
          {summary.top_shared.slice(0, 8).map((sh) => (
            <button
              key={sh.canonical_key}
              type="button"
              onClick={() => {
                setQ(sh.display_name);
                setViewMode('resources');
              }}
              className="inline-flex items-center gap-1 text-[#f4f1ec] underline-offset-2 hover:text-[#e87a3d] hover:underline"
            >
              <span>{sh.display_name}</span>
              <span className="font-mono text-[11px] tabular-nums text-[#847d73]">({sh.source_count})</span>
            </button>
          ))}
        </div>
      )}

      {/* Loading */}
      {loading ? (
        <div className="flex items-center justify-center py-20 text-xs text-[#847d73]">
          <Loader2 className="mr-2 h-4 w-4 animate-spin text-[#e87a3d]" />
          Loading explicit resource discoveries...
        </div>
      ) : viewMode === 'queue' ? (
        /* Eligible Sources Queue */
        eligible.length === 0 ? (
          <div className="rounded-xl border border-dashed border-[#332f29] bg-[#1d1b18]/60 px-6 py-14 text-center">
            <p className="text-sm font-medium text-[#f4f1ec]">No classified sources found yet.</p>
            <p className="mt-1 text-xs text-[#847d73]">Capture and classify sources in Stage 1 first.</p>
            <button
              type="button"
              onClick={onOpenCapture}
              className="mt-4 rounded-lg bg-[#e87a3d] px-4 py-2 text-xs font-semibold text-[#151412] hover:bg-[#f08b53]"
            >
              Open Capture
            </button>
          </div>
        ) : (
          <div className="overflow-x-auto rounded-xl border border-[#332f29] bg-[#1d1b18]">
            <table className="w-full min-w-[680px] text-left text-xs">
              <thead className="border-b border-[#332f29] text-[11px] text-[#847d73]">
                <tr>
                  <th className="px-3.5 py-2.5 font-medium">Source</th>
                  <th className="px-3 py-2.5 font-medium">Platform · Type</th>
                  <th className="px-3 py-2.5 font-medium">Available Signals</th>
                  <th className="px-3 py-2.5 font-medium">Status</th>
                  <th className="px-3 py-2.5 text-right font-medium">Resources</th>
                  <th className="px-3.5 py-2.5 text-right font-medium">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#332f29]/70">
                {eligible.map((item) => {
                  const busy = busySourceId === item.source.id;
                  return (
                    <tr key={item.source.id} className="hover:bg-[#24211d]/70">
                      <td className="max-w-[260px] px-3.5 py-2.5">
                        <div className="truncate font-medium text-[#f4f1ec]">
                          {item.source.capture_title || item.source.capture_original_filename || item.source.original_input}
                        </div>
                        <div className="mt-0.5 font-mono text-[11px] text-[#847d73]">
                          #{item.source.id} · capture #{item.source.capture_id}
                        </div>
                      </td>
                      <td className="whitespace-nowrap px-3 py-2.5 text-[#b9b2a7]">
                        {item.source.platform} · {item.source.source_type}
                      </td>
                      <td className="px-3 py-2.5 text-[#b9b2a7]">
                        {item.available_signals.length > 0
                          ? item.available_signals.map((s) => SIGNAL_LABELS[s] || s).join(' · ')
                          : 'None yet'}
                      </td>
                      <td className={`whitespace-nowrap px-3 py-2.5 font-medium ${STATUS_TEXT_CLASS[item.status] || 'text-[#b9b2a7]'}`}>
                        {item.status.replace('_', ' ')}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums text-[#f4f1ec]">
                        {item.resource_count}
                      </td>
                      <td className="whitespace-nowrap px-3.5 py-2.5 text-right">
                        <button
                          type="button"
                          disabled={busy || busyBatch}
                          onClick={() => void handleDiscoverSource(item.source.id, item.status !== 'pending')}
                          className="inline-flex items-center gap-1 rounded-md border border-[#332f29] bg-[#151412] px-2.5 py-1 text-[11px] font-medium text-[#f4f1ec] transition hover:border-[#e87a3d] disabled:opacity-50"
                        >
                          {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : <Play className="h-3 w-3" />}
                          {item.status === 'pending' ? 'Discover' : 'Re-run'}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )
      ) : viewMode === 'resources' ? (
        /* Flat Cross-Source Resource Index */
        flatResources.length === 0 ? (
          <div className="rounded-xl border border-dashed border-[#332f29] bg-[#1d1b18]/60 px-6 py-14 text-center">
            <p className="text-sm font-medium text-[#f4f1ec]">
              {hasFilters ? 'No explicit resources match the active filters.' : 'No explicit resources discovered yet.'}
            </p>
            <p className="mt-1 text-xs text-[#847d73]">
              {hasFilters ? 'Clear filters to view all discovered records.' : 'Run discovery on pending sources to populate the index.'}
            </p>
            {hasFilters ? (
              <button
                type="button"
                onClick={clearFilters}
                className="mt-4 rounded-lg border border-[#332f29] bg-[#151412] px-4 py-2 text-xs font-medium text-[#f4f1ec] hover:border-[#e87a3d]"
              >
                Clear Filters
              </button>
            ) : (
              <button
                type="button"
                disabled={busyBatch}
                onClick={() => void handleBatchDiscover(false)}
                className="mt-4 rounded-lg bg-[#e87a3d] px-4 py-2 text-xs font-semibold text-[#151412] hover:bg-[#f08b53]"
              >
                Run Pending ({summary.sources_pending})
              </button>
            )}
          </div>
        ) : (
          <div className="overflow-x-auto rounded-xl border border-[#332f29] bg-[#1d1b18]">
            <table className="w-full min-w-[760px] text-left text-xs">
              <thead className="border-b border-[#332f29] text-[11px] text-[#847d73]">
                <tr>
                  <th className="px-3.5 py-2.5 font-medium">Resource</th>
                  <th className="px-3 py-2.5 font-medium">Type</th>
                  <th className="px-3 py-2.5 font-medium">Source</th>
                  <th className="px-3 py-2.5 font-medium">Method · Signals</th>
                  <th className="px-3 py-2.5 text-right font-medium">Shared</th>
                  <th className="px-3 py-2.5 text-right font-medium">Occs</th>
                  <th className="px-3.5 py-2.5 text-right font-medium">Conf.</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#332f29]/70">
                {flatResources.map((res) => {
                  const href = safeHttpUrl(res.canonical_url);
                  return (
                    <tr key={`${res.source_id}-${res.id}`} className="hover:bg-[#24211d]/70">
                      <td className="max-w-[260px] px-3.5 py-2.5">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate font-medium text-[#f4f1ec]">{res.display_name}</span>
                          {href && (
                            <a
                              href={href}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="shrink-0 text-[#847d73] hover:text-[#e87a3d]"
                              aria-label={`Open ${res.display_name}`}
                            >
                              <ExternalLink className="h-3 w-3" />
                            </a>
                          )}
                        </div>
                        <div className="mt-0.5 truncate font-mono text-[11px] text-[#847d73]">
                          {res.canonical_key}
                        </div>
                      </td>
                      <td className="whitespace-nowrap px-3 py-2.5 text-[#b9b2a7]">
                        {TYPE_LABELS[res.resource_type] || res.resource_type}
                      </td>
                      <td className="max-w-[180px] px-3 py-2.5">
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedSourceId(res.source_id);
                            setViewMode('sources');
                          }}
                          className="truncate text-left text-[#f4f1ec] hover:text-[#e87a3d] hover:underline"
                        >
                          #{res.source_id} · {res.platform || 'source'}
                        </button>
                      </td>
                      <td className="max-w-[210px] px-3 py-2.5 text-[#b9b2a7]">
                        <span className={res.status === 'needs_review' ? 'text-[#d9a043]' : ''}>
                          {METHOD_LABELS[res.extraction_method] || res.extraction_method}
                        </span>
                        <span className="mx-1 text-[#6c655c]">·</span>
                        <span>{res.signals.map((s) => SIGNAL_LABELS[s] || s).join(', ')}</span>
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums text-[#e87a3d]">
                        {(res.cross_source_count || 1) > 1 ? res.cross_source_count : '—'}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums text-[#f4f1ec]">
                        {res.occurrence_count}
                      </td>
                      <td className="px-3.5 py-2.5 text-right font-mono tabular-nums text-[#b9b2a7]">
                        {formatConf(res.confidence)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )
      ) : runs.length === 0 ? (
        /* Empty By-Source State */
        <div className="rounded-xl border border-dashed border-[#332f29] bg-[#1d1b18]/60 px-6 py-16 text-center">
          <p className="text-sm font-medium text-[#f4f1ec]">
            {hasFilters ? 'No discovery runs match your filters.' : 'No explicit discovery runs yet.'}
          </p>
          <p className="mx-auto mt-1 max-w-md text-xs text-[#847d73]">
            {hasFilters
              ? 'Try clearing search or filter criteria.'
              : 'Run discovery across your classified Stage 1 sources to extract explicit links, repositories, packages, research IDs, tools, and handles.'}
          </p>
          {!hasFilters && (
            <button
              type="button"
              disabled={busyBatch}
              onClick={() => void handleBatchDiscover(false)}
              className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-[#e87a3d] px-4 py-2 text-xs font-semibold text-[#151412] hover:bg-[#f08b53]"
            >
              <Play className="h-3.5 w-3.5" />
              Run Pending ({summary.sources_pending})
            </button>
          )}
        </div>
      ) : (
        /* Split Master-Detail View: Source List + Sticky Inspector */
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12 lg:items-start">
          {/* Source Cards */}
          <div className="space-y-2.5 lg:col-span-5">
            {runs.map((run) => {
              const active = selectedRun?.source_id === run.source_id;
              return (
                <button
                  key={run.source_id}
                  type="button"
                  onClick={() => {
                    setSelectedSourceId(run.source_id);
                    setExpandedResourceKey(null);
                  }}
                  className={`w-full rounded-xl border p-3.5 text-left transition ${
                    active
                      ? 'border-[#e87a3d] bg-[#24211d]'
                      : 'border-[#332f29] bg-[#1d1b18] hover:border-[#5a534a]'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="truncate text-sm font-medium text-[#f4f1ec]">
                        {run.capture_title || run.capture_original_filename || run.original_input || `Source #${run.source_id}`}
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-x-1.5 text-[11px] text-[#847d73]">
                        <span className="font-mono">#{run.source_id}</span>
                        <span aria-hidden="true">·</span>
                        <span>{run.platform || 'unknown'}</span>
                        <span aria-hidden="true">·</span>
                        <span>{run.source_type || 'source'}</span>
                      </div>
                    </div>
                    <span className={`shrink-0 text-[11px] font-medium ${STATUS_TEXT_CLASS[run.status] || 'text-[#b9b2a7]'}`}>
                      {run.status.replace('_', ' ')}
                    </span>
                  </div>

                  <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-[#332f29]/70 pt-2 text-[11px] tabular-nums text-[#b9b2a7]">
                    <span>
                      <strong className="font-mono text-[#f4f1ec]">{run.resource_count}</strong> resources
                    </span>
                    <span>
                      <strong className="font-mono text-[#f4f1ec]">{run.occurrence_count}</strong> occs
                    </span>
                    {run.tracking_stripped_count > 0 && (
                      <span>{run.tracking_stripped_count} tracking cut</span>
                    )}
                    <span className="ml-auto font-mono text-[#847d73]">{formatMs(run.processing_ms)}</span>
                  </div>
                </button>
              );
            })}
          </div>

          {/* Sticky Inspector */}
          {selectedRun && (
            <aside className="rounded-xl border border-[#332f29] bg-[#1d1b18] lg:sticky lg:top-20 lg:col-span-7">
              <div className="border-b border-[#332f29] p-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-x-2 text-[11px] text-[#847d73]">
                      <span className="font-mono">Source #{selectedRun.source_id}</span>
                      <span aria-hidden="true">·</span>
                      <span>{selectedRun.platform}</span>
                      <span aria-hidden="true">·</span>
                      <span className={STATUS_TEXT_CLASS[selectedRun.status] || 'text-[#b9b2a7]'}>
                        {selectedRun.status.replace('_', ' ')}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>Attempt {selectedRun.attempt_count}</span>
                    </div>
                    <h2 className="mt-1 text-base font-semibold text-[#f4f1ec] break-words">
                      {selectedRun.capture_title || selectedRun.capture_original_filename || selectedRun.original_input}
                    </h2>
                    {safeHttpUrl(selectedRun.normalized_url) && (
                      <a
                        href={safeHttpUrl(selectedRun.normalized_url)!}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="mt-1 inline-flex max-w-full items-center gap-1 truncate text-xs text-[#e87a3d] hover:underline"
                      >
                        <span className="truncate">{selectedRun.normalized_url}</span>
                        <ExternalLink className="h-3 w-3 shrink-0" />
                      </a>
                    )}
                  </div>

                  <div className="flex shrink-0 items-center gap-2">
                    {selectedRun.linked_shortcode && (
                      <button
                        type="button"
                        onClick={() => onOpenReel(selectedRun.linked_shortcode!)}
                        className="inline-flex items-center gap-1 rounded-lg border border-[#332f29] bg-[#151412] px-2.5 py-1.5 text-[11px] font-medium text-[#f4f1ec] hover:border-[#e87a3d]"
                      >
                        <Layers className="h-3 w-3" />
                        Reel
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={busySourceId === selectedRun.source_id || busyBatch}
                      onClick={() => void handleDiscoverSource(selectedRun.source_id, true)}
                      className="inline-flex items-center gap-1 rounded-lg border border-[#332f29] bg-[#151412] px-2.5 py-1.5 text-[11px] font-medium text-[#f4f1ec] hover:border-[#e87a3d] disabled:opacity-50"
                    >
                      {busySourceId === selectedRun.source_id ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <RefreshCw className="h-3 w-3" />
                      )}
                      Re-run
                    </button>
                  </div>
                </div>

                {/* Inspector Tabs */}
                <div className="mt-3 flex items-center gap-4 border-t border-[#332f29]/70 pt-2.5 text-xs">
                  {([
                    ['resources', `Resources (${selectedRun.resources.length})`],
                    ['provenance', `Provenance (${flattenedProvenance.length})`],
                    ['signals', 'Signals & Run'],
                  ] as const).map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      onClick={() => setInspectorTab(key)}
                      className={`whitespace-nowrap border-b-2 pb-1 font-medium transition ${
                        inspectorTab === key
                          ? 'border-[#e87a3d] text-[#f4f1ec]'
                          : 'border-transparent text-[#847d73] hover:text-[#b9b2a7]'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="max-h-[580px] overflow-y-auto p-4">
                {inspectorTab === 'resources' ? (
                  selectedRun.resources.length === 0 ? (
                    <div className="py-10 text-center text-xs text-[#847d73]">
                      No explicit resources were found in the stored signals for this source.
                    </div>
                  ) : (
                    <div className="divide-y divide-[#332f29]/80">
                      {selectedRun.resources.map((res) => {
                        const expanded = expandedResourceKey === res.canonical_key;
                        const href = safeHttpUrl(res.canonical_url);
                        return (
                          <div key={res.canonical_key} className="py-3 first:pt-0 last:pb-0">
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0 flex-1">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setExpandedResourceKey(expanded ? null : res.canonical_key)
                                    }
                                    className="text-left text-sm font-medium text-[#f4f1ec] hover:text-[#e87a3d]"
                                  >
                                    {res.display_name}
                                  </button>
                                  {href && (
                                    <a
                                      href={href}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      className="text-[#847d73] hover:text-[#e87a3d]"
                                      aria-label={`Open ${res.display_name}`}
                                    >
                                      <ExternalLink className="h-3.5 w-3.5" />
                                    </a>
                                  )}
                                </div>
                                <div className="mt-1 flex flex-wrap items-center gap-x-1.5 text-[11px] text-[#847d73]">
                                  <span>{TYPE_LABELS[res.resource_type] || res.resource_type}</span>
                                  <span aria-hidden="true">·</span>
                                  <span className={res.status === 'needs_review' ? 'text-[#d9a043]' : ''}>
                                    {METHOD_LABELS[res.extraction_method] || res.extraction_method}
                                  </span>
                                  <span aria-hidden="true">·</span>
                                  <span>{res.signals.map((s) => SIGNAL_LABELS[s] || s).join(', ')}</span>
                                  {res.tracking_params_removed > 0 && (
                                    <>
                                      <span aria-hidden="true">·</span>
                                      <span>{res.tracking_params_removed} tracking removed</span>
                                    </>
                                  )}
                                </div>
                              </div>
                              <div className="shrink-0 text-right font-mono text-[11px] tabular-nums">
                                <div className="text-[#f4f1ec]">{formatConf(res.confidence)}</div>
                                <div className="text-[#847d73]">{res.occurrence_count}×</div>
                              </div>
                            </div>

                            {expanded && (
                              <div className="mt-2.5 space-y-2 border-t border-[#332f29]/60 pt-2.5 text-[11px]">
                                <div className="font-mono text-[#847d73] break-all">
                                  key: {res.canonical_key}
                                  {res.domain ? ` · domain: ${res.domain}` : ''}
                                  {res.identifier ? ` · id: ${res.identifier}` : ''}
                                </div>
                                {res.occurrences.map((occ, idx) => (
                                  <div key={idx} className="rounded-lg bg-[#151412] p-2.5">
                                    <div className="flex flex-wrap items-center gap-x-1.5 text-[#847d73]">
                                      <span className="font-medium text-[#b9b2a7]">
                                        {SIGNAL_LABELS[occ.signal] || occ.signal}
                                      </span>
                                      <span aria-hidden="true">·</span>
                                      <span>{METHOD_LABELS[occ.method] || occ.method}</span>
                                      {formatTimeMs(occ.at_ms) && (
                                        <>
                                          <span aria-hidden="true">·</span>
                                          <span className="font-mono">{formatTimeMs(occ.at_ms)}</span>
                                        </>
                                      )}
                                      {occ.frame_filename && (
                                        <>
                                          <span aria-hidden="true">·</span>
                                          <span className="font-mono">{occ.frame_filename}</span>
                                        </>
                                      )}
                                    </div>
                                    <p className="mt-1 break-words leading-relaxed text-[#f4f1ec]/90">
                                      {occ.excerpt}
                                    </p>
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )
                ) : inspectorTab === 'provenance' ? (
                  flattenedProvenance.length === 0 ? (
                    <div className="py-10 text-center text-xs text-[#847d73]">
                      No provenance occurrences recorded.
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {flattenedProvenance.map(({ resource, occ }, idx) => (
                        <div key={`${resource.id}-${idx}`} className="rounded-lg border border-[#332f29]/70 bg-[#151412] p-3 text-xs">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-medium text-[#f4f1ec]">{resource.display_name}</span>
                            <span className="text-[11px] text-[#847d73]">
                              {SIGNAL_LABELS[occ.signal] || occ.signal} · {METHOD_LABELS[occ.method] || occ.method}
                            </span>
                          </div>
                          <div className="mt-1 break-words text-[11px] leading-relaxed text-[#b9b2a7]">
                            {occ.excerpt}
                          </div>
                          {(occ.raw_value || formatTimeMs(occ.at_ms) || occ.frame_filename) && (
                            <div className="mt-1.5 font-mono text-[10px] text-[#847d73] break-all">
                              match: {occ.raw_value}
                              {formatTimeMs(occ.at_ms) ? ` · @${formatTimeMs(occ.at_ms)}` : ''}
                              {occ.frame_filename ? ` · ${occ.frame_filename}` : ''}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  )
                ) : (
                  <div className="space-y-4 text-xs">
                    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                      <div>
                        <div className="text-[11px] text-[#847d73]">Discovered At</div>
                        <div className="mt-0.5 font-mono tabular-nums text-[#f4f1ec]">
                          {formatTs(selectedRun.discovered_at)}
                        </div>
                      </div>
                      <div>
                        <div className="text-[11px] text-[#847d73]">Duration</div>
                        <div className="mt-0.5 font-mono tabular-nums text-[#f4f1ec]">
                          {formatMs(selectedRun.processing_ms)}
                        </div>
                      </div>
                      <div>
                        <div className="text-[11px] text-[#847d73]">Local NER</div>
                        <div className="mt-0.5 text-[#f4f1ec]">
                          {selectedRun.ner_used ? `Used (${selectedRun.ner_model || 'BERT'})` : 'Rules only'}
                        </div>
                      </div>
                    </div>

                    <div className="border-t border-[#332f29]/70 pt-3">
                      <div className="mb-2 text-[11px] font-medium text-[#847d73]">Resources by Signal</div>
                      {Object.keys(selectedRun.signal_counts).length === 0 ? (
                        <div className="text-[#847d73]">No signals contributed explicit resources.</div>
                      ) : (
                        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                          {Object.entries(selectedRun.signal_counts)
                            .sort((a, b) => b[1] - a[1])
                            .map(([sig, cnt]) => (
                              <div key={sig} className="flex items-center justify-between border-b border-[#332f29]/60 pb-1">
                                <span className="text-[#b9b2a7]">{SIGNAL_LABELS[sig] || sig}</span>
                                <span className="font-mono tabular-nums text-[#f4f1ec]">{cnt}</span>
                              </div>
                            ))}
                        </div>
                      )}
                    </div>

                    <div className="border-t border-[#332f29]/70 pt-3">
                      <div className="mb-2 text-[11px] font-medium text-[#847d73]">Resources by Type</div>
                      {Object.keys(selectedRun.type_counts).length === 0 ? (
                        <div className="text-[#847d73]">No resource types recorded.</div>
                      ) : (
                        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                          {Object.entries(selectedRun.type_counts)
                            .sort((a, b) => b[1] - a[1])
                            .map(([t, cnt]) => (
                              <div key={t} className="flex items-center justify-between border-b border-[#332f29]/60 pb-1">
                                <span className="text-[#b9b2a7]">{TYPE_LABELS[t] || t}</span>
                                <span className="font-mono tabular-nums text-[#f4f1ec]">{cnt}</span>
                              </div>
                            ))}
                        </div>
                      )}
                    </div>

                    {selectedRun.warnings.length > 0 && (
                      <div className="border-t border-[#332f29]/70 pt-3">
                        <div className="mb-1.5 text-[11px] font-medium text-[#d9a043]">Warnings</div>
                        <ul className="space-y-1 text-[11px] text-[#b9b2a7]">
                          {selectedRun.warnings.map((w, i) => (
                            <li key={i}>{w}</li>
                          ))}
                        </ul>
                      </div>
                    )}

                    <div className="border-t border-[#332f29]/70 pt-3">
                      <div className="text-[11px] text-[#847d73]">Input Hash (SHA-256)</div>
                      <div className="mt-1 break-all font-mono text-[11px] text-[#b9b2a7]">
                        {selectedRun.input_hash || '—'}
                      </div>
                    </div>

                    {diagnostics && (
                      <div className="flex items-center gap-2 border-t border-[#332f29]/70 pt-3 text-[11px] text-[#4ea876]">
                        <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                        <span>
                          Offline local engine ({diagnostics.engine}) · External paid APIs: none
                        </span>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </aside>
          )}
        </div>
      )}
    </div>
  );
};
