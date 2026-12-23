import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ExternalLink,
  GitMerge,
  Loader2,
  Network,
  Play,
  RefreshCw,
  Search,
  ShieldCheck,
  X,
} from 'lucide-react';
import type {
  CanonicalEntitiesListResponse,
  CanonicalEntityRecord,
  EntityDedupLogRecord,
  EntityDedupLogsResponse,
  EntityLabCategory,
  EntityLabEligibleItem,
  EntityLabListResponse,
  EntityRecognitionDiagnostics,
  EntityRecognitionRunRecord,
  EntityRecognitionSummary,
  EntityVerificationStatus,
} from '../types';

interface Props {
  onOpenReel: (shortcode: string) => void;
  onOpenCapture: () => void;
}

type LabViewMode = 'canonical' | 'sources' | 'dedup' | 'queue';
type InspectorTab = 'entities' | 'dedup' | 'provenance';

const CATEGORY_LABELS: Record<EntityLabCategory, string> = {
  person: 'Person',
  organization: 'Organization',
  technology: 'Technology',
  product: 'Product',
  location: 'Location',
  other: 'Other',
};

const CATEGORY_PLURAL: Record<EntityLabCategory, string> = {
  person: 'People',
  organization: 'Organizations',
  technology: 'Technologies',
  product: 'Products',
  location: 'Locations',
  other: 'Other',
};

const CATEGORY_ACCENT: Record<EntityLabCategory, string> = {
  person: 'text-[#e87a3d]',
  organization: 'text-[#d9a043]',
  technology: 'text-[#4ea876]',
  product: 'text-[#67b2d9]',
  location: 'text-[#c98ce8]',
  other: 'text-[#b9b2a7]',
};

const STATUS_TEXT_CLASS: Record<string, string> = {
  completed: 'text-[#4ea876]',
  auto_verified: 'text-[#4ea876]',
  verified: 'text-[#4ea876]',
  partial: 'text-[#d9a043]',
  needs_review: 'text-[#d9a043]',
  no_entities: 'text-[#b9b2a7]',
  pending: 'text-[#847d73]',
  failed: 'text-[#d45a4f]',
  rejected: 'text-[#d45a4f]',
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
  explicit_resource: 'Explicit Resource',
  curation: 'Manual Curation',
};

const METHOD_LABELS: Record<string, string> = {
  metadata_author: 'Metadata Author',
  web_author_meta: 'Web Author Meta',
  repo_owner_meta: 'Repo Owner Meta',
  explicit_resource_link: 'Stage 2A Link',
  catalog_dictionary: 'Domain Gazetteer',
  local_bert_ner: 'Local BERT NER',
  understanding_carryover: 'Stage 1H Carryover',
  deterministic: 'Deterministic Rule',
};

