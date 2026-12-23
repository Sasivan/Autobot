import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  ExternalLink,
  Lightbulb,
  Loader2,
  Play,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldCheck,
  X,
  XCircle,
} from 'lucide-react';
import type {
  ImplicitCanonicalListResponse,
  ImplicitCanonicalResourceRecord,
  ImplicitCurationStatus,
  ImplicitDiscoveryDiagnostics,
  ImplicitDiscoveryRunRecord,
  ImplicitDiscoverySummary,
  ImplicitInferenceType,
  ImplicitLabEligibleItem,
  ImplicitLabListResponse,
  ImplicitResourceType,
} from '../types';

interface Props {
  onOpenReel: (shortcode: string) => void;
  onOpenCapture: () => void;
}

type LabViewMode = 'catalog' | 'sources' | 'queue';
type InspectorTab = 'inferred' | 'telemetry';

const INFERENCE_TYPE_LABELS: Record<ImplicitInferenceType, string> = {
  entity_official_companion: 'Entity Companion',
  ecosystem_cooccurrence: 'Ecosystem Co-occurrence',
  contextual_semantic_match: 'Contextual Match',
  creator_platform_profile: 'Creator Profile',
};

const INFERENCE_ACCENT: Record<ImplicitInferenceType, string> = {
  entity_official_companion: 'text-[#e87a3d]',
  ecosystem_cooccurrence: 'text-[#4ea876]',
  contextual_semantic_match: 'text-[#67b2d9]',
  creator_platform_profile: 'text-[#d9a043]',
};

const RESOURCE_TYPE_LABELS: Record<ImplicitResourceType, string> = {
  documentation: 'Documentation',
  specification: 'Specification',
  website: 'Website',
  repository: 'Repository',
  framework: 'Framework',
  tool: 'Tool',
  model_hub: 'Model Hub',
  registry: 'Registry',
  platform: 'Platform',
  community: 'Community',
  architecture_pattern: 'Architecture',
};

const CURATION_TEXT_CLASS: Record<ImplicitCurationStatus, string> = {
  accepted: 'text-[#4ea876]',
  suggested: 'text-[#d9a043]',
  dismissed: 'text-[#847d73]',
};

const STATUS_TEXT_CLASS: Record<string, string> = {
  completed: 'text-[#4ea876]',
  partial: 'text-[#d9a043]',
  no_implicit: 'text-[#b9b2a7]',
  pending: 'text-[#847d73]',
  failed: 'text-[#d45a4f]',
};

