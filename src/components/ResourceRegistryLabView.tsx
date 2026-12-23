import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Archive,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Database,
  ExternalLink,
  GitMerge,
  Loader2,
  RefreshCw,
  RotateCcw,
  Search,
  Split,
  X,
} from 'lucide-react';
import type {
  CentralRegistryDiagnostics,
  CentralRegistryLabResponse,
  CentralRegistryMergeCandidate,
  CentralRegistryMergeLog,
  CentralRegistryRunRecord,
  CentralRegistrySummary,
  CentralResourceRecord,
  RegistryCurationStatus,
  RegistryOriginScope,
} from '../types';

interface Props {
  onOpenReel: (shortcode: string) => void;
  onOpenCapture: () => void;
}

type LabTab = 'registry' | 'merges' | 'runs';

const SCOPE_LABELS: Record<RegistryOriginScope, string> = {
  hybrid: 'Hybrid (2A + 2C)',
  explicit: 'Explicit (2A)',
  implicit: 'Implicit (2C)',
};

const SCOPE_TEXT_CLASS: Record<RegistryOriginScope, string> = {
  hybrid: 'text-[#e87a3d]',
  explicit: 'text-[#67b2d9]',
  implicit: 'text-[#4ea876]',
};

const CURATION_TEXT_CLASS: Record<RegistryCurationStatus, string> = {
  verified: 'text-[#4ea876]',
  active: 'text-[#f4f1ec]',
  archived: 'text-[#847d73]',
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

function formatPct(val: number): string {
  return `${Math.round(val * 100)}%`;
}

const EMPTY_SUMMARY: CentralRegistrySummary = {
  total_canonical: 0,
  input_classifications: 0,
  explicit_only: 0,
  implicit_only: 0,
  hybrid_count: 0,
  verified_count: 0,
  archived_count: 0,
  total_aliases: 0,
  aliases_collapsed: 0,
  total_source_links: 0,
  multi_source_count: 0,
  total_entity_links: 0,
  entity_linked_resources: 0,
  pending_merge_candidates: 0,
  total_merges: 0,
  avg_confidence: 0,
  last_synced_at: null,
  by_origin_scope: [],
  by_type: [],
  by_category: [],
};

export const ResourceRegistryLabView: React.FC<Props> = ({ onOpenReel, onOpenCapture }) => {
  const [activeTab, setActiveTab] = useState<LabTab>('registry');
  const [items, setItems] = useState<CentralResourceRecord[]>([]);
  const [allItemsUnfiltered, setAllItemsUnfiltered] = useState<CentralResourceRecord[]>([]);
  const [runs, setRuns] = useState<CentralRegistryRunRecord[]>([]);
  const [mergeCandidates, setMergeCandidates] = useState<CentralRegistryMergeCandidate[]>([]);
  const [mergeLogs, setMergeLogs] = useState<CentralRegistryMergeLog[]>([]);
  const [summary, setSummary] = useState<CentralRegistrySummary>(EMPTY_SUMMARY);
  const [diagnostics, setDiagnostics] = useState<CentralRegistryDiagnostics | null>(null);

  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [busyActionId, setBusyActionId] = useState<string | null>(null);
  const [expandedIds, setExpandedIds] = useState<Set<number>>(() => new Set());
  const [showDependencies, setShowDependencies] = useState(false);

  // Filters
  const [q, setQ] = useState('');
  const [scopeFilter, setScopeFilter] = useState('');
  const [typeFilter, setTypeFilter] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [curationFilter, setCurationFilter] = useState('');
  const [multiOnly, setMultiOnly] = useState(false);
  const [entityOnly, setEntityOnly] = useState(false);

  // Manual safe merge selector state
  const [manualTargetId, setManualTargetId] = useState<number>(0);
  const [manualSourceId, setManualSourceId] = useState<number>(0);
  const [manualReason, setManualReason] = useState('manual_safe_merge');

  const [errorMsg, setErrorMsg] = useState('');
  const [noticeMsg, setNoticeMsg] = useState('');

  const loadData = useCallback(async () => {
    try {
      const params = new URLSearchParams();
      if (q.trim()) params.set('q', q.trim());
      if (scopeFilter) params.set('origin_scope', scopeFilter);
      if (typeFilter) params.set('resource_type', typeFilter);
      if (categoryFilter) params.set('category', categoryFilter);
      if (curationFilter) params.set('curation_status', curationFilter);
      if (multiOnly) params.set('multi_source_only', '1');
      if (entityOnly) params.set('entity_linked_only', '1');

      const hasFilters =
        Boolean(q.trim() || scopeFilter || typeFilter || categoryFilter || curationFilter || multiOnly || entityOnly);

      const [filteredRes, fullRes] = await Promise.all([
        fetch(`/api/registry-lab?${params.toString()}`),
        hasFilters ? fetch('/api/registry-lab') : Promise.resolve(null),
      ]);

      if (filteredRes.ok) {
        const data = (await filteredRes.json()) as CentralRegistryLabResponse;
        setItems(data.items || []);
        setSummary(data.summary || EMPTY_SUMMARY);
        setRuns(data.runs || []);
        setMergeCandidates(data.merge_candidates || []);
        setMergeLogs(data.merge_logs || []);
        if (data.diagnostics) setDiagnostics(data.diagnostics);
        if (!hasFilters) {
          setAllItemsUnfiltered(data.items || []);
        }
      } else {
        setErrorMsg(`Failed to load registry data (HTTP ${filteredRes.status}).`);
      }

      if (fullRes && fullRes.ok) {
        const fullData = (await fullRes.json()) as CentralRegistryLabResponse;
        setAllItemsUnfiltered(fullData.items || []);
      }

      if (filteredRes.ok) setErrorMsg('');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to load Central Resource Registry.');
    } finally {
      setLoading(false);
    }
  }, [q, scopeFilter, typeFilter, categoryFilter, curationFilter, multiOnly, entityOnly]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleSync = async (force: boolean) => {
    if (syncing) return;
    setSyncing(true);
    setErrorMsg('');
    setNoticeMsg('');
    try {
      const res = await fetch('/api/registry-lab/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ force, trigger: force ? 'manual_force' : 'manual_sync' }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMsg(data.error || `Sync failed (HTTP ${res.status}).`);
      } else if (data.cached) {
        setNoticeMsg(
          `Registry already up to date (input hash unchanged · ${data.summary?.total_canonical ?? 0} canonical resources).`
        );
      } else {
        const r = data.run as CentralRegistryRunRecord | undefined;
        setNoticeMsg(
          `Registry synced: ${r?.canonical_count ?? data.summary?.total_canonical ?? 0} canonical resources (${r?.hybrid_count ?? 0} hybrid, ${r?.aliases_collapsed ?? 0} aliases collapsed, ${r?.entity_links_count ?? 0} entity links).`
        );
      }
      await loadData();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Registry sync failed.');
    } finally {
      setSyncing(false);
    }
  };

  const handleUpdateStatus = async (id: number, curation_status: RegistryCurationStatus) => {
    setBusyActionId(`status:${id}`);
    setErrorMsg('');
    setNoticeMsg('');
    try {
      const res = await fetch(`/api/registry-lab/items/${id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ curation_status }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMsg(data.error || `Update failed (HTTP ${res.status}).`);
      } else {
        setNoticeMsg(`Updated "${data.item?.canonical_name || `#${id}`}" status to ${curation_status}.`);
        await loadData();
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to update status.');
    } finally {
      setBusyActionId(null);
    }
  };

  const handleSafeMerge = async (targetId: number, sourceIds: number[], reason: string) => {
    if (!targetId || sourceIds.length === 0) return;
    setBusyActionId(`merge:${targetId}:${sourceIds.join(',')}`);
    setErrorMsg('');
    setNoticeMsg('');
    try {
      const res = await fetch('/api/registry-lab/merge', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ target_id: targetId, source_ids: sourceIds, reason }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMsg(data.error || `Safe merge failed (HTTP ${res.status}).`);
      } else {
        setNoticeMsg(
          `Safely merged into "${data.target?.canonical_name || `#${targetId}`}" (${data.target?.alias_count ?? 0} aliases, ${data.target?.source_count ?? 0} sources). Reversible anytime in Merge & Dedup Console.`
        );
        setManualTargetId(0);
        setManualSourceId(0);
        await loadData();
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Safe merge failed.');
    } finally {
      setBusyActionId(null);
    }
  };

  const handleDismissCandidate = async (candidateId: number) => {
    setBusyActionId(`dismiss:${candidateId}`);
    setErrorMsg('');
    try {
      const res = await fetch(`/api/registry-lab/candidates/${candidateId}/dismiss`, {
        method: 'POST',
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMsg(data.error || `Dismiss failed (HTTP ${res.status}).`);
      } else {
        setNoticeMsg('Merge candidate dismissed and remembered across incremental syncs.');
        await loadData();
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Dismiss failed.');
    } finally {
      setBusyActionId(null);
    }
  };

  const handleSplitMerge = async (mergeId: number) => {
    setBusyActionId(`split:${mergeId}`);
    setErrorMsg('');
    setNoticeMsg('');
    try {
      const res = await fetch('/api/registry-lab/split', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ merge_id: mergeId }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMsg(data.error || `Split/unmerge failed (HTTP ${res.status}).`);
      } else {
        setNoticeMsg(
          `Restored canonical resource "${data.restored?.canonical_name || `#${mergeId}`}" and updated link counts.`
        );
        await loadData();
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Split/unmerge failed.');
    } finally {
      setBusyActionId(null);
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

  const pendingCandidates = useMemo(
    () => mergeCandidates.filter((c) => c.status === 'pending'),
    [mergeCandidates]
  );

  const hasFilters = Boolean(
    q.trim() || scopeFilter || typeFilter || categoryFilter || curationFilter || multiOnly || entityOnly
  );

  return (
    <div className="mx-auto max-w-6xl px-4 py-6">
      {/* Header */}
      <div className="mb-5 flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <div className="flex items-center gap-2 text-xs font-medium text-[#e87a3d]">
            <Database className="h-3.5 w-3.5" />
            <span>Stage 2E · Central Resource Registry Lab</span>
          </div>
          <h1 className="mt-1 text-xl font-semibold tracking-tight text-[#f4f1ec]">
            Central Resource Registry
          </h1>
          <p className="mt-1 max-w-2xl text-xs leading-relaxed text-[#b9b2a7]">
            Unified canonical catalog connecting Stage 2A explicit discoveries, Stage 2C implicit discoveries,
            Stage 2B canonical entities, Stage 2D classifications, aliases, and capture provenance with reversible safe merging.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setShowDependencies((s) => !s)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#332f29] bg-[#1d1b18] px-3 py-1.5 text-xs font-medium text-[#b9b2a7] hover:border-[#e87a3d]/60 hover:text-[#f4f1ec]"
          >
            <Database className="h-3.5 w-3.5 text-[#67b2d9]" />
            Local Stack
          </button>
          <button
            type="button"
            disabled={syncing}
            onClick={() => void handleSync(false)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#e87a3d] px-3.5 py-1.5 text-xs font-semibold text-[#151412] transition hover:bg-[#f08b53] disabled:opacity-50"
          >
            {syncing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
            Sync Registry
          </button>
          <button
            type="button"
            disabled={syncing}
            onClick={() => void handleSync(true)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#332f29] bg-[#1d1b18] px-3 py-1.5 text-xs font-medium text-[#b9b2a7] hover:border-[#e87a3d] hover:text-[#f4f1ec] disabled:opacity-50"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Force Rebuild
          </button>
        </div>
      </div>

      {/* Notices & Errors */}
      {errorMsg && (
        <div className="mb-4 flex items-center justify-between gap-2 rounded-lg border border-[#d45a4f]/50 bg-[#d45a4f]/10 px-3 py-2 text-xs text-[#f4f1ec]">
          <div className="flex items-center gap-2">
            <AlertCircle className="h-4 w-4 shrink-0 text-[#d45a4f]" />
            <span>{errorMsg}</span>
          </div>
          <button type="button" onClick={() => setErrorMsg('')} className="text-[#b9b2a7] hover:text-[#f4f1ec]">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
      {noticeMsg && (
        <div className="mb-4 flex items-center justify-between gap-2 rounded-lg border border-[#4ea876]/50 bg-[#4ea876]/10 px-3 py-2 text-xs text-[#f4f1ec]">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 shrink-0 text-[#4ea876]" />
            <span>{noticeMsg}</span>
          </div>
          <button type="button" onClick={() => setNoticeMsg('')} className="text-[#b9b2a7] hover:text-[#f4f1ec]">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Adopted Dependencies Drawer */}
      {showDependencies && diagnostics && (
        <section className="mb-5 rounded-xl border border-[#332f29] bg-[#1d1b18] p-4">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-xs font-semibold uppercase tracking-wider text-[#f4f1ec]">
                Adopted Local & Open-Source Registry Stack (100% Offline)
              </h2>
              <p className="mt-0.5 text-[11px] text-[#847d73]">
                {diagnostics.engine} · External cloud APIs: {diagnostics.external_apis_used ? 'Enabled' : 'None'}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowDependencies(false)}
              className="rounded p-1 text-[#847d73] hover:text-[#f4f1ec]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
            {diagnostics.adopted_dependencies.map((dep) => (
              <div key={dep.name} className="rounded-lg border border-[#332f29] bg-[#151412] p-3 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-[#f4f1ec]">{dep.name}</span>
                  <span className="font-mono text-[10px] text-[#4ea876]">{dep.license}</span>
                </div>
                <div className="mt-1 font-mono text-[11px] text-[#847d73]">
                  v{dep.version} · {dep.offline_capable ? 'Offline ready' : 'Online'}
                </div>
                <p className="mt-1.5 text-[11px] leading-relaxed text-[#b9b2a7]">{dep.purpose}</p>
              </div>
            ))}
          </div>
          <div className="mt-3 border-t border-[#332f29] pt-2.5 text-[11px] text-[#847d73]">
            Deduplication Rules: {diagnostics.dedup_strategies.join(' · ')}
          </div>
        </section>
      )}

      {/* 6-Card KPI Strip */}
      <div className="mb-5 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <div className="rounded-xl border border-[#332f29] bg-[#1d1b18] p-3.5">
          <div className="text-[11px] text-[#847d73]">Canonical Resources</div>
          <div className="mt-1 text-xl font-semibold tabular-nums text-[#f4f1ec]">
            {summary.total_canonical}
          </div>
          <div className="mt-0.5 font-mono text-[10px] tabular-nums text-[#847d73]">
            from {summary.input_classifications} classified
          </div>
        </div>

        <div className="rounded-xl border border-[#332f29] bg-[#1d1b18] p-3.5">
          <div className="text-[11px] text-[#847d73]">Hybrid (2A + 2C)</div>
          <div className="mt-1 text-xl font-semibold tabular-nums text-[#e87a3d]">
            {summary.hybrid_count}
          </div>
          <div className="mt-0.5 font-mono text-[10px] tabular-nums text-[#847d73]">
            {summary.explicit_only} exp · {summary.implicit_only} imp
          </div>
        </div>

        <div className="rounded-xl border border-[#332f29] bg-[#1d1b18] p-3.5">
          <div className="text-[11px] text-[#847d73]">Aliases Collapsed</div>
          <div className="mt-1 text-xl font-semibold tabular-nums text-[#67b2d9]">
            {summary.aliases_collapsed}
          </div>
          <div className="mt-0.5 font-mono text-[10px] tabular-nums text-[#847d73]">
            {summary.total_aliases} aliases indexed
          </div>
        </div>

        <div className="rounded-xl border border-[#332f29] bg-[#1d1b18] p-3.5">
          <div className="text-[11px] text-[#847d73]">Entity Connections</div>
          <div className="mt-1 text-xl font-semibold tabular-nums text-[#4ea876]">
            {summary.total_entity_links}
          </div>
          <div className="mt-0.5 font-mono text-[10px] tabular-nums text-[#847d73]">
            on {summary.entity_linked_resources} resources
          </div>
        </div>

        <div className="rounded-xl border border-[#332f29] bg-[#1d1b18] p-3.5">
          <div className="text-[11px] text-[#847d73]">Merge Candidates</div>
          <div className="mt-1 text-xl font-semibold tabular-nums text-[#d9a043]">
            {summary.pending_merge_candidates}
          </div>
          <div className="mt-0.5 font-mono text-[10px] tabular-nums text-[#847d73]">
            {summary.multi_source_count} multi-source
          </div>
        </div>

        <div className="rounded-xl border border-[#332f29] bg-[#1d1b18] p-3.5">
          <div className="text-[11px] text-[#847d73]">Avg Confidence</div>
          <div className="mt-1 text-xl font-semibold tabular-nums text-[#f4f1ec]">
            {formatPct(summary.avg_confidence)}
          </div>
          <div className="mt-0.5 font-mono text-[10px] tabular-nums text-[#847d73]">
            {summary.verified_count} verified
          </div>
        </div>
      </div>

      {/* Mode Tabs */}
      <div className="mb-4 flex flex-wrap items-center gap-4 border-b border-[#332f29]">
        <button
          type="button"
          onClick={() => setActiveTab('registry')}
          className={`border-b-2 pb-2.5 text-xs font-semibold transition ${
            activeTab === 'registry'
              ? 'border-[#e87a3d] text-[#f4f1ec]'
              : 'border-transparent text-[#847d73] hover:text-[#f4f1ec]'
          }`}
        >
          Central Registry ({items.length})
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('merges')}
          className={`border-b-2 pb-2.5 text-xs font-semibold transition ${
            activeTab === 'merges'
              ? 'border-[#e87a3d] text-[#f4f1ec]'
              : 'border-transparent text-[#847d73] hover:text-[#f4f1ec]'
          }`}
        >
          Merge & Dedup Console ({pendingCandidates.length} pending · {mergeLogs.length} events)
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('runs')}
          className={`border-b-2 pb-2.5 text-xs font-semibold transition ${
            activeTab === 'runs'
              ? 'border-[#e87a3d] text-[#f4f1ec]'
              : 'border-transparent text-[#847d73] hover:text-[#f4f1ec]'
          }`}
        >
          Provenance & Sync Runs ({runs.length})
        </button>
      </div>

      {loading ? (
        <div className="flex items-center justify-center py-20 text-xs text-[#847d73]">
          <Loader2 className="mr-2 h-4 w-4 animate-spin text-[#e87a3d]" />
          Loading Central Resource Registry...
        </div>
      ) : activeTab === 'registry' ? (
        <div>
          {/* Filters */}
          <div className="mb-4 flex flex-wrap items-center gap-2">
            <div className="relative min-w-[220px] flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#847d73]" />
              <input
                type="text"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="Search canonical name, alias, domain, category, linked entity..."
                className="w-full rounded-lg border border-[#332f29] bg-[#1d1b18] py-2 pl-8 pr-3 text-xs text-[#f4f1ec] placeholder:text-[#847d73] outline-none focus:border-[#e87a3d]"
              />
            </div>

            <select
              value={scopeFilter}
              onChange={(e) => setScopeFilter(e.target.value)}
              className="rounded-lg border border-[#332f29] bg-[#1d1b18] px-2.5 py-2 text-xs text-[#f4f1ec] outline-none focus:border-[#e87a3d]"
            >
              <option value="">All Origins</option>
              <option value="hybrid">Hybrid (2A + 2C)</option>
              <option value="explicit">Explicit (2A)</option>
              <option value="implicit">Implicit (2C)</option>
            </select>

            <select
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value)}
              className="rounded-lg border border-[#332f29] bg-[#1d1b18] px-2.5 py-2 text-xs text-[#f4f1ec] outline-none focus:border-[#e87a3d]"
            >
              <option value="">All Categories</option>
              {summary.by_category.map((c) => (
                <option key={c.name} value={c.name}>
                  {c.name} ({c.count})
                </option>
              ))}
            </select>

            <select
              value={typeFilter}
              onChange={(e) => setTypeFilter(e.target.value)}
              className="rounded-lg border border-[#332f29] bg-[#1d1b18] px-2.5 py-2 text-xs text-[#f4f1ec] outline-none focus:border-[#e87a3d]"
            >
              <option value="">All Types</option>
              {summary.by_type.map((t) => (
                <option key={t.name} value={t.name}>
                  {t.name} ({t.count})
                </option>
              ))}
            </select>

            <select
              value={curationFilter}
              onChange={(e) => setCurationFilter(e.target.value)}
              className="rounded-lg border border-[#332f29] bg-[#1d1b18] px-2.5 py-2 text-xs text-[#f4f1ec] outline-none focus:border-[#e87a3d]"
            >
              <option value="">All Statuses</option>
              <option value="active">Active</option>
              <option value="verified">Verified</option>
              <option value="archived">Archived</option>
            </select>

            <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[#332f29] bg-[#1d1b18] px-2.5 py-2 text-xs text-[#b9b2a7]">
              <input
                type="checkbox"
                checked={multiOnly}
                onChange={(e) => setMultiOnly(e.target.checked)}
                className="accent-[#e87a3d]"
              />
              Multi-Source
            </label>

            <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[#332f29] bg-[#1d1b18] px-2.5 py-2 text-xs text-[#b9b2a7]">
              <input
                type="checkbox"
                checked={entityOnly}
                onChange={(e) => setEntityOnly(e.target.checked)}
                className="accent-[#e87a3d]"
              />
              Entity-Linked
            </label>

            {hasFilters && (
              <button
                type="button"
                onClick={() => {
                  setQ('');
                  setScopeFilter('');
                  setTypeFilter('');
                  setCategoryFilter('');
                  setCurationFilter('');
                  setMultiOnly(false);
                  setEntityOnly(false);
                }}
                className="inline-flex items-center gap-1 rounded-lg border border-[#332f29] px-2.5 py-2 text-xs text-[#b9b2a7] hover:text-[#f4f1ec]"
              >
                <X className="h-3.5 w-3.5" />
                Clear
              </button>
            )}
          </div>

          {/* Registry List */}
          {items.length === 0 ? (
            <div className="rounded-xl border border-dashed border-[#332f29] bg-[#1d1b18]/60 px-6 py-14 text-center">
              <p className="text-sm font-medium text-[#f4f1ec]">
                {summary.total_canonical === 0
                  ? 'Central Resource Registry has not been synced yet.'
                  : 'No canonical resources match your current filters.'}
              </p>
              <p className="mx-auto mt-1.5 max-w-md text-xs text-[#847d73]">
                {summary.total_canonical === 0
                  ? 'Click Sync Registry above to aggregate Stage 2A–2D resources, deduplicate URLs/aliases, and link Stage 2B canonical entities.'
                  : 'Try clearing search or filter criteria, or capture additional items.'}
              </p>
              <div className="mt-4 flex items-center justify-center gap-2">
                {summary.total_canonical === 0 ? (
                  <button
                    type="button"
                    disabled={syncing}
                    onClick={() => void handleSync(false)}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[#e87a3d] px-4 py-2 text-xs font-semibold text-[#151412] hover:bg-[#f08b53]"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    Sync Registry Now
                  </button>
                ) : null}
                <button
                  type="button"
                  onClick={onOpenCapture}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[#332f29] bg-[#1d1b18] px-3 py-2 text-xs text-[#b9b2a7] hover:text-[#f4f1ec]"
                >
                  Open Capture Lab
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-2.5">
              {items.map((item) => {
                const isExpanded = expandedIds.has(item.id);
                const href = safeHttpUrl(item.canonical_url || item.normalized_url);
                const busyThis = busyActionId === `status:${item.id}`;
                return (
                  <article
                    key={item.id}
                    className="overflow-hidden rounded-xl border border-[#332f29] bg-[#1d1b18] transition hover:border-[#332f29]/90"
                  >
                    <div className="flex flex-col gap-2.5 p-3.5 sm:flex-row sm:items-center sm:justify-between">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                          <button
                            type="button"
                            onClick={() => toggleExpand(item.id)}
                            className="inline-flex max-w-full min-w-0 items-center gap-1.5 text-left font-semibold text-[#f4f1ec] hover:text-[#e87a3d]"
                          >
                            {isExpanded ? (
                              <ChevronDown className="h-4 w-4 shrink-0 text-[#847d73]" />
                            ) : (
                              <ChevronRight className="h-4 w-4 shrink-0 text-[#847d73]" />
                            )}
                            <span className="min-w-0 [overflow-wrap:anywhere] text-sm">{item.canonical_name}</span>
                          </button>
                          <span className={`text-[11px] font-medium ${SCOPE_TEXT_CLASS[item.origin_scope]}`}>
                            {SCOPE_LABELS[item.origin_scope]}
                          </span>
                          <span className="font-mono text-[11px] text-[#b9b2a7]">
                            {item.resource_type}
                          </span>
                          <span className={`text-[11px] capitalize ${CURATION_TEXT_CLASS[item.curation_status]}`}>
                            {item.curation_status}
                          </span>
                        </div>

                        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 pl-5 text-[11px] text-[#847d73]">
                          <span>
                            {item.category} · {item.subcategory}
                          </span>
                          <span className="font-mono tabular-nums text-[#b9b2a7]">
                            {formatPct(item.confidence)} conf
                          </span>
                          <span className="tabular-nums">
                            {item.source_count} {item.source_count === 1 ? 'source' : 'sources'} · {item.alias_count}{' '}
                            {item.alias_count === 1 ? 'alias' : 'aliases'} · {item.entity_count}{' '}
                            {item.entity_count === 1 ? 'entity' : 'entities'}
                          </span>
                          {href && (
                            <a
                              href={href}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex max-w-full items-center gap-1 [overflow-wrap:anywhere] font-mono text-[11px] text-[#67b2d9] hover:underline"
                            >
                              {item.domain || href}
                              <ExternalLink className="h-3 w-3 shrink-0" />
                            </a>
                          )}
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-1.5 pl-5 sm:pl-0">
                        {item.curation_status !== 'verified' && (
                          <button
                            type="button"
                            disabled={busyThis}
                            onClick={() => void handleUpdateStatus(item.id, 'verified')}
                            className="inline-flex items-center gap-1 rounded-md border border-[#332f29] bg-[#151412] px-2.5 py-1 text-[11px] font-medium text-[#4ea876] hover:border-[#4ea876]/60 disabled:opacity-50"
                          >
                            <Check className="h-3 w-3" />
                            Verify
                          </button>
                        )}
                        {item.curation_status !== 'active' && (
                          <button
                            type="button"
                            disabled={busyThis}
                            onClick={() => void handleUpdateStatus(item.id, 'active')}
                            className="inline-flex items-center gap-1 rounded-md border border-[#332f29] bg-[#151412] px-2.5 py-1 text-[11px] font-medium text-[#b9b2a7] hover:text-[#f4f1ec] disabled:opacity-50"
                          >
                            Activate
                          </button>
                        )}
                        {item.curation_status !== 'archived' && (
                          <button
                            type="button"
                            disabled={busyThis}
                            onClick={() => void handleUpdateStatus(item.id, 'archived')}
                            className="inline-flex items-center gap-1 rounded-md border border-[#332f29] bg-[#151412] px-2.5 py-1 text-[11px] font-medium text-[#847d73] hover:text-[#f4f1ec] disabled:opacity-50"
                          >
                            <Archive className="h-3 w-3" />
                            Archive
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => toggleExpand(item.id)}
                          className="rounded-md border border-[#332f29] bg-[#151412] px-2.5 py-1 text-[11px] text-[#b9b2a7] hover:border-[#e87a3d]/60 hover:text-[#f4f1ec]"
                        >
                          {isExpanded ? 'Hide' : 'Inspect'}
                        </button>
                      </div>
                    </div>

                    {/* Expanded Provenance & Alias Inspector */}
                    {isExpanded && (
                      <div className="border-t border-[#332f29] bg-[#151412]/70 p-4 text-xs">
                        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#847d73]">
                          <span className="font-mono">Key: {item.registry_key}</span>
                          <span className="font-mono tabular-nums">
                            Merged classifications: {item.classification_count} ({item.explicit_count} explicit · {item.implicit_count} implicit)
                          </span>
                        </div>

                        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                          {/* Aliases */}
                          <div className="rounded-lg border border-[#332f29] bg-[#1d1b18] p-3">
                            <div className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-[#b9b2a7]">
                              Normalized Aliases & Identifiers ({item.aliases.length})
                            </div>
                            <div className="space-y-1.5">
                              {item.aliases.map((al) => (
                                <div
                                  key={al.id}
                                  className="flex items-center justify-between gap-2 border-b border-[#332f29]/60 pb-1 last:border-b-0 last:pb-0 text-[11px]"
                                >
                                  <div className="min-w-0 truncate">
                                    <span className="mr-1.5 font-mono text-[10px] text-[#847d73]">
                                      [{al.alias_kind}]
                                    </span>
                                    <span className="text-[#f4f1ec]">{al.alias_value}</span>
                                  </div>
                                  <span className="shrink-0 font-mono text-[10px] text-[#67b2d9]">
                                    {al.stage_origin}
                                  </span>
                                </div>
                              ))}
                            </div>
                          </div>

                          {/* Connected Stage 2B Entities */}
                          <div className="rounded-lg border border-[#332f29] bg-[#1d1b18] p-3">
                            <div className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-[#b9b2a7]">
                              Connected Stage 2B Entities ({item.entity_links.length})
                            </div>
                            {item.entity_links.length === 0 ? (
                              <p className="text-[11px] text-[#847d73]">
                                No Stage 2B canonical entity matched this resource.
                              </p>
                            ) : (
                              <div className="space-y-1.5">
                                {item.entity_links.map((el) => (
                                  <div
                                    key={el.canonical_entity_id}
                                    className="flex items-center justify-between gap-2 border-b border-[#332f29]/60 pb-1 last:border-b-0 last:pb-0 text-[11px]"
                                  >
                                    <div className="min-w-0">
                                      <span className="font-medium text-[#f4f1ec]">{el.canonical_name}</span>
                                      <span className="ml-1.5 text-[#847d73]">({el.category})</span>
                                    </div>
                                    <span className="shrink-0 font-mono text-[10px] text-[#4ea876]">
                                      {el.match_reason} · {formatPct(el.similarity)}
                                    </span>
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>

                          {/* Source References */}
                          <div className="rounded-lg border border-[#332f29] bg-[#1d1b18] p-3">
                            <div className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-[#b9b2a7]">
                              Source References & Provenance ({item.source_links.length})
                            </div>
                            <div className="space-y-2">
                              {item.source_links.map((sl, idx) => (
                                <div
                                  key={`${sl.source_id}-${sl.stage_origin}-${idx}`}
                                  className="flex items-center justify-between gap-2 border-b border-[#332f29]/60 pb-1.5 last:border-b-0 last:pb-0 text-[11px]"
                                >
                                  <div className="min-w-0">
                                    <div className="truncate font-medium text-[#f4f1ec]">
                                      {sl.capture_title || sl.original_input || `Source #${sl.source_id}`}
                                    </div>
                                    <div className="font-mono text-[10px] text-[#847d73]">
                                      #{sl.source_id} · {sl.platform} ({sl.source_type}) · {sl.stage_origin} · {formatPct(sl.confidence)}
                                    </div>
                                  </div>
                                  {sl.linked_shortcode && (
                                    <button
                                      type="button"
                                      onClick={() => onOpenReel(sl.linked_shortcode!)}
                                      className="shrink-0 rounded border border-[#332f29] bg-[#151412] px-2 py-0.5 text-[10px] font-medium text-[#e87a3d] hover:border-[#e87a3d]"
                                    >
                                      Open Reel
                                    </button>
                                  )}
                                </div>
                              ))}
                            </div>
                          </div>

                          {/* Classification Evidence & Rationale */}
                          <div className="rounded-lg border border-[#332f29] bg-[#1d1b18] p-3">
                            <div className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-[#b9b2a7]">
                              Classification Provenance & Evidence
                            </div>
                            {item.evidence_summary?.rationales && item.evidence_summary.rationales.length > 0 && (
                              <div className="mb-2 space-y-1 text-[11px] text-[#b9b2a7]">
                                {item.evidence_summary.rationales.map((r, idx) => (
                                  <p key={idx} className="leading-relaxed">
                                    {r}
                                  </p>
                                ))}
                              </div>
                            )}
                            {item.evidence_summary?.top_evidence && item.evidence_summary.top_evidence.length > 0 && (
                              <div className="space-y-1 text-[11px]">
                                {item.evidence_summary.top_evidence.map((ev, idx) => (
                                  <div key={idx} className="flex items-start justify-between gap-2 text-[#847d73]">
                                    <span>
                                      <strong className="font-mono text-[10px] text-[#67b2d9]">{ev.signal_layer}</strong>:{' '}
                                      {ev.explanation}
                                    </span>
                                    <span className="shrink-0 font-mono text-[10px] tabular-nums text-[#b9b2a7]">
                                      +{ev.weight.toFixed(2)}
                                    </span>
                                  </div>
                                ))}
                              </div>
                            )}
                            {item.signals.length > 0 && (
                              <div className="mt-2 border-t border-[#332f29] pt-1.5 font-mono text-[10px] text-[#847d73]">
                                Signals: {item.signals.join(', ')}
                              </div>
                            )}
                          </div>
                        </div>
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          )}
        </div>
      ) : activeTab === 'merges' ? (
        <div className="space-y-6">
          {/* Suggested Merge Candidates */}
          <section>
            <div className="mb-2.5 flex items-center justify-between">
              <h2 className="text-sm font-semibold text-[#f4f1ec]">
                Suggested Safe Merge Candidates ({pendingCandidates.length} pending)
              </h2>
              <span className="text-[11px] text-[#847d73]">
                Ranked offline via Fuse.js + fastest-levenshtein + tldts
              </span>
            </div>

            {pendingCandidates.length === 0 ? (
              <div className="rounded-xl border border-dashed border-[#332f29] bg-[#1d1b18]/50 p-6 text-center text-xs text-[#847d73]">
                No pending merge candidates. Sync Registry or use the manual Safe Merge console below to consolidate entries.
              </div>
            ) : (
              <div className="space-y-2.5">
                {pendingCandidates.map((cand) => {
                  const busyC = busyActionId?.includes(String(cand.id));
                  return (
                    <div
                      key={cand.id}
                      className="rounded-xl border border-[#332f29] bg-[#1d1b18] p-3.5 text-xs"
                    >
                      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
                        <div className="grid flex-1 grid-cols-1 gap-2 sm:grid-cols-2">
                          <div className="rounded-lg border border-[#332f29] bg-[#151412] p-2.5">
                            <div className="font-semibold text-[#f4f1ec]">{cand.left_name}</div>
                            <div className="mt-0.5 font-mono text-[10px] text-[#847d73]">
                              {cand.left_type} · {cand.left_scope} · {cand.left_sources} src · {cand.left_domain || 'no domain'}
                            </div>
                          </div>
                          <div className="rounded-lg border border-[#332f29] bg-[#151412] p-2.5">
                            <div className="font-semibold text-[#f4f1ec]">{cand.right_name}</div>
                            <div className="mt-0.5 font-mono text-[10px] text-[#847d73]">
                              {cand.right_type} · {cand.right_scope} · {cand.right_sources} src · {cand.right_domain || 'no domain'}
                            </div>
                          </div>
                        </div>

                        <div className="flex flex-col gap-1.5 lg:items-end">
                          <div className="font-mono text-[11px] tabular-nums text-[#d9a043]">
                            {formatPct(cand.similarity)} match · {cand.reason}
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <button
                              type="button"
                              disabled={Boolean(busyActionId)}
                              onClick={() =>
                                void handleSafeMerge(
                                  cand.left_registry_id,
                                  [cand.right_registry_id],
                                  `candidate:${cand.reason}`
                                )
                              }
                              className="inline-flex items-center gap-1 rounded-md bg-[#e87a3d] px-2.5 py-1 text-[11px] font-semibold text-[#151412] hover:bg-[#f08b53] disabled:opacity-50"
                            >
                              <GitMerge className="h-3 w-3" />
                              Keep Left
                            </button>
                            <button
                              type="button"
                              disabled={Boolean(busyActionId)}
                              onClick={() =>
                                void handleSafeMerge(
                                  cand.right_registry_id,
                                  [cand.left_registry_id],
                                  `candidate:${cand.reason}`
                                )
                              }
                              className="inline-flex items-center gap-1 rounded-md border border-[#e87a3d]/60 bg-[#151412] px-2.5 py-1 text-[11px] font-medium text-[#e87a3d] hover:bg-[#e87a3d]/10 disabled:opacity-50"
                            >
                              <GitMerge className="h-3 w-3" />
                              Keep Right
                            </button>
                            <button
                              type="button"
                              disabled={Boolean(busyActionId) || busyC}
                              onClick={() => void handleDismissCandidate(cand.id)}
                              className="rounded-md border border-[#332f29] bg-[#151412] px-2.5 py-1 text-[11px] text-[#847d73] hover:text-[#f4f1ec] disabled:opacity-50"
                            >
                              Dismiss
                            </button>
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* Manual Safe Merge Form */}
          <section className="rounded-xl border border-[#332f29] bg-[#1d1b18] p-4">
            <h2 className="text-sm font-semibold text-[#f4f1ec]">Manual Safe Merge</h2>
            <p className="mt-0.5 text-[11px] text-[#847d73]">
              Safely collapse any duplicate canonical resource into a chosen primary entry while preserving all aliases, entity links, and source references. Every manual merge is reversible below.
            </p>
            <div className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-3">
              <select
                value={manualTargetId}
                onChange={(e) => setManualTargetId(Number(e.target.value))}
                className="rounded-lg border border-[#332f29] bg-[#151412] px-2.5 py-2 text-xs text-[#f4f1ec] outline-none focus:border-[#e87a3d]"
              >
                <option value={0}>Select Target Canonical Resource (Keep)...</option>
                {allItemsUnfiltered.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.canonical_name} ({r.resource_type} · {r.source_count} src)
                  </option>
                ))}
              </select>

              <select
                value={manualSourceId}
                onChange={(e) => setManualSourceId(Number(e.target.value))}
                className="rounded-lg border border-[#332f29] bg-[#151412] px-2.5 py-2 text-xs text-[#f4f1ec] outline-none focus:border-[#e87a3d]"
              >
                <option value={0}>Select Source Resource to Merge In...</option>
                {allItemsUnfiltered
                  .filter((r) => r.id !== manualTargetId)
                  .map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.canonical_name} ({r.resource_type} · {r.source_count} src)
                    </option>
                  ))}
              </select>

              <div className="flex gap-2">
                <input
                  type="text"
                  value={manualReason}
                  onChange={(e) => setManualReason(e.target.value)}
                  placeholder="Merge reason"
                  className="min-w-0 flex-1 rounded-lg border border-[#332f29] bg-[#151412] px-2.5 py-2 text-xs text-[#f4f1ec] outline-none focus:border-[#e87a3d]"
                />
                <button
                  type="button"
                  disabled={!manualTargetId || !manualSourceId || manualTargetId === manualSourceId || Boolean(busyActionId)}
                  onClick={() =>
                    void handleSafeMerge(
                      manualTargetId,
                      [manualSourceId],
                      manualReason.trim() || 'manual_safe_merge'
                    )
                  }
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-[#e87a3d] px-3 py-2 text-xs font-semibold text-[#151412] hover:bg-[#f08b53] disabled:opacity-40"
                >
                  <GitMerge className="h-3.5 w-3.5" />
                  Safely Merge
                </button>
              </div>
            </div>
          </section>

          {/* Merge & Dedup Audit Log */}
          <section>
            <h2 className="mb-2.5 text-sm font-semibold text-[#f4f1ec]">
              Deduplication & Reversible Merge Log ({mergeLogs.length})
            </h2>
            {mergeLogs.length === 0 ? (
              <div className="rounded-xl border border-dashed border-[#332f29] bg-[#1d1b18]/50 p-6 text-center text-xs text-[#847d73]">
                No deduplication or merge events logged yet.
              </div>
            ) : (
              <div className="overflow-x-auto rounded-xl border border-[#332f29] bg-[#1d1b18]">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-[#332f29] bg-[#151412] text-[11px] uppercase tracking-wider text-[#847d73]">
                    <tr>
                      <th className="px-3.5 py-2.5">Kind</th>
                      <th className="px-3.5 py-2.5">Merged Resource</th>
                      <th className="px-3.5 py-2.5">Into Canonical Target</th>
                      <th className="px-3.5 py-2.5">Reason</th>
                      <th className="px-3.5 py-2.5">Status</th>
                      <th className="px-3.5 py-2.5 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#332f29]/70">
                    {mergeLogs.map((log) => (
                      <tr key={log.id}>
                        <td className="px-3.5 py-2.5 font-mono text-[11px] text-[#67b2d9]">
                          {log.merge_kind}
                        </td>
                        <td className="px-3.5 py-2.5 text-[#f4f1ec]">{log.source_name}</td>
                        <td className="px-3.5 py-2.5 font-medium text-[#e87a3d]">{log.target_name}</td>
                        <td className="px-3.5 py-2.5 font-mono text-[11px] text-[#b9b2a7]">
                          {log.reason} ({formatPct(log.similarity)})
                        </td>
                        <td className="px-3.5 py-2.5 text-[11px] capitalize text-[#b9b2a7]">
                          {log.status}
                        </td>
                        <td className="px-3.5 py-2.5 text-right">
                          {log.merge_kind === 'manual_merge' && log.status === 'active' ? (
                            <button
                              type="button"
                              disabled={Boolean(busyActionId)}
                              onClick={() => void handleSplitMerge(log.id)}
                              className="inline-flex items-center gap-1 rounded border border-[#332f29] bg-[#151412] px-2 py-1 text-[11px] text-[#f4f1ec] hover:border-[#e87a3d]"
                            >
                              <Split className="h-3 w-3" />
                              Split / Unmerge
                            </button>
                          ) : (
                            <span className="font-mono text-[11px] text-[#847d73]">
                              {formatTs(log.created_at)}
                            </span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      ) : (
        /* Provenance & Sync Runs Tab */
        <div className="space-y-5">
          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            <div className="rounded-xl border border-[#332f29] bg-[#1d1b18] p-4">
              <div className="mb-2 text-xs font-semibold text-[#f4f1ec]">Origin Scope Distribution</div>
              <div className="space-y-1.5 text-xs">
                {summary.by_origin_scope.map((row) => (
                  <div key={row.name} className="flex items-center justify-between">
                    <span className="text-[#b9b2a7]">{row.name}</span>
                    <span className="font-mono tabular-nums text-[#f4f1ec]">{row.count}</span>
                  </div>
                ))}
              </div>
            </div>
            <div className="rounded-xl border border-[#332f29] bg-[#1d1b18] p-4">
              <div className="mb-2 text-xs font-semibold text-[#f4f1ec]">Top Resource Types</div>
              <div className="space-y-1.5 text-xs">
                {summary.by_type.slice(0, 6).map((row) => (
                  <div key={row.name} className="flex items-center justify-between">
                    <span className="text-[#b9b2a7]">{row.name}</span>
                    <span className="font-mono tabular-nums text-[#f4f1ec]">{row.count}</span>
                  </div>
                ))}
              </div>
            </div>
            <div className="rounded-xl border border-[#332f29] bg-[#1d1b18] p-4">
              <div className="mb-2 text-xs font-semibold text-[#f4f1ec]">Categories</div>
              <div className="space-y-1.5 text-xs">
                {summary.by_category.map((row) => (
                  <div key={row.name} className="flex items-center justify-between">
                    <span className="text-[#b9b2a7]">{row.name}</span>
                    <span className="font-mono tabular-nums text-[#f4f1ec]">{row.count}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>

          <div className="overflow-x-auto rounded-xl border border-[#332f29] bg-[#1d1b18]">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[#332f29] bg-[#151412] text-[11px] uppercase tracking-wider text-[#847d73]">
                <tr>
                  <th className="px-3.5 py-2.5">Run</th>
                  <th className="px-3.5 py-2.5">Trigger</th>
                  <th className="px-3.5 py-2.5">Inputs (2D)</th>
                  <th className="px-3.5 py-2.5">Canonical</th>
                  <th className="px-3.5 py-2.5">Hybrid</th>
                  <th className="px-3.5 py-2.5">Collapsed</th>
                  <th className="px-3.5 py-2.5">Entity Links</th>
                  <th className="px-3.5 py-2.5">Duration</th>
                  <th className="px-3.5 py-2.5 text-right">Synced</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#332f29]/70 font-mono text-[11px] tabular-nums">
                {runs.map((run) => (
                  <tr key={run.id}>
                    <td className="px-3.5 py-2.5 text-[#f4f1ec]">#{run.id}</td>
                    <td className="px-3.5 py-2.5 text-[#67b2d9]">{run.trigger}</td>
                    <td className="px-3.5 py-2.5 text-[#b9b2a7]">
                      {run.input_classifications_count} ({run.input_explicit_count} exp / {run.input_implicit_count} imp)
                    </td>
                    <td className="px-3.5 py-2.5 text-[#f4f1ec]">{run.canonical_count}</td>
                    <td className="px-3.5 py-2.5 text-[#e87a3d]">{run.hybrid_count}</td>
                    <td className="px-3.5 py-2.5 text-[#b9b2a7]">{run.aliases_collapsed}</td>
                    <td className="px-3.5 py-2.5 text-[#4ea876]">{run.entity_links_count}</td>
                    <td className="px-3.5 py-2.5 text-[#b9b2a7]">{formatMs(run.processing_ms)}</td>
                    <td className="px-3.5 py-2.5 text-right text-[#847d73]">{formatTs(run.created_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};