const DEDUP_REASON_LABELS: Record<string, string> = {
  alias_canonicalization: 'Alias Canonicalization',
  case_and_punctuation: 'Case & Punctuation',
  corporate_suffix_strip: 'Corporate Suffix Strip',
  handle_person_link: 'Handle ↔ Person Link',
  cross_signal_dedup: 'Cross-Signal Dedup',
  local_ner_resolution: 'Gazetteer Over NER',
  manual_merge: 'Manual Merge',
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

const EMPTY_SUMMARY: EntityRecognitionSummary = {
  sources_total: 0,
  sources_recognized: 0,
  sources_pending: 0,
  completed_count: 0,
  partial_count: 0,
  no_entities_count: 0,
  failed_count: 0,
  total_source_entities: 0,
  canonical_total: 0,
  multi_source_canonical: 0,
  merged_canonical: 0,
  total_raw_mentions: 0,
  total_dedup_collapsed: 0,
  total_dedup_actions: 0,
  by_category: [],
  by_signal: [],
  top_canonical: [],
};

export const EntityLabView: React.FC<Props> = ({ onOpenReel, onOpenCapture }) => {
  const [viewMode, setViewMode] = useState<LabViewMode>('canonical');
  const [runs, setRuns] = useState<EntityRecognitionRunRecord[]>([]);
  const [eligible, setEligible] = useState<EntityLabEligibleItem[]>([]);
  const [canonicalEntities, setCanonicalEntities] = useState<CanonicalEntityRecord[]>([]);
  const [dedupLogs, setDedupLogs] = useState<EntityDedupLogRecord[]>([]);
  const [summary, setSummary] = useState<EntityRecognitionSummary>(EMPTY_SUMMARY);
  const [diagnostics, setDiagnostics] = useState<EntityRecognitionDiagnostics | null>(null);

  const [loading, setLoading] = useState(true);
  const [busyBatch, setBusyBatch] = useState(false);
  const [busySourceIds, setBusySourceIds] = useState<Set<number>>(() => new Set());
  const [updatingEntityId, setUpdatingEntityId] = useState<number | null>(null);
  const [mergingId, setMergingId] = useState<number | null>(null);
  const [mergeTargetMap, setMergeTargetMap] = useState<Record<number, number>>({});
  const [expandedCanonicalIds, setExpandedCanonicalIds] = useState<Set<number>>(() => new Set());

  const [errorMsg, setErrorMsg] = useState('');
  const [noticeMsg, setNoticeMsg] = useState('');

  // Filters
  const [q, setQ] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [signalFilter, setSignalFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [reasonFilter, setReasonFilter] = useState('');
  const [sharedOnly, setSharedOnly] = useState(false);
  const [needsReviewOnly, setNeedsReviewOnly] = useState(false);

  // Selected source run (By Source mode)
  const [selectedSourceId, setSelectedSourceId] = useState<number | null>(null);
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>('entities');
  const selectedSourceRef = useRef<number | null>(null);
  selectedSourceRef.current = selectedSourceId;

  const loadData = useCallback(async () => {
    try {
      const runParams = new URLSearchParams();
      if (q.trim()) runParams.set('q', q.trim());
      if (categoryFilter) runParams.set('category', categoryFilter);
      if (signalFilter) runParams.set('signal', signalFilter);
      if (statusFilter) runParams.set('status', statusFilter);

      const canonParams = new URLSearchParams();
      if (q.trim()) canonParams.set('q', q.trim());
      if (categoryFilter) canonParams.set('category', categoryFilter);
      if (signalFilter) canonParams.set('signal', signalFilter);
      if (sharedOnly) canonParams.set('multi_source_only', '1');
      if (needsReviewOnly) canonParams.set('verification_status', 'needs_review');

      const dedupParams = new URLSearchParams();
      if (q.trim()) dedupParams.set('q', q.trim());
      if (reasonFilter) dedupParams.set('reason', reasonFilter);

      const [labRes, eligRes, canonRes, dedupRes] = await Promise.all([
        fetch(`/api/entity-lab?${runParams.toString()}`),
        fetch('/api/entity-lab/eligible'),
        fetch(`/api/entity-lab/canonical?${canonParams.toString()}`),
        fetch(`/api/entity-lab/dedup-logs?${dedupParams.toString()}`),
      ]);

      if (labRes.ok) {
        const data = (await labRes.json()) as EntityLabListResponse;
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
        const cd = (await canonRes.json()) as CanonicalEntitiesListResponse;
        setCanonicalEntities(cd.entities || []);
      }
      if (dedupRes.ok) {
        const dd = (await dedupRes.json()) as EntityDedupLogsResponse;
        setDedupLogs(dd.logs || []);
      }
      setErrorMsg('');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to load Entity Recognition Lab.');
    } finally {
      setLoading(false);
    }
  }, [q, categoryFilter, signalFilter, statusFilter, reasonFilter, sharedOnly, needsReviewOnly]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleBatchRecognize = async (force: boolean) => {
    if (busyBatch) return;
    setBusyBatch(true);
    setErrorMsg('');
    setNoticeMsg('');
    try {
      const res = await fetch('/api/entity-lab/recognize-pending', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: force ? 'all' : 'pending', force }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMsg(data.error || `Entity recognition batch failed (HTTP ${res.status}).`);
        return;
      }
      setNoticeMsg(
        `Scanned ${data.scanned ?? 0} source(s): ${data.completed ?? 0} completed, ${data.partial ?? 0} partial, ${data.no_entities ?? 0} no entities, ${data.cached ?? 0} cached.`
      );
      await loadData();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to run entity recognition.');
    } finally {
      setBusyBatch(false);
    }
  };

  const handleSingleRecognize = async (sourceId: number, force = true) => {
    if (busySourceIds.has(sourceId)) return;
    setBusySourceIds((prev) => new Set(prev).add(sourceId));
    setErrorMsg('');
    setNoticeMsg('');
    try {
      const res = await fetch(`/api/entity-lab/${sourceId}/recognize`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ force }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMsg(data.error || `Entity recognition failed for source #${sourceId}.`);
        return;
      }
      const entCount = data.item?.entity_count ?? 0;
      const collapsed = data.item?.dedup_collapsed_count ?? 0;
      setNoticeMsg(
        data.cached
          ? `Source #${sourceId} matched input hash cache (${entCount} canonical entities).`
          : `Source #${sourceId} recognized ${entCount} entities (collapsed ${collapsed} duplicate mentions).`
      );
      setSelectedSourceId(sourceId);
      await loadData();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Entity recognition request failed.');
    } finally {
      setBusySourceIds((prev) => {
        const next = new Set(prev);
        next.delete(sourceId);
        return next;
      });
    }
  };

  const handleUpdateVerification = async (ce: CanonicalEntityRecord, status: EntityVerificationStatus) => {
    if (updatingEntityId === ce.id) return;
    setUpdatingEntityId(ce.id);
    setErrorMsg('');
    try {
      const res = await fetch(`/api/entity-lab/canonical/${ce.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ verification_status: status }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMsg(data.error || 'Could not update entity verification status.');
        return;
      }
      setNoticeMsg(`Updated "${ce.canonical_name}" status to ${status.replace('_', ' ')}.`);
      await loadData();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Entity status update failed.');
    } finally {
      setUpdatingEntityId(null);
    }
  };

  const handleMergeCanonical = async (sourceEntity: CanonicalEntityRecord) => {
    const targetId = mergeTargetMap[sourceEntity.id];
    if (!targetId || targetId === sourceEntity.id || mergingId === sourceEntity.id) return;
    const targetEntity = canonicalEntities.find((c) => c.id === targetId);
    setMergingId(sourceEntity.id);
    setErrorMsg('');
    setNoticeMsg('');
    try {
      const res = await fetch('/api/entity-lab/canonical/merge', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          source_entity_id: sourceEntity.id,
          target_entity_id: targetId,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMsg(data.error || 'Merge failed.');
        return;
      }
      setNoticeMsg(
        `Merged "${sourceEntity.canonical_name}" into "${targetEntity?.canonical_name || `#${targetId}`}".`
      );
      await loadData();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Canonical merge request failed.');
    } finally {
      setMergingId(null);
    }
  };

  const toggleExpandCanonical = (id: number) => {
    setExpandedCanonicalIds((prev) => {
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

  const hasFilters = Boolean(q.trim() || categoryFilter || signalFilter || statusFilter || reasonFilter || sharedOnly || needsReviewOnly);

  const clearFilters = () => {
    setQ('');
    setCategoryFilter('');
    setSignalFilter('');
    setStatusFilter('');
    setReasonFilter('');
    setSharedOnly(false);
    setNeedsReviewOnly(false);
  };

  return (
    <div className="mx-auto max-w-6xl space-y-5 px-3 py-5 sm:px-4 sm:py-6">
      {/* Stage 2B Header */}
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-[#332f29] pb-5">
        <div>
          <div className="flex items-center gap-2 text-xs font-medium text-[#e87a3d]">
            <Network className="h-4 w-4" />
            <span>Stage 2B · Entity Recognition Lab</span>
          </div>
          <h1 className="mt-1 text-xl font-bold tracking-tight text-[#f4f1ec] sm:text-2xl">
            Entity Recognition, Normalization &amp; Deduplication
          </h1>
          <p className="mt-1 max-w-2xl text-xs text-[#b9b2a7] sm:text-sm">
            Extracts, normalizes, and deduplicates people, organizations, technologies, products, locations, and
            standards across every capture signal using local offline{' '}
            <span className="font-mono text-[#f4f1ec]">{diagnostics?.ner_model || 'Xenova/bert-base-NER'}</span> and
            deterministic rules—zero paid or external APIs.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={busyBatch}
            onClick={() => void handleBatchRecognize(false)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#e87a3d] px-3.5 py-2 text-xs font-semibold text-[#151412] transition hover:bg-[#f08b53] disabled:opacity-50"
          >
            {busyBatch ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
            Run Pending ({summary.sources_pending})
          </button>
          <button
            type="button"
            disabled={busyBatch}
            onClick={() => void handleBatchRecognize(true)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#332f29] bg-[#1d1b18] px-3 py-2 text-xs font-medium text-[#f4f1ec] transition hover:border-[#e87a3d]/60 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${busyBatch ? 'animate-spin' : ''}`} />
            Re-run All
          </button>
          <button
            type="button"
            onClick={() => void loadData()}
            className="inline-flex items-center justify-center rounded-lg border border-[#332f29] bg-[#1d1b18] p-2 text-[#b9b2a7] transition hover:border-[#e87a3d]/60 hover:text-[#f4f1ec]"
            title="Reload entity lab data"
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
            {summary.sources_recognized}
            <span className="text-xs font-normal text-[#847d73]">/{summary.sources_total}</span>
          </div>
          <div className="mt-0.5 text-[10px] text-[#b9b2a7]">{summary.sources_pending} pending</div>
        </div>
        <div className="rounded-xl border border-[#332f29] bg-[#1d1b18] p-3">
          <div className="text-[11px] text-[#847d73]">Canonical Entities</div>
          <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-[#e87a3d]">
            {summary.canonical_total}
          </div>
          <div className="mt-0.5 text-[10px] text-[#b9b2a7]">
            {summary.total_source_entities} source links
          </div>
        </div>
        <div className="rounded-xl border border-[#332f29] bg-[#1d1b18] p-3">
          <div className="text-[11px] text-[#847d73]">Multi-Source Shared</div>
          <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-[#4ea876]">
            {summary.multi_source_canonical}
          </div>
          <div className="mt-0.5 text-[10px] text-[#b9b2a7]">Cross-source unified</div>
        </div>
        <div className="rounded-xl border border-[#332f29] bg-[#1d1b18] p-3">
          <div className="text-[11px] text-[#847d73]">Raw Mentions</div>
          <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-[#f4f1ec]">
            {summary.total_raw_mentions}
          </div>
          <div className="mt-0.5 text-[10px] text-[#b9b2a7]">Across all signals</div>
        </div>
        <div className="rounded-xl border border-[#332f29] bg-[#1d1b18] p-3">
          <div className="text-[11px] text-[#847d73]">Collapsed by Dedup</div>
          <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-[#d9a043]">
            {summary.total_dedup_collapsed}
          </div>
          <div className="mt-0.5 text-[10px] text-[#b9b2a7]">
            {summary.total_dedup_actions} log events · {summary.merged_canonical} merged
          </div>
        </div>
        <div className="rounded-xl border border-[#332f29] bg-[#1d1b18] p-3">
          <div className="text-[11px] text-[#847d73]">Local BERT NER</div>
          <div
            className={`mt-1 font-mono text-sm font-semibold ${
              diagnostics?.ner_cached ? 'text-[#4ea876]' : 'text-[#d9a043]'
            }`}
          >
            {diagnostics?.ner_cached ? 'Offline ONNX' : 'Rules Only'}
          </div>
          <div className="mt-1 truncate font-mono text-[10px] text-[#847d73]">
            {diagnostics?.external_apis_used === false ? 'No external APIs' : 'Checking...'}
          </div>
        </div>
      </div>

      {/* Category Distribution Bar */}
      {summary.by_category.length > 0 && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 rounded-xl border border-[#332f29] bg-[#1d1b18] px-3.5 py-2.5 text-xs">
          <span className="text-[11px] font-medium uppercase tracking-wider text-[#847d73]">
            By Category:
          </span>
          {summary.by_category.map((c) => {
            const cat = c.name as EntityLabCategory;
            const active = categoryFilter === c.name;
            return (
              <button
                key={c.name}
                type="button"
                onClick={() => setCategoryFilter(active ? '' : c.name)}
                className={`inline-flex items-center gap-1.5 font-mono transition ${
                  active ? 'underline decoration-[#e87a3d] underline-offset-4' : 'hover:opacity-80'
                }`}
              >
                <span className={CATEGORY_ACCENT[cat] || 'text-[#f4f1ec]'}>
                  {CATEGORY_PLURAL[cat] || c.name}
                </span>
                <span className="tabular-nums text-[#847d73]">{c.count}</span>
              </button>
            );
          })}
        </div>
      )}

      {/* Mode Switcher & Search / Filter Controls */}
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex w-full flex-wrap items-center gap-1 rounded-lg border border-[#332f29] bg-[#1d1b18] p-1 sm:w-fit sm:flex-nowrap">
            {(
              [
                ['canonical', `Canonical Entities (${canonicalEntities.length})`],
                ['sources', `By Source (${runs.length})`],
                ['dedup', `Dedup Log (${dedupLogs.length})`],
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
                placeholder="Search entities, aliases, sources..."
                className="w-full rounded-lg border border-[#332f29] bg-[#1d1b18] py-1.5 pl-8 pr-3 text-xs text-[#f4f1ec] placeholder-[#847d73] focus:border-[#e87a3d] focus:outline-none"
              />
            </div>

            {viewMode !== 'dedup' && viewMode !== 'queue' && (
              <>
                <select
                  aria-label="Filter by category"
                  value={categoryFilter}
                  onChange={(e) => setCategoryFilter(e.target.value)}
                  className="rounded-lg border border-[#332f29] bg-[#1d1b18] px-2.5 py-1.5 text-xs text-[#f4f1ec] focus:border-[#e87a3d] focus:outline-none"
                >
                  <option value="">All Categories</option>
                  {(Object.keys(CATEGORY_PLURAL) as EntityLabCategory[]).map((cat) => (
                    <option key={cat} value={cat}>
                      {CATEGORY_PLURAL[cat]}
                    </option>
                  ))}
                </select>
                <select
                  aria-label="Filter by signal"
                  value={signalFilter}
                  onChange={(e) => setSignalFilter(e.target.value)}
                  className="rounded-lg border border-[#332f29] bg-[#1d1b18] px-2.5 py-1.5 text-xs text-[#f4f1ec] focus:border-[#e87a3d] focus:outline-none"
                >
                  <option value="">All Signals</option>
                  {summary.by_signal.map((s) => (
                    <option key={s.name} value={s.name}>
                      {SIGNAL_LABELS[s.name] || s.name} ({s.count})
                    </option>
                  ))}
                </select>
              </>
            )}

            {viewMode === 'canonical' && (
              <>
                <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[#332f29] bg-[#1d1b18] px-2.5 py-1.5 text-xs text-[#b9b2a7] hover:text-[#f4f1ec]">
                  <input
                    type="checkbox"
                    checked={sharedOnly}
                    onChange={(e) => setSharedOnly(e.target.checked)}
                    className="accent-[#e87a3d]"
                  />
                  <span>Shared ({summary.multi_source_canonical})</span>
                </label>
                <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[#332f29] bg-[#1d1b18] px-2.5 py-1.5 text-xs text-[#b9b2a7] hover:text-[#f4f1ec]">
                  <input
                    type="checkbox"
                    checked={needsReviewOnly}
                    onChange={(e) => setNeedsReviewOnly(e.target.checked)}
                    className="accent-[#e87a3d]"
                  />
                  <span>Needs review</span>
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
                <option value="no_entities">No Entities</option>
                <option value="failed">Failed</option>
              </select>
            )}

            {viewMode === 'dedup' && (
              <select
                aria-label="Filter by deduplication reason"
                value={reasonFilter}
                onChange={(e) => setReasonFilter(e.target.value)}
                className="rounded-lg border border-[#332f29] bg-[#1d1b18] px-2.5 py-1.5 text-xs text-[#f4f1ec] focus:border-[#e87a3d] focus:outline-none"
              >
                <option value="">All Normalization Reasons</option>
                {Object.entries(DEDUP_REASON_LABELS).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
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
          Loading Entity Recognition Lab...
        </div>
      ) : viewMode === 'canonical' ? (
        canonicalEntities.length === 0 ? (
          <div className="rounded-xl border border-[#332f29] bg-[#1d1b18] p-8 text-center">
            <p className="text-sm font-medium text-[#f4f1ec]">No canonical entities match the current filter.</p>
            <p className="mt-1 text-xs text-[#847d73]">
              {summary.sources_recognized === 0
                ? 'Run pending entity recognition to discover, normalize, and deduplicate entities across your sources.'
                : 'Try clearing filters or running entity recognition on newly captured sources.'}
            </p>
            <div className="mt-4 flex justify-center gap-2">
              {summary.sources_pending > 0 && (
                <button
                  type="button"
                  onClick={() => void handleBatchRecognize(false)}
                  className="rounded-lg bg-[#e87a3d] px-3.5 py-2 text-xs font-semibold text-[#151412]"
                >
                  Run Pending Sources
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
              {canonicalEntities.map((ce) => {
                const isExpanded = expandedCanonicalIds.has(ce.id);
                const extUrl = safeHttpUrl(ce.canonical_url);
                const catClass = CATEGORY_ACCENT[ce.category] || 'text-[#b9b2a7]';
                const mergeCandidates = canonicalEntities.filter((other) => other.id !== ce.id);
                const selectedMergeTarget = mergeTargetMap[ce.id] ?? '';

                return (
                  <div key={ce.id} className="p-3.5 transition hover:bg-[#24211d]/40">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-baseline gap-2">
                          <button
                            type="button"
                            onClick={() => toggleExpandCanonical(ce.id)}
                            className="text-left text-sm font-semibold text-[#f4f1ec] hover:text-[#e87a3d]"
                          >
                            {ce.canonical_name}
                          </button>
                          <span className={`font-mono text-[11px] font-medium ${catClass}`}>
                            {CATEGORY_LABELS[ce.category] || ce.category}
                          </span>
                          {ce.subcategory && (
                            <span className="font-mono text-[11px] text-[#847d73]">
                              · {ce.subcategory.replace(/_/g, ' ')}
                            </span>
                          )}
                          <span
                            className={`font-mono text-[11px] ${
                              STATUS_TEXT_CLASS[ce.verification_status] || 'text-[#847d73]'
                            }`}
                          >
                            · {ce.verification_status.replace(/_/g, ' ')}
                          </span>
                        </div>

                        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[#b9b2a7]">
                          <span className="font-mono tabular-nums text-[#f4f1ec]">
                            {ce.source_count} source{ce.source_count === 1 ? '' : 's'}
                          </span>
                          <span className="font-mono tabular-nums text-[#847d73]">
                            {ce.total_mentions} mention{ce.total_mentions === 1 ? '' : 's'}
                          </span>
                          <span className="font-mono tabular-nums text-[#847d73]">
                            {formatConf(ce.confidence)} conf
                          </span>
                          {ce.aliases.length > 0 && (
                            <span className="truncate text-[#847d73]">
                              Aliases: <span className="text-[#b9b2a7]">{ce.aliases.slice(0, 5).join(', ')}</span>
                              {ce.aliases.length > 5 ? ` +${ce.aliases.length - 5}` : ''}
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
                            <span>{ce.domain || 'Link'}</span>
                          </a>
                        )}
                        <button
                          type="button"
                          disabled={updatingEntityId === ce.id}
                          onClick={() =>
                            void handleUpdateVerification(
                              ce,
                              ce.verification_status === 'verified' ? 'needs_review' : 'verified'
                            )
                          }
                          className="inline-flex items-center gap-1 rounded border border-[#332f29] bg-[#151412] px-2 py-1 text-[11px] text-[#b9b2a7] hover:border-[#4ea876]/60 hover:text-[#4ea876] disabled:opacity-50"
                        >
                          <ShieldCheck className="h-3 w-3" />
                          <span>{ce.verification_status === 'verified' ? 'Flag Review' : 'Verify'}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => toggleExpandCanonical(ce.id)}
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
                              Canonical Key &amp; Form
                            </div>
                            <div className="mt-1 break-all font-mono text-[11px] text-[#f4f1ec]">
                              {ce.canonical_key}
                            </div>
                            <div className="mt-0.5 font-mono text-[11px] text-[#847d73]">
                              norm: {ce.normalized_form}
                            </div>
                          </div>
                          <div className="rounded-lg border border-[#332f29] bg-[#151412] p-2.5">
                            <div className="text-[10px] uppercase tracking-wider text-[#847d73]">
                              All Aliases / Surface Forms
                            </div>
                            <div className="mt-1 font-mono text-[11px] text-[#b9b2a7]">
                              {ce.aliases.length > 0 ? ce.aliases.join(' · ') : ce.canonical_name}
                            </div>
                          </div>
                          <div className="rounded-lg border border-[#332f29] bg-[#151412] p-2.5">
                            <div className="text-[10px] uppercase tracking-wider text-[#847d73]">
                              Signals &amp; Methods
                            </div>
                            <div className="mt-1 text-[11px] text-[#b9b2a7]">
                              {ce.signals.map((s) => SIGNAL_LABELS[s] || s).join(', ') || '—'}
                            </div>
                            <div className="mt-0.5 font-mono text-[10px] text-[#847d73]">
                              {ce.methods.map((m) => METHOD_LABELS[m] || m).join(', ') || '—'}
                            </div>
                          </div>
                        </div>

                        {/* Cross-source evidence */}
                        {ce.sources && ce.sources.length > 0 && (
                          <div className="space-y-1.5">
                            <div className="text-[10px] uppercase tracking-wider text-[#847d73]">
                              Linked Sources ({ce.sources.length})
                            </div>
                            {ce.sources.map((src) => (
                              <div
                                key={`${ce.id}-${src.source_id}`}
                                className="rounded-lg border border-[#332f29] bg-[#151412] p-2.5"
                              >
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <div className="flex items-center gap-2">
                                    <span className="font-mono text-[11px] text-[#e87a3d]">
                                      #{src.source_id}
                                    </span>
                                    <span className="font-medium text-[#f4f1ec]">
                                      {src.capture_title || `${src.platform} ${src.source_type}`}
                                    </span>
                                    <span className="font-mono text-[11px] text-[#847d73]">
                                      {src.mention_count}x · {formatConf(src.confidence)}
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
                                    {src.evidence.slice(0, 2).map((ev, idx) => (
                                      <div key={idx} className="flex items-start gap-2">
                                        <span className="shrink-0 font-mono text-[10px] text-[#847d73]">
                                          [{SIGNAL_LABELS[ev.signal] || ev.signal}
                                          {formatTimeMs(ev.at_ms) ? ` @ ${formatTimeMs(ev.at_ms)}` : ''}]
                                        </span>
                                        <span className="line-clamp-2 text-[#b9b2a7]">{ev.excerpt}</span>
                                      </div>
                                    ))}
                                  </div>
                                )}
                              </div>
                            ))}
                          </div>
                        )}

                        {/* Manual Deduplication Merge Bar */}
                        {mergeCandidates.length > 0 && (
                          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-[#332f29] bg-[#151412] p-2.5">
                            <GitMerge className="h-3.5 w-3.5 text-[#e87a3d]" />
                            <span className="text-[11px] text-[#b9b2a7]">Manual Dedup Merge into:</span>
                            <select
                              aria-label={`Merge ${ce.canonical_name} into canonical entity`}
                              value={selectedMergeTarget}
                              onChange={(e) =>
                                setMergeTargetMap((prev) => ({
                                  ...prev,
                                  [ce.id]: Number(e.target.value),
                                }))
                              }
                              className="min-w-[180px] flex-1 rounded border border-[#332f29] bg-[#1d1b18] px-2 py-1 text-xs text-[#f4f1ec] focus:border-[#e87a3d] focus:outline-none sm:max-w-xs"
                            >
                              <option value="">Select target canonical entity...</option>
                              {mergeCandidates.map((cand) => (
                                <option key={cand.id} value={cand.id}>
                                  {cand.canonical_name} ({CATEGORY_LABELS[cand.category]})
                                </option>
                              ))}
                            </select>
                            <button
                              type="button"
                              disabled={!selectedMergeTarget || mergingId === ce.id}
                              onClick={() => void handleMergeCanonical(ce)}
                              className="rounded border border-[#e87a3d]/50 bg-[#e87a3d]/15 px-2.5 py-1 text-[11px] font-medium text-[#e87a3d] transition hover:bg-[#e87a3d] hover:text-[#151412] disabled:opacity-40"
                            >
                              {mergingId === ce.id ? 'Merging...' : 'Merge Duplicate'}
                            </button>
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
            <p className="text-sm font-medium text-[#f4f1ec]">No source recognition runs yet.</p>
            <p className="mt-1 text-xs text-[#847d73]">
              Click Run Pending above or open Sources Queue to run entity recognition on individual captures.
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
                          {run.entity_count}
                        </div>
                        <div className="text-[10px] text-[#847d73]">
                          {run.dedup_collapsed_count > 0 ? `-${run.dedup_collapsed_count} dup` : 'entities'}
                        </div>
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
                        onClick={() => void handleSingleRecognize(selectedRun.source_id, true)}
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
                        ['entities', `Recognized (${selectedRun.entities.length})`],
                        ['dedup', `Dedup Actions (${selectedRun.dedup_logs.length})`],
                        ['provenance', 'Run Telemetry'],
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

                  {inspectorTab === 'entities' ? (
                    selectedRun.entities.length === 0 ? (
                      <div className="py-8 text-center text-xs text-[#847d73]">
                        No entities recognized in this source (e.g. blocked or empty text payload).
                      </div>
                    ) : (
                      <div className="mt-3 space-y-2.5">
                        {selectedRun.entities.map((ent) => (
                          <div
                            key={ent.id}
                            className="rounded-lg border border-[#332f29] bg-[#151412] p-3 text-xs"
                          >
                            <div className="flex flex-wrap items-baseline justify-between gap-2">
                              <div className="flex flex-wrap items-baseline gap-2">
                                <span className="text-sm font-semibold text-[#f4f1ec]">
                                  {ent.canonical_name}
                                </span>
                                <span className={`font-mono text-[11px] ${CATEGORY_ACCENT[ent.category]}`}>
                                  {CATEGORY_LABELS[ent.category]}
                                </span>
                                {ent.subcategory && (
                                  <span className="font-mono text-[11px] text-[#847d73]">
                                    · {ent.subcategory.replace(/_/g, ' ')}
                                  </span>
                                )}
                              </div>
                              <div className="flex items-center gap-2 font-mono text-[11px]">
                                <span className="tabular-nums text-[#b9b2a7]">
                                  {ent.mention_count}x
                                </span>
                                <span className="tabular-nums text-[#4ea876]">
                                  {formatConf(ent.confidence)}
                                </span>
                              </div>
                            </div>

                            {ent.surface_forms.length > 0 && (
                              <div className="mt-1 text-[11px] text-[#847d73]">
                                Surface forms:{' '}
                                <span className="font-mono text-[#b9b2a7]">
                                  {ent.surface_forms.join(', ')}
                                </span>
                              </div>
                            )}

                            <div className="mt-1 flex flex-wrap items-center gap-2 font-mono text-[10px] text-[#847d73]">
                              <span>
                                Signals: {ent.signals.map((s) => SIGNAL_LABELS[s] || s).join(', ')}
                              </span>
                              <span>·</span>
                              <span>
                                Method: {METHOD_LABELS[ent.primary_method] || ent.primary_method}
                              </span>
                            </div>

                            {ent.evidence.length > 0 && (
                              <div className="mt-2 space-y-1 border-t border-[#332f29] pt-2 text-[11px] text-[#b9b2a7]">
                                {ent.evidence.slice(0, 3).map((ev, i) => (
                                  <div key={i} className="flex items-start gap-2">
                                    <span className="shrink-0 font-mono text-[10px] text-[#847d73]">
                                      [{SIGNAL_LABELS[ev.signal] || ev.signal}
                                      {formatTimeMs(ev.at_ms) ? ` @ ${formatTimeMs(ev.at_ms)}` : ''}]
                                    </span>
                                    <span className="line-clamp-2">{ev.excerpt}</span>
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    )
                  ) : inspectorTab === 'dedup' ? (
                    selectedRun.dedup_logs.length === 0 ? (
                      <div className="py-8 text-center text-xs text-[#847d73]">
                        No duplicate mentions or alias collapses recorded for this source.
                      </div>
                    ) : (
                      <div className="mt-3 divide-y divide-[#332f29] rounded-lg border border-[#332f29] bg-[#151412]">
                        {selectedRun.dedup_logs.map((dl) => (
                          <div key={dl.id} className="flex flex-wrap items-center justify-between gap-2 p-2.5 text-xs">
                            <div className="min-w-0">
                              <span className="font-mono text-[#847d73]">"{dl.merged_surface_form}"</span>
                              <span className="mx-1.5 text-[#847d73]">→</span>
                              <span className="font-semibold text-[#f4f1ec]">{dl.canonical_name}</span>
                            </div>
                            <div className="flex items-center gap-2 font-mono text-[11px] text-[#d9a043]">
                              <span>{DEDUP_REASON_LABELS[dl.reason] || dl.reason}</span>
                              <span className="text-[#847d73]">· {SIGNAL_LABELS[dl.signal] || dl.signal}</span>
                            </div>
                          </div>
                        ))}
                      </div>
                    )
                  ) : (
                    <div className="mt-3 grid grid-cols-1 gap-2.5 text-xs sm:grid-cols-2">
                      <div className="rounded-lg border border-[#332f29] bg-[#151412] p-3">
                        <div className="text-[10px] uppercase tracking-wider text-[#847d73]">Model &amp; Cache</div>
                        <div className="mt-1 font-mono text-[#f4f1ec]">
                          NER Used: {selectedRun.ner_used ? selectedRun.ner_model : 'Deterministic only'}
                        </div>
                        <div className="mt-0.5 font-mono text-[11px] text-[#847d73]">
                          Input Hash: {selectedRun.input_hash || '—'}
                        </div>
                        <div className="mt-0.5 font-mono text-[11px] text-[#847d73]">
                          Attempts: {selectedRun.attempt_count} · {formatMs(selectedRun.processing_ms)}
                        </div>
                      </div>
                      <div className="rounded-lg border border-[#332f29] bg-[#151412] p-3">
                        <div className="text-[10px] uppercase tracking-wider text-[#847d73]">Mention Accounting</div>
                        <div className="mt-1 font-mono text-[#f4f1ec]">
                          Raw Mentions: {selectedRun.raw_mentions_count}
                        </div>
                        <div className="mt-0.5 font-mono text-[#4ea876]">
                          Unique Entities: {selectedRun.entity_count}
                        </div>
                        <div className="mt-0.5 font-mono text-[#d9a043]">
                          Collapsed Duplicates: {selectedRun.dedup_collapsed_count}
                        </div>
                      </div>
                      <div className="rounded-lg border border-[#332f29] bg-[#151412] p-3 sm:col-span-2">
                        <div className="text-[10px] uppercase tracking-wider text-[#847d73]">Timestamps</div>
                        <div className="mt-1 font-mono text-[11px] text-[#b9b2a7]">
                          Recognized: {formatTs(selectedRun.recognized_at)} · Checked: {formatTs(selectedRun.last_checked_at)}
                        </div>
                        {selectedRun.warnings.length > 0 && (
                          <div className="mt-1.5 text-[11px] text-[#d9a043]">
                            Warnings: {selectedRun.warnings.join(' · ')}
                          </div>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        )
      ) : viewMode === 'dedup' ? (
        dedupLogs.length === 0 ? (
          <div className="rounded-xl border border-[#332f29] bg-[#1d1b18] p-8 text-center text-xs text-[#847d73]">
            No normalization or deduplication events recorded yet.
          </div>
        ) : (
          <div className="overflow-x-auto rounded-xl border border-[#332f29] bg-[#1d1b18]">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-[#332f29] text-[11px] uppercase tracking-wider text-[#847d73]">
                  <th className="px-3.5 py-2.5 font-medium">Surface Form</th>
                  <th className="px-3.5 py-2.5 font-medium">Canonical Entity</th>
                  <th className="px-3.5 py-2.5 font-medium">Rule / Action</th>
                  <th className="px-3.5 py-2.5 font-medium">Signal</th>
                  <th className="px-3.5 py-2.5 font-medium">Source</th>
                  <th className="px-3.5 py-2.5 font-medium">Time</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#332f29]">
                {dedupLogs.map((dl) => (
                  <tr key={dl.id} className="hover:bg-[#24211d]/50">
                    <td className="px-3.5 py-2.5 font-mono text-[#b9b2a7]">"{dl.merged_surface_form}"</td>
                    <td className="px-3.5 py-2.5 font-semibold text-[#f4f1ec]">{dl.canonical_name}</td>
                    <td className="px-3.5 py-2.5 font-mono text-[11px] text-[#d9a043]">
                      {DEDUP_REASON_LABELS[dl.reason] || dl.reason}
                    </td>
                    <td className="px-3.5 py-2.5 text-[#b9b2a7]">
                      {SIGNAL_LABELS[dl.signal] || dl.signal}
                    </td>
                    <td className="px-3.5 py-2.5 font-mono text-[11px] text-[#847d73]">
                      {dl.source_id ? `#${dl.source_id} ${dl.capture_title || dl.platform || ''}` : 'Global curation'}
                    </td>
                    <td className="px-3.5 py-2.5 font-mono text-[11px] text-[#847d73]">
                      {formatTs(dl.created_at)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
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
                  <th className="px-3.5 py-2.5 font-medium">Available Signals</th>
                  <th className="px-3.5 py-2.5 font-medium">Status</th>
                  <th className="px-3.5 py-2.5 font-medium">Entities</th>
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
                      <td className={`px-3.5 py-2.5 font-mono ${STATUS_TEXT_CLASS[item.status] || ''}`}>
                        {item.status.replace('_', ' ')}
                      </td>
                      <td className="px-3.5 py-2.5 font-mono tabular-nums text-[#f4f1ec]">
                        {item.entity_count}
                      </td>
                      <td className="px-3.5 py-2.5 font-mono text-[11px] text-[#847d73]">
                        {formatTs(item.recognized_at)}
                      </td>
                      <td className="px-3.5 py-2.5 text-right">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleSingleRecognize(sid, true)}
                          className="inline-flex items-center gap-1 rounded border border-[#332f29] bg-[#151412] px-2.5 py-1 text-[11px] font-medium text-[#f4f1ec] hover:border-[#e87a3d] disabled:opacity-50"
                        >
                          {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : <Play className="h-3 w-3" />}
                          {item.status === 'pending' ? 'Recognize' : 'Re-run'}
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