const SIGNAL_LABELS: Record<string, string> = {
  entity_graph: 'Stage 2B Entity',
  explicit_resource: 'Stage 2A Explicit',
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

const CLUE_LABELS: Record<string, string> = {
  stage2b_entity: 'Entity Match',
  cooccurrence_pair: 'Stack Co-occurrence',
  topic_context: 'Topic Context',
  repo_metadata: 'Repo Manifest',
  text_excerpt: 'Text Excerpt',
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

const EMPTY_SUMMARY: ImplicitDiscoverySummary = {
  sources_total: 0,
  sources_discovered: 0,
  sources_pending: 0,
  completed_count: 0,
  partial_count: 0,
  no_implicit_count: 0,
  failed_count: 0,
  total_source_links: 0,
  canonical_total: 0,
  multi_source_canonical: 0,
  accepted_count: 0,
  dismissed_count: 0,
  suggested_count: 0,
  by_inference_type: [],
  by_resource_type: [],
  by_signal: [],
};

export const ImplicitLabView: React.FC<Props> = ({ onOpenReel, onOpenCapture }) => {
  const [viewMode, setViewMode] = useState<LabViewMode>('catalog');
  const [runs, setRuns] = useState<ImplicitDiscoveryRunRecord[]>([]);
  const [eligible, setEligible] = useState<ImplicitLabEligibleItem[]>([]);
  const [canonicalResources, setCanonicalResources] = useState<ImplicitCanonicalResourceRecord[]>([]);
  const [summary, setSummary] = useState<ImplicitDiscoverySummary>(EMPTY_SUMMARY);
  const [diagnostics, setDiagnostics] = useState<ImplicitDiscoveryDiagnostics | null>(null);

  const [loading, setLoading] = useState(true);
  const [busyBatch, setBusyBatch] = useState(false);
  const [busySourceIds, setBusySourceIds] = useState<Set<number>>(() => new Set());
  const [updatingId, setUpdatingId] = useState<number | null>(null);
  const [expandedIds, setExpandedIds] = useState<Set<number>>(() => new Set());

  const [errorMsg, setErrorMsg] = useState('');
  const [noticeMsg, setNoticeMsg] = useState('');

  // Filters
  const [q, setQ] = useState('');
  const [inferenceFilter, setInferenceFilter] = useState('');
  const [resourceTypeFilter, setResourceTypeFilter] = useState('');
  const [curationFilter, setCurationFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [multiSourceOnly, setMultiSourceOnly] = useState(false);

  // Selected source run (By Source mode)
  const [selectedSourceId, setSelectedSourceId] = useState<number | null>(null);
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>('inferred');

  const loadData = useCallback(async () => {
    try {
      const runParams = new URLSearchParams();
      if (q.trim()) runParams.set('q', q.trim());
      if (inferenceFilter) runParams.set('inference_type', inferenceFilter);
      if (resourceTypeFilter) runParams.set('resource_type', resourceTypeFilter);
      if (statusFilter) runParams.set('status', statusFilter);

      const canonParams = new URLSearchParams();
      if (q.trim()) canonParams.set('q', q.trim());
      if (inferenceFilter) canonParams.set('inference_type', inferenceFilter);
      if (resourceTypeFilter) canonParams.set('resource_type', resourceTypeFilter);
      if (curationFilter) canonParams.set('curation_status', curationFilter);
      if (multiSourceOnly) canonParams.set('multi_source_only', '1');

      const [labRes, eligRes, canonRes] = await Promise.all([
        fetch(`/api/implicit-lab?${runParams.toString()}`),
        fetch('/api/implicit-lab/eligible'),
        fetch(`/api/implicit-lab/canonical?${canonParams.toString()}`),
      ]);

      if (labRes.ok) {
        const data = (await labRes.json()) as ImplicitLabListResponse;
        const list = data.items || [];
        setRuns(list);
        setSummary(data.summary || EMPTY_SUMMARY);
        if (data.diagnostics) setDiagnostics(data.diagnostics);
        setSelectedSourceId((prev) => {
          if (prev && list.some((r) => r.source_id === prev)) return prev;
          return list[0]?.source_id ?? null;
        });
      }
      if (eligRes.ok) {
        const ed = await eligRes.json();
        setEligible(ed.items || []);
      }
      if (canonRes.ok) {
        const cd = (await canonRes.json()) as ImplicitCanonicalListResponse;
        setCanonicalResources(cd.resources || []);
      }
      setErrorMsg('');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to load Implicit Discovery Lab.');
    } finally {
      setLoading(false);
    }
  }, [q, inferenceFilter, resourceTypeFilter, curationFilter, statusFilter, multiSourceOnly]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleBatchDiscover = async (force: boolean) => {
    if (busyBatch) return;
    setBusyBatch(true);
    setErrorMsg('');
    setNoticeMsg('');
    try {
      const res = await fetch('/api/implicit-lab/discover-pending', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: force ? 'all' : 'pending', force }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMsg(data.error || `Implicit discovery batch failed (HTTP ${res.status}).`);
        return;
      }
      setNoticeMsg(
        `Scanned ${data.scanned ?? 0} source(s): ${data.completed ?? 0} completed, ${data.no_implicit ?? 0} without implicit matches, ${data.cached ?? 0} cached.`
      );
      await loadData();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to run implicit discovery.');
    } finally {
      setBusyBatch(false);
    }
  };

  const handleSingleDiscover = async (sourceId: number, force = true) => {
    if (busySourceIds.has(sourceId)) return;
    setBusySourceIds((prev) => new Set(prev).add(sourceId));
    setErrorMsg('');
    setNoticeMsg('');
    try {
      const res = await fetch(`/api/implicit-lab/${sourceId}/discover`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ force }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMsg(data.error || `Implicit discovery failed for source #${sourceId}.`);
        return;
      }
      const resCount = data.item?.resource_count ?? 0;
      setNoticeMsg(
        data.cached
          ? `Source #${sourceId} matched input hash cache (${resCount} implicit resources).`
          : `Source #${sourceId} inferred ${resCount} novel implicit resource(s) (Stage 2A explicit links excluded).`
      );
      setSelectedSourceId(sourceId);
      await loadData();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Implicit discovery request failed.');
    } finally {
      setBusySourceIds((prev) => {
        const next = new Set(prev);
        next.delete(sourceId);
        return next;
      });
    }
  };

  const handleUpdateCuration = async (resItem: ImplicitCanonicalResourceRecord, status: ImplicitCurationStatus) => {
    if (updatingId === resItem.id) return;
    setUpdatingId(resItem.id);
    setErrorMsg('');
    try {
      const res = await fetch(`/api/implicit-lab/canonical/${resItem.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ curation_status: status }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMsg(data.error || 'Could not update implicit resource status.');
        return;
      }
      setNoticeMsg(`Marked "${resItem.display_name}" as ${status}.`);
      await loadData();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Status update failed.');
    } finally {
      setUpdatingId(null);
    }
  };

  const toggleExpand = (id: number) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const selectedRun = useMemo(
    () => runs.find((r) => r.source_id === selectedSourceId) || runs[0] || null,
    [runs, selectedSourceId]
  );

  const hasFilters = Boolean(
    q.trim() || inferenceFilter || resourceTypeFilter || curationFilter || statusFilter || multiSourceOnly
  );

  const clearFilters = () => {
    setQ('');
    setInferenceFilter('');
    setResourceTypeFilter('');
    setCurationFilter('');
    setStatusFilter('');
    setMultiSourceOnly(false);
  };

  return (
    <div className="mx-auto max-w-6xl space-y-5 px-3 py-5 sm:px-4 sm:py-6">
      {/* Stage 2C Header */}
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-[#332f29] pb-5">
        <div>
          <div className="flex items-center gap-2 text-xs font-medium text-[#e87a3d]">
            <Lightbulb className="h-4 w-4" />
            <span>Stage 2C · Implicit Resource Discovery Lab</span>
          </div>
          <h1 className="mt-1 text-xl font-bold tracking-tight text-[#f4f1ec] sm:text-2xl">
            Implicit &amp; Context-Inferred Resource Discovery
          </h1>
          <p className="mt-1 max-w-2xl text-xs text-[#b9b2a7] sm:text-sm">
            Infers indirectly referenced documentation, specifications, dependency registries, architectures, and creator
            profiles from Stage 2B entity relationships, repository manifests, and extracted content using offline
            deterministic rules—never duplicating Stage 2A explicit resources and using zero external APIs.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={busyBatch}
            onClick={() => void handleBatchDiscover(false)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#e87a3d] px-3.5 py-2 text-xs font-semibold text-[#151412] transition hover:bg-[#f08b53] disabled:opacity-50"
          >
            {busyBatch ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
            Discover Pending ({summary.sources_pending})
          </button>
          <button
            type="button"
            disabled={busyBatch}
            onClick={() => void handleBatchDiscover(true)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#332f29] bg-[#1d1b18] px-3 py-2 text-xs font-medium text-[#f4f1ec] transition hover:border-[#e87a3d]/60 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${busyBatch ? 'animate-spin' : ''}`} />
            Re-run All
          </button>
          <button
            type="button"
            onClick={() => void loadData()}
            className="inline-flex items-center justify-center rounded-lg border border-[#332f29] bg-[#1d1b18] p-2 text-[#b9b2a7] transition hover:border-[#e87a3d]/60 hover:text-[#f4f1ec]"
            title="Refresh implicit lab data"
          >
            <RefreshCw className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Notices & Errors */}
      {errorMsg && (
        <div className="flex items-start gap-2 rounded-xl border border-[#d45a4f]/50 bg-[#d45a4f]/10 p-3 text-xs text-[#f4f1ec]">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#d45a4f]" />
          <div className="flex-1">{errorMsg}</div>
          <button type="button" onClick={() => setErrorMsg('')} className="text-[#847d73] hover:text-[#f4f1ec]">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
      {noticeMsg && (
        <div className="flex items-start gap-2 rounded-xl border border-[#4ea876]/50 bg-[#4ea876]/10 p-3 text-xs text-[#f4f1ec]">
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[#4ea876]" />
          <div className="flex-1">{noticeMsg}</div>
          <button type="button" onClick={() => setNoticeMsg('')} className="text-[#847d73] hover:text-[#f4f1ec]">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* KPI Strip */}
      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-6">
        <div className="rounded-xl border border-[#332f29] bg-[#1d1b18] p-3">
          <div className="text-[11px] text-[#847d73]">Sources Scanned</div>
          <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-[#f4f1ec]">
            {summary.sources_discovered}
            <span className="text-xs font-normal text-[#847d73]">/{summary.sources_total}</span>
          </div>
          <div className="mt-0.5 text-[10px] text-[#b9b2a7]">{summary.sources_pending} pending</div>
        </div>
        <div className="rounded-xl border border-[#332f29] bg-[#1d1b18] p-3">
          <div className="text-[11px] text-[#847d73]">Implicit Resources</div>
          <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-[#e87a3d]">
            {summary.canonical_total}
          </div>
          <div className="mt-0.5 text-[10px] text-[#b9b2a7]">
            {summary.total_source_links} source links
          </div>
        </div>
        <div className="rounded-xl border border-[#332f29] bg-[#1d1b18] p-3">
          <div className="text-[11px] text-[#847d73]">Multi-Source Inferred</div>
          <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-[#4ea876]">
            {summary.multi_source_canonical}
          </div>
          <div className="mt-0.5 text-[10px] text-[#b9b2a7]">Cross-source convergence</div>
        </div>
        <div className="rounded-xl border border-[#332f29] bg-[#1d1b18] p-3">
          <div className="text-[11px] text-[#847d73]">Accepted</div>
          <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-[#4ea876]">
            {summary.accepted_count}
          </div>
          <div className="mt-0.5 text-[10px] text-[#b9b2a7]">
            {summary.dismissed_count} dismissed
          </div>
        </div>
        <div className="rounded-xl border border-[#332f29] bg-[#1d1b18] p-3">
          <div className="text-[11px] text-[#847d73]">Suggested</div>
          <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-[#d9a043]">
            {summary.suggested_count}
          </div>
          <div className="mt-0.5 text-[10px] text-[#b9b2a7]">Awaiting review</div>
        </div>
        <div className="rounded-xl border border-[#332f29] bg-[#1d1b18] p-3">
          <div className="text-[11px] text-[#847d73]">Inference Engine</div>
          <div className="mt-1 font-mono text-sm font-semibold text-[#4ea876]">
            Local Rules
          </div>
          <div className="mt-1 truncate font-mono text-[10px] text-[#847d73]">
            {diagnostics?.explicit_dedup_guard ? 'Stage 2A dedup active' : 'Offline graph'}
          </div>
        </div>
      </div>

      {/* Inference Layer Distribution Bar */}
      {summary.by_inference_type.length > 0 && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 rounded-xl border border-[#332f29] bg-[#1d1b18] px-3.5 py-2.5 text-xs">
          <span className="text-[11px] font-medium uppercase tracking-wider text-[#847d73]">
            By Inference Layer:
          </span>
          {summary.by_inference_type.map((item) => {
            const itype = item.name as ImplicitInferenceType;
            const active = inferenceFilter === item.name;
            return (
              <button
                key={item.name}
                type="button"
                onClick={() => setInferenceFilter(active ? '' : item.name)}
                className={`inline-flex items-center gap-1.5 font-mono transition ${
                  active ? 'underline decoration-[#e87a3d] underline-offset-4' : 'hover:opacity-80'
                }`}
              >
                <span className={INFERENCE_ACCENT[itype] || 'text-[#f4f1ec]'}>
                  {INFERENCE_TYPE_LABELS[itype] || item.name}
                </span>
                <span className="tabular-nums text-[#847d73]">{item.count}</span>
              </button>
            );
          })}
        </div>
      )}

      {/* Mode Switcher & Filters */}
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex w-full flex-wrap items-center gap-1 rounded-lg border border-[#332f29] bg-[#1d1b18] p-1 sm:w-fit sm:flex-nowrap">
            {(
              [
                ['catalog', `Implicit Catalog (${canonicalResources.length})`],
                ['sources', `By Source (${runs.length})`],
                ['queue', `Sources Queue (${eligible.length})`],
              ] as [LabViewMode, string][]
            ).map(([mode, label]) => (
              <button
                key={mode}
                type="button"
                onClick={() => setViewMode(mode)}
                className={`rounded-md px-2.5 py-1.5 text-xs font-medium transition sm:px-3 ${
                  viewMode === mode
                    ? 'bg-[#e87a3d] text-[#151412]'
                    : 'text-[#b9b2a7] hover:text-[#f4f1ec]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="flex flex-1 flex-wrap items-center justify-end gap-2">
            <div className="relative min-w-[200px] flex-1 sm:max-w-xs">
              <Search className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-[#847d73]" />
              <input
                type="text"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="Search implicit resources, rationale, entities..."
                className="w-full rounded-lg border border-[#332f29] bg-[#1d1b18] py-1.5 pl-8 pr-3 text-xs text-[#f4f1ec] placeholder-[#847d73] focus:border-[#e87a3d] focus:outline-none"
              />
            </div>

            {viewMode !== 'queue' && (
              <>
                <select
                  aria-label="Filter by inference layer"
                  value={inferenceFilter}
                  onChange={(e) => setInferenceFilter(e.target.value)}
                  className="rounded-lg border border-[#332f29] bg-[#1d1b18] px-2.5 py-1.5 text-xs text-[#f4f1ec] focus:border-[#e87a3d] focus:outline-none"
                >
                  <option value="">All Inference Layers</option>
                  {(Object.keys(INFERENCE_TYPE_LABELS) as ImplicitInferenceType[]).map((itype) => (
                    <option key={itype} value={itype}>
                      {INFERENCE_TYPE_LABELS[itype]}
                    </option>
                  ))}
                </select>
                <select
                  aria-label="Filter by resource type"
                  value={resourceTypeFilter}
                  onChange={(e) => setResourceTypeFilter(e.target.value)}
                  className="rounded-lg border border-[#332f29] bg-[#1d1b18] px-2.5 py-1.5 text-xs text-[#f4f1ec] focus:border-[#e87a3d] focus:outline-none"
                >
                  <option value="">All Resource Types</option>
                  {summary.by_resource_type.map((rt) => (
                    <option key={rt.name} value={rt.name}>
                      {RESOURCE_TYPE_LABELS[rt.name as ImplicitResourceType] || rt.name} ({rt.count})
                    </option>
                  ))}
                </select>
              </>
            )}

            {viewMode === 'catalog' && (
              <>
                <select
                  aria-label="Filter by curation status"
                  value={curationFilter}
                  onChange={(e) => setCurationFilter(e.target.value)}
                  className="rounded-lg border border-[#332f29] bg-[#1d1b18] px-2.5 py-1.5 text-xs text-[#f4f1ec] focus:border-[#e87a3d] focus:outline-none"
                >
                  <option value="">All Curation</option>
                  <option value="suggested">Suggested</option>
                  <option value="accepted">Accepted</option>
                  <option value="dismissed">Dismissed</option>
                </select>
                <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[#332f29] bg-[#1d1b18] px-2.5 py-1.5 text-xs text-[#b9b2a7] hover:text-[#f4f1ec]">
                  <input
                    type="checkbox"
                    checked={multiSourceOnly}
                    onChange={(e) => setMultiSourceOnly(e.target.checked)}
                    className="accent-[#e87a3d]"
                  />
                  <span>Multi-Source ({summary.multi_source_canonical})</span>
                </label>
              </>
            )}

            {viewMode === 'sources' && (
              <select
                aria-label="Filter by run status"
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                className="rounded-lg border border-[#332f29] bg-[#1d1b18] px-2.5 py-1.5 text-xs text-[#f4f1ec] focus:border-[#e87a3d] focus:outline-none"
              >
                <option value="">All Statuses</option>
                <option value="completed">Completed</option>
                <option value="partial">Partial</option>
                <option value="no_implicit">No Implicit</option>
                <option value="failed">Failed</option>
              </select>
            )}

            {hasFilters && (
              <button
                type="button"
                onClick={clearFilters}
                className="inline-flex items-center gap-1 rounded-lg border border-[#332f29] bg-[#1d1b18] px-2.5 py-1.5 text-xs text-[#b9b2a7] hover:text-[#f4f1ec]"
              >
                <X className="h-3 w-3" />
                Reset
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Main Content */}
      {loading ? (
        <div className="flex items-center justify-center rounded-xl border border-[#332f29] bg-[#1d1b18] py-16 text-xs text-[#847d73]">
          <Loader2 className="mr-2 h-4 w-4 animate-spin text-[#e87a3d]" />
          Loading Implicit Discovery Lab...
        </div>
      ) : viewMode === 'catalog' ? (
        canonicalResources.length === 0 ? (
          <div className="rounded-xl border border-[#332f29] bg-[#1d1b18] p-8 text-center">
            <p className="text-sm font-medium text-[#f4f1ec]">No implicit resources match the current filter.</p>
            <p className="mt-1 text-xs text-[#847d73]">
              {summary.sources_discovered === 0
                ? 'Run pending implicit discovery to infer documentation, registries, and architectures from Stage 2B entities and content context.'
                : 'Try clearing filters or running implicit discovery on newly captured sources.'}
            </p>
            <div className="mt-4 flex justify-center gap-2">
              {summary.sources_pending > 0 && (
                <button
                  type="button"
                  onClick={() => void handleBatchDiscover(false)}
                  className="rounded-lg bg-[#e87a3d] px-3.5 py-2 text-xs font-semibold text-[#151412]"
                >
                  Discover Pending Sources
                </button>
              )}
              {hasFilters && (
                <button
                  type="button"
                  onClick={clearFilters}
                  className="rounded-lg border border-[#332f29] bg-[#151412] px-3.5 py-2 text-xs text-[#b9b2a7]"
                >
                  Clear Filters
                </button>
              )}
            </div>
          </div>
        ) : (
          <div className="overflow-hidden rounded-xl border border-[#332f29] bg-[#1d1b18]">
            <div className="divide-y divide-[#332f29]">
              {canonicalResources.map((item) => {
                const isExpanded = expandedIds.has(item.id);
                const extUrl = safeHttpUrl(item.canonical_url);
                const infAccent = INFERENCE_ACCENT[item.inference_type] || 'text-[#b9b2a7]';
                const busyUpdate = updatingId === item.id;

                return (
                  <div
                    key={item.id}
                    className={`p-3.5 transition hover:bg-[#24211d]/40 ${
                      item.curation_status === 'dismissed' ? 'opacity-65' : ''
                    }`}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-baseline gap-2">
                          <button
                            type="button"
                            onClick={() => toggleExpand(item.id)}
                            className="text-left text-sm font-semibold text-[#f4f1ec] hover:text-[#e87a3d]"
                          >
                            {item.display_name}
                          </button>
                          <span className={`font-mono text-[11px] font-medium ${infAccent}`}>
                            {INFERENCE_TYPE_LABELS[item.inference_type] || item.inference_type}
                          </span>
                          <span className="font-mono text-[11px] text-[#847d73]">
                            · {RESOURCE_TYPE_LABELS[item.resource_type] || item.resource_type}
                          </span>
                          <span
                            className={`font-mono text-[11px] ${
                              CURATION_TEXT_CLASS[item.curation_status] || 'text-[#847d73]'
                            }`}
                          >
                            · {item.curation_status}
                          </span>
                        </div>

                        <p className="mt-1 text-xs leading-relaxed text-[#b9b2a7]">{item.rationale}</p>

                        <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[#847d73]">
                          <span className="font-mono tabular-nums text-[#f4f1ec]">
                            {item.source_count} source{item.source_count === 1 ? '' : 's'}
                          </span>
                          <span className="font-mono tabular-nums text-[#4ea876]">
                            {formatConf(item.confidence)} conf
                          </span>
                          {item.triggering_entities.length > 0 && (
                            <span className="truncate">
                              Triggers:{' '}
                              <span className="text-[#b9b2a7]">
                                {item.triggering_entities.slice(0, 4).join(', ')}
                                {item.triggering_entities.length > 4
                                  ? ` +${item.triggering_entities.length - 4}`
                                  : ''}
                              </span>
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        {extUrl && (
                          <a
                            href={extUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 rounded border border-[#332f29] bg-[#151412] px-2 py-1 text-[11px] text-[#b9b2a7] hover:border-[#e87a3d]/60 hover:text-[#f4f1ec]"
                          >
                            <ExternalLink className="h-3 w-3" />
                            <span>{item.domain || 'Open'}</span>
                          </a>
                        )}
                        {item.curation_status !== 'accepted' && (
                          <button
                            type="button"
                            disabled={busyUpdate}
                            onClick={() => void handleUpdateCuration(item, 'accepted')}
                            className="inline-flex items-center gap-1 rounded border border-[#332f29] bg-[#151412] px-2 py-1 text-[11px] text-[#b9b2a7] hover:border-[#4ea876]/60 hover:text-[#4ea876] disabled:opacity-50"
                          >
                            <Check className="h-3 w-3" />
                            <span>Accept</span>
                          </button>
                        )}
                        {item.curation_status !== 'dismissed' && (
                          <button
                            type="button"
                            disabled={busyUpdate}
                            onClick={() => void handleUpdateCuration(item, 'dismissed')}
                            className="inline-flex items-center gap-1 rounded border border-[#332f29] bg-[#151412] px-2 py-1 text-[11px] text-[#b9b2a7] hover:border-[#d45a4f]/60 hover:text-[#d45a4f] disabled:opacity-50"
                          >
                            <XCircle className="h-3 w-3" />
                            <span>Dismiss</span>
                          </button>
                        )}
                        {item.curation_status !== 'suggested' && (
                          <button
                            type="button"
                            disabled={busyUpdate}
                            onClick={() => void handleUpdateCuration(item, 'suggested')}
                            className="inline-flex items-center gap-1 rounded border border-[#332f29] bg-[#151412] px-2 py-1 text-[11px] text-[#b9b2a7] hover:border-[#d9a043]/60 hover:text-[#d9a043] disabled:opacity-50"
                          >
                            <RotateCcw className="h-3 w-3" />
                            <span>Reset</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => toggleExpand(item.id)}
                          className="rounded border border-[#332f29] bg-[#151412] px-2 py-1 text-[11px] text-[#b9b2a7] hover:text-[#f4f1ec]"
                        >
                          {isExpanded ? 'Hide Details' : 'Inspect'}
                        </button>
                      </div>
                    </div>

                    {isExpanded && (
                      <div className="mt-3 space-y-3 border-t border-[#332f29] pt-3 text-xs">
                        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                          <div className="rounded-lg border border-[#332f29] bg-[#151412] p-2.5">
                            <div className="text-[10px] uppercase tracking-wider text-[#847d73]">
                              Canonical Key &amp; Novelty
                            </div>
                            <div className="mt-1 break-all font-mono text-[11px] text-[#f4f1ec]">
                              {item.canonical_key}
                            </div>
                            <div className="mt-1 flex items-center gap-1 text-[11px] text-[#4ea876]">
                              <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
                              <span>Not in Stage 2A explicit links</span>
                            </div>
                          </div>
                          <div className="rounded-lg border border-[#332f29] bg-[#151412] p-2.5">
                            <div className="text-[10px] uppercase tracking-wider text-[#847d73]">
                              Triggering Stage 2B Entities
                            </div>
                            <div className="mt-1 font-mono text-[11px] text-[#b9b2a7]">
                              {item.triggering_entities.length > 0
                                ? item.triggering_entities.join(' · ')
                                : 'Contextual clues'}
                            </div>
                          </div>
                          <div className="rounded-lg border border-[#332f29] bg-[#151412] p-2.5">
                            <div className="text-[10px] uppercase tracking-wider text-[#847d73]">
                              Contributing Signals
                            </div>
                            <div className="mt-1 text-[11px] text-[#b9b2a7]">
                              {item.signals.map((s) => SIGNAL_LABELS[s] || s).join(', ') || '—'}
                            </div>
                            <div className="mt-0.5 font-mono text-[10px] text-[#847d73]">
                              Updated {formatTs(item.updated_at)}
                            </div>
                          </div>
                        </div>

                        {item.sources && item.sources.length > 0 && (
                          <div className="space-y-1.5">
                            <div className="text-[10px] uppercase tracking-wider text-[#847d73]">
                              Linked Sources &amp; Inference Evidence ({item.sources.length})
                            </div>
                            {item.sources.map((src) => (
                              <div
                                key={`${item.id}-${src.source_id}`}
                                className="rounded-lg border border-[#332f29] bg-[#151412] p-2.5"
                              >
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <div className="flex items-center gap-2">
                                    <span className="font-mono text-[11px] text-[#e87a3d]">#{src.source_id}</span>
                                    <span className="font-medium text-[#f4f1ec]">
                                      {src.capture_title || `${src.platform} ${src.source_type}`}
                                    </span>
                                    <span className="font-mono text-[11px] text-[#847d73]">
                                      {formatConf(src.confidence)}
                                    </span>
                                  </div>
                                  <div className="flex items-center gap-2">
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setSelectedSourceId(src.source_id);
                                        setViewMode('sources');
                                      }}
                                      className="text-[11px] text-[#b9b2a7] underline decoration-[#332f29] underline-offset-2 hover:text-[#e87a3d]"
                                    >
                                      Open Source Run
                                    </button>
                                    {src.linked_shortcode && (
                                      <button
                                        type="button"
                                        onClick={() => onOpenReel(src.linked_shortcode!)}
                                        className="text-[11px] text-[#e87a3d] hover:underline"
                                      >
                                        Reel {src.linked_shortcode}
                                      </button>
                                    )}
                                  </div>
                                </div>
                                {src.evidence.length > 0 && (
                                  <div className="mt-1.5 space-y-1 border-t border-[#332f29]/70 pt-1.5 text-[11px] text-[#b9b2a7]">
                                    {src.evidence.map((ev, idx) => (
                                      <div key={idx} className="space-y-0.5">
                                        <div className="flex items-baseline gap-2">
                                          <span className="shrink-0 font-mono text-[10px] text-[#847d73]">
                                            [{SIGNAL_LABELS[ev.signal] || ev.signal} · {CLUE_LABELS[ev.clue_type] || ev.clue_type}]
                                          </span>
                                          <span className="text-[#f4f1ec]">{ev.summary}</span>
                                        </div>
                                        {ev.excerpt && (
                                          <div className="font-mono text-[10px] text-[#847d73]">
                                            {ev.excerpt}
                                          </div>
                                        )}
                                      </div>
                                    ))}
                                  </div>
                                )}
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )
      ) : viewMode === 'sources' ? (
        runs.length === 0 ? (
          <div className="rounded-xl border border-[#332f29] bg-[#1d1b18] p-8 text-center">
            <p className="text-sm font-medium text-[#f4f1ec]">No implicit discovery runs recorded yet.</p>
            <p className="mt-1 text-xs text-[#847d73]">
              Click Discover Pending above or open Sources Queue to run implicit discovery on individual captures.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
            {/* Left Source Runs List */}
            <div className="space-y-2 lg:col-span-5">
              {runs.map((run) => {
                const selected = selectedRun?.source_id === run.source_id;
                return (
                  <button
                    key={run.source_id}
                    type="button"
                    onClick={() => setSelectedSourceId(run.source_id)}
                    className={`w-full rounded-xl border p-3 text-left transition ${
                      selected
                        ? 'border-[#e87a3d] bg-[#24211d]'
                        : 'border-[#332f29] bg-[#1d1b18] hover:border-[#e87a3d]/50'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2 text-xs">
                          <span className="font-mono text-[#e87a3d]">#{run.source_id}</span>
                          <span className="truncate font-semibold text-[#f4f1ec]">
                            {run.capture_title || run.capture_original_filename || run.original_input}
                          </span>
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 font-mono text-[11px] text-[#847d73]">
                          <span>{run.platform}</span>
                          <span>·</span>
                          <span>{run.source_type}</span>
                          <span>·</span>
                          <span className={STATUS_TEXT_CLASS[run.status] || 'text-[#b9b2a7]'}>
                            {run.status.replace('_', ' ')}
                          </span>
                        </div>
                      </div>
                      <div className="shrink-0 text-right font-mono">
                        <div className="text-sm font-semibold tabular-nums text-[#f4f1ec]">
                          {run.resource_count}
                        </div>
                        <div className="text-[10px] text-[#847d73]">inferred</div>
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>

            {/* Right Source Inspector */}
            <div className="lg:col-span-7">
              {selectedRun && (
                <div className="rounded-xl border border-[#332f29] bg-[#1d1b18] p-4">
                  <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[#332f29] pb-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 font-mono text-xs text-[#847d73]">
                        <span className="text-[#e87a3d]">Source #{selectedRun.source_id}</span>
                        <span>·</span>
                        <span>{selectedRun.platform}</span>
                        <span>·</span>
                        <span className={STATUS_TEXT_CLASS[selectedRun.status] || ''}>
                          {selectedRun.status.replace('_', ' ')}
                        </span>
                      </div>
                      <h2 className="mt-1 truncate text-base font-bold text-[#f4f1ec]">
                        {selectedRun.capture_title ||
                          selectedRun.capture_original_filename ||
                          selectedRun.original_input}
                      </h2>
                    </div>
                    <div className="flex items-center gap-2">
                      {selectedRun.linked_shortcode && (
                        <button
                          type="button"
                          onClick={() => onOpenReel(selectedRun.linked_shortcode!)}
                          className="rounded-lg border border-[#332f29] bg-[#151412] px-2.5 py-1.5 text-xs text-[#e87a3d] hover:border-[#e87a3d]"
                        >
                          Open Reel
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={busySourceIds.has(selectedRun.source_id)}
                        onClick={() => void handleSingleDiscover(selectedRun.source_id, true)}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-[#332f29] bg-[#151412] px-2.5 py-1.5 text-xs font-medium text-[#f4f1ec] hover:border-[#e87a3d] disabled:opacity-50"
                      >
                        {busySourceIds.has(selectedRun.source_id) ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <RefreshCw className="h-3 w-3" />
                        )}
                        Re-run
                      </button>
                    </div>
                  </div>

                  {/* Inspector Tabs */}
                  <div className="mt-3 flex flex-wrap gap-1 border-b border-[#332f29] pb-2.5">
                    {(
                      [
                        ['inferred', `Inferred Resources (${selectedRun.resources.length})`],
                        ['telemetry', 'Run Telemetry'],
                      ] as [InspectorTab, string][]
                    ).map(([t, label]) => (
                      <button
                        key={t}
                        type="button"
                        onClick={() => setInspectorTab(t)}
                        className={`rounded px-2.5 py-1 text-xs font-medium transition ${
                          inspectorTab === t
                            ? 'bg-[#e87a3d]/20 text-[#e87a3d]'
                            : 'text-[#847d73] hover:text-[#f4f1ec]'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>

                  {inspectorTab === 'inferred' ? (
                    selectedRun.resources.length === 0 ? (
                      <div className="py-8 text-center text-xs text-[#847d73]">
                        No implicit resources inferred for this source (insufficient signals or all matches already covered explicitly in Stage 2A).
                      </div>
                    ) : (
                      <div className="mt-3 space-y-2.5">
                        {selectedRun.resources.map((resItem) => {
                          const extUrl = safeHttpUrl(resItem.canonical_url);
                          return (
                            <div
                              key={resItem.id}
                              className="rounded-lg border border-[#332f29] bg-[#151412] p-3 text-xs"
                            >
                              <div className="flex flex-wrap items-baseline justify-between gap-2">
                                <div className="flex flex-wrap items-baseline gap-2">
                                  <span className="text-sm font-semibold text-[#f4f1ec]">
                                    {resItem.display_name}
                                  </span>
                                  <span className={`font-mono text-[11px] ${INFERENCE_ACCENT[resItem.inference_type]}`}>
                                    {INFERENCE_TYPE_LABELS[resItem.inference_type]}
                                  </span>
                                  <span className="font-mono text-[11px] text-[#847d73]">
                                    · {RESOURCE_TYPE_LABELS[resItem.resource_type] || resItem.resource_type}
                                  </span>
                                </div>
                                <div className="flex items-center gap-2 font-mono text-[11px]">
                                  <span className={CURATION_TEXT_CLASS[resItem.curation_status]}>
                                    {resItem.curation_status}
                                  </span>
                                  <span className="tabular-nums text-[#4ea876]">
                                    {formatConf(resItem.confidence)}
                                  </span>
                                </div>
                              </div>

                              <p className="mt-1 text-[#b9b2a7]">{resItem.rationale}</p>

                              <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 font-mono text-[10px] text-[#847d73]">
                                <span>
                                  Triggers: {resItem.triggering_entities.join(', ') || 'Context'} · Signals:{' '}
                                  {resItem.signals.map((s) => SIGNAL_LABELS[s] || s).join(', ')}
                                </span>
                                {extUrl && (
                                  <a
                                    href={extUrl}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="inline-flex items-center gap-1 text-[#e87a3d] hover:underline"
                                  >
                                    <ExternalLink className="h-3 w-3" />
                                    {resItem.domain || 'Link'}
                                  </a>
                                )}
                              </div>

                              {resItem.evidence.length > 0 && (
                                <div className="mt-2 space-y-1 border-t border-[#332f29] pt-2 text-[11px] text-[#b9b2a7]">
                                  {resItem.evidence.slice(0, 3).map((ev, i) => (
                                    <div key={i} className="flex items-start gap-2">
                                      <span className="shrink-0 font-mono text-[10px] text-[#847d73]">
                                        [{SIGNAL_LABELS[ev.signal] || ev.signal}]
                                      </span>
                                      <span>{ev.summary}</span>
                                    </div>
                                  ))}
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )
                  ) : (
                    <div className="mt-3 grid grid-cols-1 gap-2.5 text-xs sm:grid-cols-2">
                      <div className="rounded-lg border border-[#332f29] bg-[#151412] p-3">
                        <div className="text-[10px] uppercase tracking-wider text-[#847d73]">Engine &amp; Cache</div>
                        <div className="mt-1 font-mono text-[#f4f1ec]">
                          {diagnostics?.engine || 'implicit-graph-and-concept-inference-v1'}
                        </div>
                        <div className="mt-0.5 break-all font-mono text-[10px] text-[#847d73]">
                          Input Hash: {selectedRun.input_hash || '—'}
                        </div>
                        <div className="mt-0.5 font-mono text-[11px] text-[#847d73]">
                          Attempts: {selectedRun.attempt_count} · {formatMs(selectedRun.processing_ms)}
                        </div>
                      </div>
                      <div className="rounded-lg border border-[#332f29] bg-[#151412] p-3">
                        <div className="text-[10px] uppercase tracking-wider text-[#847d73]">Inference Breakdown</div>
                        <div className="mt-1 space-y-0.5 font-mono text-[11px] text-[#b9b2a7]">
                          {Object.entries(selectedRun.inference_type_counts).length === 0 ? (
                            <span className="text-[#847d73]">No inferred resources</span>
                          ) : (
                            Object.entries(selectedRun.inference_type_counts).map(([k, v]) => (
                              <div key={k} className="flex justify-between">
                                <span>{INFERENCE_TYPE_LABELS[k as ImplicitInferenceType] || k}</span>
                                <span className="tabular-nums text-[#f4f1ec]">{v}</span>
                              </div>
                            ))
                          )}
                        </div>
                      </div>
                      <div className="rounded-lg border border-[#332f29] bg-[#151412] p-3 sm:col-span-2">
                        <div className="text-[10px] uppercase tracking-wider text-[#847d73]">Timestamps &amp; Guard</div>
                        <div className="mt-1 font-mono text-[11px] text-[#b9b2a7]">
                          Discovered: {formatTs(selectedRun.discovered_at)} · Checked: {formatTs(selectedRun.last_checked_at)}
                        </div>
                        <div className="mt-0.5 text-[11px] text-[#4ea876]">
                          Stage 2A Explicit Anti-Duplication Guard: Enabled (zero overlap guaranteed)
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        )
      ) : (
        /* Sources Queue */
        eligible.length === 0 ? (
          <div className="rounded-xl border border-[#332f29] bg-[#1d1b18] p-8 text-center">
            <p className="text-sm font-medium text-[#f4f1ec]">No captured sources available yet.</p>
            <button
              type="button"
              onClick={onOpenCapture}
              className="mt-3 rounded-lg bg-[#e87a3d] px-3.5 py-2 text-xs font-semibold text-[#151412]"
            >
              Open Universal Capture
            </button>
          </div>
        ) : (
          <div className="overflow-x-auto rounded-xl border border-[#332f29] bg-[#1d1b18]">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-[#332f29] text-[11px] uppercase tracking-wider text-[#847d73]">
                  <th className="px-3.5 py-2.5 font-medium">Source</th>
                  <th className="px-3.5 py-2.5 font-medium">Signals</th>
                  <th className="px-3.5 py-2.5 font-medium">Stage 2A / 2B</th>
                  <th className="px-3.5 py-2.5 font-medium">Status</th>
                  <th className="px-3.5 py-2.5 font-medium">Implicit</th>
                  <th className="px-3.5 py-2.5 font-medium">Last Run</th>
                  <th className="px-3.5 py-2.5 text-right font-medium">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#332f29]">
                {eligible.map((item) => {
                  const sid = item.source.id;
                  const busy = busySourceIds.has(sid);
                  return (
                    <tr key={sid} className="hover:bg-[#24211d]/50">
                      <td className="px-3.5 py-2.5">
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-[#e87a3d]">#{sid}</span>
                          <span className="font-medium text-[#f4f1ec]">
                            {item.source.capture_title ||
                              item.source.capture_original_filename ||
                              item.source.original_input}
                          </span>
                        </div>
                        <div className="mt-0.5 font-mono text-[10px] text-[#847d73]">
                          {item.source.platform} · {item.source.source_type}
                        </div>
                      </td>
                      <td className="px-3.5 py-2.5 text-[11px] text-[#b9b2a7]">
                        {item.available_signals.map((s) => SIGNAL_LABELS[s] || s).join(', ') || '—'}
                      </td>
                      <td className="px-3.5 py-2.5 font-mono text-[11px] tabular-nums text-[#b9b2a7]">
                        {item.explicit_count} exp / {item.entity_count} ent
                      </td>
                      <td className={`px-3.5 py-2.5 font-mono ${STATUS_TEXT_CLASS[item.status] || ''}`}>
                        {item.status.replace('_', ' ')}
                      </td>
                      <td className="px-3.5 py-2.5 font-mono tabular-nums text-[#f4f1ec]">
                        {item.resource_count}
                      </td>
                      <td className="px-3.5 py-2.5 font-mono text-[11px] text-[#847d73]">
                        {formatTs(item.discovered_at)}
                      </td>
                      <td className="px-3.5 py-2.5 text-right">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleSingleDiscover(sid, true)}
                          className="inline-flex items-center gap-1 rounded border border-[#332f29] bg-[#151412] px-2.5 py-1 text-[11px] font-medium text-[#f4f1ec] hover:border-[#e87a3d] disabled:opacity-50"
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
      )}
    </div>
  );
};
