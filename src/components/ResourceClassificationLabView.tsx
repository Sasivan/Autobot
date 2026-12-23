import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  ExternalLink,
  Loader2,
  Pencil,
  Play,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldCheck,
  Tags,
  X,
} from 'lucide-react';
import type {
  ClassificationDiagnostics,
  ClassificationLabEligibleItem,
  ClassificationLabListResponse,
  ClassificationMethod,
  ClassificationReviewStatus,
  ClassifiedResourcesListResponse,
  ResourceClassificationRecord,
  ResourceClassificationRunRecord,
  ResourceClassificationSummary,
  UnifiedResourceType,
} from '../types';

interface Props {
  onOpenReel: (shortcode: string) => void;
  onOpenCapture: () => void;
}

type LabViewMode = 'catalog' | 'sources' | 'queue';
type InspectorTab = 'classified' | 'telemetry';

const RESOURCE_TYPE_LABELS: Record<UnifiedResourceType, string> = {
  repository: 'Repository',
  documentation: 'Documentation',
  specification: 'Specification',
  framework: 'Framework',
  library_package: 'Library / Package',
  tool_cli: 'Tool / CLI',
  ai_model_platform: 'AI Model Platform',
  database_storage: 'Database / Storage',
  website: 'Website',
  article_post: 'Article / Post',
  research_paper: 'Research Paper',
  organization: 'Organization',
  person: 'Person / Creator',
  community: 'Community',
  media_creative: 'Media & Creative',
  architecture_pattern: 'Architecture Pattern',
};

const METHOD_LABELS: Record<ClassificationMethod, string> = {
  hybrid_rules_plus_bge: 'Hybrid (Rules + Local BGE)',
  deterministic_plus_tldts: 'Deterministic + tldts PSL',
  semantic_bge_fallback: 'Local BGE Semantic Match',
  manual_override: 'Manual Override',
};

const LAYER_LABELS: Record<string, string> = {
  domain_tldts: 'tldts PSL Domain',
  url_path: 'URL Path Cue',
  nlp_cues: 'compromise NLP Cue',
  prior_discovery: 'Stage 2A/2C Prior',
  entity_context: 'Lexical & Entity Context',
  semantic_bge: 'Local BGE Embedding',
};

const REVIEW_TEXT_CLASS: Record<ClassificationReviewStatus, string> = {
  verified: 'text-[#4ea876]',
  overridden: 'text-[#67b2d9]',
  auto_classified: 'text-[#d9a043]',
};

const STATUS_TEXT_CLASS: Record<string, string> = {
  completed: 'text-[#4ea876]',
  partial: 'text-[#d9a043]',
  no_resources: 'text-[#b9b2a7]',
  pending: 'text-[#847d73]',
  failed: 'text-[#d45a4f]',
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

const EMPTY_SUMMARY: ResourceClassificationSummary = {
  sources_total: 0,
  sources_classified: 0,
  sources_pending: 0,
  completed_count: 0,
  partial_count: 0,
  no_resources_count: 0,
  failed_count: 0,
  total_classified: 0,
  explicit_classified: 0,
  implicit_classified: 0,
  total_source_links: 0,
  avg_confidence: 0,
  verified_count: 0,
  overridden_count: 0,
  auto_classified_count: 0,
  by_origin: [],
  by_type: [],
  by_category: [],
  by_subcategory: [],
  by_method: [],
};

export const ResourceClassificationLabView: React.FC<Props> = ({ onOpenReel, onOpenCapture }) => {
  const [viewMode, setViewMode] = useState<LabViewMode>('catalog');
  const [runs, setRuns] = useState<ResourceClassificationRunRecord[]>([]);
  const [eligible, setEligible] = useState<ClassificationLabEligibleItem[]>([]);
  const [resources, setResources] = useState<ResourceClassificationRecord[]>([]);
  const [summary, setSummary] = useState<ResourceClassificationSummary>(EMPTY_SUMMARY);
  const [diagnostics, setDiagnostics] = useState<ClassificationDiagnostics | null>(null);

  const [loading, setLoading] = useState(true);
  const [busyBatch, setBusyBatch] = useState(false);
  const [busySourceIds, setBusySourceIds] = useState<Set<number>>(() => new Set());
  const [updatingId, setUpdatingId] = useState<number | null>(null);
  const [expandedIds, setExpandedIds] = useState<Set<number>>(() => new Set());
  const [showDependencies, setShowDependencies] = useState(false);

  // Inline override editor state
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editType, setEditType] = useState<UnifiedResourceType>('documentation');
  const [editCategory, setEditCategory] = useState('');
  const [editSubcategory, setEditSubcategory] = useState('');
  const [editNote, setEditNote] = useState('');

  const [errorMsg, setErrorMsg] = useState('');
  const [noticeMsg, setNoticeMsg] = useState('');

  // Filters
  const [q, setQ] = useState('');
  const [originFilter, setOriginFilter] = useState('');
  const [typeFilter, setTypeFilter] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [reviewFilter, setReviewFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');

  // Selected source run (By Source mode)
  const [selectedSourceId, setSelectedSourceId] = useState<number | null>(null);
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>('classified');

  const loadData = useCallback(async () => {
    try {
      const runParams = new URLSearchParams();
      if (q.trim()) runParams.set('q', q.trim());
      if (originFilter) runParams.set('origin_kind', originFilter);
      if (typeFilter) runParams.set('resource_type', typeFilter);
      if (categoryFilter) runParams.set('category', categoryFilter);
      if (statusFilter) runParams.set('status', statusFilter);

      const resParams = new URLSearchParams();
      if (q.trim()) resParams.set('q', q.trim());
      if (originFilter) resParams.set('origin_kind', originFilter);
      if (typeFilter) resParams.set('resource_type', typeFilter);
      if (categoryFilter) resParams.set('category', categoryFilter);
      if (reviewFilter) resParams.set('review_status', reviewFilter);

      const [labRes, eligRes, listRes] = await Promise.all([
        fetch(`/api/classification-lab?${runParams.toString()}`),
        fetch('/api/classification-lab/eligible'),
        fetch(`/api/classification-lab/resources?${resParams.toString()}`),
      ]);

      if (labRes.ok) {
        const data = (await labRes.json()) as ClassificationLabListResponse;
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
      if (listRes.ok) {
        const ld = (await listRes.json()) as ClassifiedResourcesListResponse;
        setResources(ld.resources || []);
      }
      setErrorMsg('');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to load Resource Classification Lab.');
    } finally {
      setLoading(false);
    }
  }, [q, originFilter, typeFilter, categoryFilter, reviewFilter, statusFilter]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleBatchClassify = async (force: boolean) => {
    if (busyBatch) return;
    setBusyBatch(true);
    setErrorMsg('');
    setNoticeMsg('');
    try {
      const res = await fetch('/api/classification-lab/classify-pending', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: force ? 'all' : 'pending', force }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMsg(data.error || `Resource classification batch failed (HTTP ${res.status}).`);
        return;
      }
      setNoticeMsg(
        `Scanned ${data.scanned ?? 0} source(s): ${data.completed ?? 0} classified, ${data.no_resources ?? 0} empty, ${data.cached ?? 0} cached, ${data.failed ?? 0} failed.`,
      );
      await loadData();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Batch classification failed.');
    } finally {
      setBusyBatch(false);
    }
  };

  const handleClassifyOne = async (sourceId: number, force = true) => {
    if (busySourceIds.has(sourceId)) return;
    setBusySourceIds((prev) => new Set(prev).add(sourceId));
    setErrorMsg('');
    setNoticeMsg('');
    try {
      const res = await fetch(`/api/classification-lab/${sourceId}/classify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ force }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMsg(data.error || `Classification failed (HTTP ${res.status}).`);
        return;
      }
      const count = data.item?.total_classified ?? 0;
      setNoticeMsg(
        data.cached
          ? `Source #${sourceId} matched input hash cache (${count} classified resources).`
          : `Source #${sourceId} classified ${count} unified resources (${data.item?.status ?? 'done'}).`,
      );
      setSelectedSourceId(sourceId);
      await loadData();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Classification failed.');
    } finally {
      setBusySourceIds((prev) => {
        const next = new Set(prev);
        next.delete(sourceId);
        return next;
      });
    }
  };

  const handleReviewAction = async (
    item: ResourceClassificationRecord,
    action: 'verify' | 'reset' | 'override',
    overridePayload?: { resource_type: UnifiedResourceType; category: string; subcategory: string; note: string },
  ) => {
    if (updatingId === item.id) return;
    setUpdatingId(item.id);
    setErrorMsg('');
    try {
      const res = await fetch(`/api/classification-lab/resources/${item.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action,
          ...(overridePayload || {}),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMsg(data.error || 'Failed to update classification.');
        return;
      }
      if (action === 'override') {
        setEditingId(null);
      }
      setNoticeMsg(`"${item.display_name}" updated (${action}).`);
      await loadData();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to update classification.');
    } finally {
      setUpdatingId(null);
    }
  };

  const beginOverride = (item: ResourceClassificationRecord) => {
    setEditingId(item.id);
    setEditType(item.resource_type);
    setEditCategory(item.category);
    setEditSubcategory(item.subcategory);
    setEditNote(item.override_note || '');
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
    [runs, selectedSourceId],
  );

  const hasFilters = Boolean(q || originFilter || typeFilter || categoryFilter || reviewFilter || statusFilter);

  const clearFilters = () => {
    setQ('');
    setOriginFilter('');
    setTypeFilter('');
    setCategoryFilter('');
    setReviewFilter('');
    setStatusFilter('');
  };

  return (
    <div className="mx-auto max-w-6xl space-y-5 px-3 py-5 sm:px-4 sm:py-6">
      {/* Stage 2D Header */}
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-[#332f29] pb-5">
        <div>
          <div className="flex items-center gap-2 text-xs font-medium text-[#e87a3d]">
            <Tags className="h-4 w-4" />
            <span>Stage 2D · Resource Classification Lab</span>
          </div>
          <h1 className="mt-1 text-xl font-bold tracking-tight text-[#f4f1ec] sm:text-2xl">
            Unified Explicit &amp; Implicit Resource Classification
          </h1>
          <p className="mt-1 max-w-2xl text-xs text-[#b9b2a7] sm:text-sm">
            Classifies both Stage 2A explicit resources and Stage 2C implicit resources into unified types,
            categories, and subcategories with calibrated confidence scores and explainable evidence—using local rules,
            domain parsing, NLP cues, and offline neural embeddings.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={busyBatch}
            onClick={() => void handleBatchClassify(false)}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-[#e87a3d] px-3.5 py-2 text-xs font-semibold text-[#151412] transition hover:bg-[#f08b53] disabled:opacity-50"
          >
            {busyBatch ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
            Classify Pending ({summary.sources_pending})
          </button>
          <button
            type="button"
            disabled={busyBatch}
            onClick={() => void handleBatchClassify(true)}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-[#332f29] bg-[#1d1b18] px-3 py-2 text-xs font-medium text-[#f4f1ec] transition hover:border-[#e87a3d]/60 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${busyBatch ? 'animate-spin' : ''}`} />
            Re-run All
          </button>
          <button
            type="button"
            onClick={() => setShowDependencies((v) => !v)}
            className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-medium transition ${
              showDependencies
                ? 'border-[#e87a3d] bg-[#e87a3d]/10 text-[#e87a3d]'
                : 'border-[#332f29] bg-[#1d1b18] text-[#b9b2a7] hover:border-[#e87a3d]/60 hover:text-[#f4f1ec]'
            }`}
          >
            <ShieldCheck className="h-3.5 w-3.5" />
            Local Stack
          </button>
          <button
            type="button"
            onClick={() => void loadData()}
            className="inline-flex items-center justify-center rounded-lg border border-[#332f29] bg-[#1d1b18] p-2 text-[#b9b2a7] transition hover:border-[#e87a3d]/60 hover:text-[#f4f1ec]"
            title="Refresh classification lab data"
          >
            <RefreshCw className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Collapsible Adopted Dependencies & Local Models Manifest */}
      {showDependencies && diagnostics && (
        <div className="rounded-xl border border-[#332f29] bg-[#1d1b18] p-4 text-xs">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-[#332f29] pb-2.5">
            <div>
              <h2 className="font-semibold text-[#f4f1ec]">Local Classification Engine &amp; Open-Source Dependencies</h2>
              <p className="mt-0.5 text-[11px] text-[#847d73]">
                {diagnostics.engine} · External APIs: {diagnostics.external_apis_used ? 'Enabled' : 'None (100% Local)'}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowDependencies(false)}
              className="rounded p-1 text-[#847d73] hover:text-[#f4f1ec]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            {diagnostics.adopted_dependencies.map((dep) => (
              <div key={dep.name} className="rounded-lg border border-[#332f29] bg-[#151412] p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono font-semibold text-[#f4f1ec]">{dep.name}</span>
                  <span className="font-mono text-[11px] text-[#4ea876]">
                    {dep.license} · {dep.version}
                  </span>
                </div>
                <p className="mt-1 text-[11px] text-[#b9b2a7]">{dep.purpose}</p>
                <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[10px] text-[#847d73]">
                  <span>{dep.offline_capable ? 'Offline capable' : 'Online'}</span>
                  <span aria-hidden="true">·</span>
                  <span>{dep.cached_locally ? 'Cached locally' : 'Fallback only'}</span>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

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
          <div className="text-[11px] text-[#847d73]">Sources Classified</div>
          <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-[#f4f1ec]">
            {summary.sources_classified}
            <span className="text-xs font-normal text-[#847d73]">/{summary.sources_total}</span>
          </div>
          <div className="mt-0.5 text-[10px] text-[#b9b2a7]">{summary.sources_pending} pending</div>
        </div>
        <div className="rounded-xl border border-[#332f29] bg-[#1d1b18] p-3">
          <div className="text-[11px] text-[#847d73]">Unified Classified</div>
          <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-[#e87a3d]">
            {summary.total_classified}
          </div>
          <div className="mt-0.5 font-mono text-[10px] tabular-nums text-[#b9b2a7]">
            {summary.explicit_classified} explicit · {summary.implicit_classified} implicit
          </div>
        </div>
        <div className="rounded-xl border border-[#332f29] bg-[#1d1b18] p-3">
          <div className="text-[11px] text-[#847d73]">Avg Confidence</div>
          <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-[#4ea876]">
            {formatPct(summary.avg_confidence)}
          </div>
          <div className="mt-0.5 text-[10px] text-[#b9b2a7]">{summary.total_source_links} source links</div>
        </div>
        <div className="rounded-xl border border-[#332f29] bg-[#1d1b18] p-3">
          <div className="text-[11px] text-[#847d73]">Categories Active</div>
          <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-[#f4f1ec]">
            {summary.by_category.length}
          </div>
          <div className="mt-0.5 font-mono text-[10px] tabular-nums text-[#b9b2a7]">
            {summary.by_subcategory.length} subcategories
          </div>
        </div>
        <div className="rounded-xl border border-[#332f29] bg-[#1d1b18] p-3">
          <div className="text-[11px] text-[#847d73]">Review Status</div>
          <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-[#4ea876]">
            {summary.verified_count}
          </div>
          <div className="mt-0.5 font-mono text-[10px] tabular-nums text-[#b9b2a7]">
            {summary.overridden_count} overridden · {summary.auto_classified_count} auto
          </div>
        </div>
        <div className="rounded-xl border border-[#332f29] bg-[#1d1b18] p-3">
          <div className="text-[11px] text-[#847d73]">Local Model</div>
          <div className="mt-1 font-mono text-sm font-semibold text-[#4ea876]">
            {diagnostics?.embed_cached ? 'BGE-Small ONNX' : 'Rules + NLP'}
          </div>
          <div className="mt-1 truncate font-mono text-[10px] text-[#847d73]">
            tldts · compromise · offline
          </div>
        </div>
      </div>

      {/* Category Distribution Bar */}
      {summary.by_category.length > 0 && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 rounded-xl border border-[#332f29] bg-[#1d1b18] px-3.5 py-2.5 text-xs">
          <span className="text-[11px] font-medium uppercase tracking-wider text-[#847d73]">
            Categories:
          </span>
          {summary.by_category.map((cat) => {
            const active = categoryFilter === cat.name;
            return (
              <button
                key={cat.name}
                type="button"
                onClick={() => setCategoryFilter(active ? '' : cat.name)}
                className={`inline-flex items-center gap-1.5 font-mono transition ${
                  active ? 'text-[#e87a3d] underline decoration-[#e87a3d] underline-offset-4' : 'text-[#f4f1ec] hover:text-[#e87a3d]'
                }`}
              >
                <span>{cat.name}</span>
                <span className="tabular-nums text-[#847d73]">{cat.count}</span>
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
                ['catalog', `Unified Catalog (${resources.length})`],
                ['sources', `By Source (${runs.length})`],
                ['queue', `Sources Queue (${eligible.length})`],
              ] as [LabViewMode, string][]
            ).map(([mode, label]) => (
              <button
                key={mode}
                type="button"
                onClick={() => setViewMode(mode)}
                className={`whitespace-nowrap shrink-0 rounded-md px-2.5 py-1.5 text-xs font-medium transition sm:px-3 ${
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
                placeholder="Search resources, categories, domains..."
                className="w-full rounded-lg border border-[#332f29] bg-[#1d1b18] py-1.5 pl-8 pr-3 text-xs text-[#f4f1ec] placeholder-[#847d73] focus:border-[#e87a3d] focus:outline-none"
              />
            </div>

            {viewMode !== 'queue' && (
              <>
                <select
                  aria-label="Filter by origin"
                  value={originFilter}
                  onChange={(e) => setOriginFilter(e.target.value)}
                  className="rounded-lg border border-[#332f29] bg-[#1d1b18] px-2.5 py-1.5 text-xs text-[#f4f1ec] focus:border-[#e87a3d] focus:outline-none"
                >
                  <option value="">All Origins (2A + 2C)</option>
                  <option value="explicit">Explicit (Stage 2A)</option>
                  <option value="implicit">Implicit (Stage 2C)</option>
                </select>
                <select
                  aria-label="Filter by resource type"
                  value={typeFilter}
                  onChange={(e) => setTypeFilter(e.target.value)}
                  className="rounded-lg border border-[#332f29] bg-[#1d1b18] px-2.5 py-1.5 text-xs text-[#f4f1ec] focus:border-[#e87a3d] focus:outline-none"
                >
                  <option value="">All Resource Types</option>
                  {summary.by_type.map((rt) => (
                    <option key={rt.name} value={rt.name}>
                      {RESOURCE_TYPE_LABELS[rt.name as UnifiedResourceType] || rt.name} ({rt.count})
                    </option>
                  ))}
                </select>
              </>
            )}

            {viewMode === 'catalog' && (
              <select
                aria-label="Filter by review status"
                value={reviewFilter}
                onChange={(e) => setReviewFilter(e.target.value)}
                className="rounded-lg border border-[#332f29] bg-[#1d1b18] px-2.5 py-1.5 text-xs text-[#f4f1ec] focus:border-[#e87a3d] focus:outline-none"
              >
                <option value="">All Review States</option>
                <option value="auto_classified">Auto-Classified</option>
                <option value="verified">Verified</option>
                <option value="overridden">Overridden</option>
              </select>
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
                <option value="no_resources">No Resources</option>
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
          Loading Resource Classification Lab...
        </div>
      ) : viewMode === 'catalog' ? (
        resources.length === 0 ? (
          <div className="rounded-xl border border-[#332f29] bg-[#1d1b18] p-10 text-center">
            <Tags className="mx-auto h-7 w-7 text-[#847d73]" />
            <h2 className="mt-3 text-sm font-semibold text-[#f4f1ec]">
              No classified resources match these filters
            </h2>
            <p className="mt-1 text-xs text-[#847d73]">
              Click Classify Pending above or reset your filters to view unified Stage 2A &amp; 2C classifications.
            </p>
            {summary.sources_pending > 0 && (
              <button
                type="button"
                onClick={() => void handleBatchClassify(false)}
                className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-[#e87a3d] px-4 py-2 text-xs font-semibold text-[#151412] hover:bg-[#f08b53]"
              >
                <Play className="h-3.5 w-3.5" />
                Classify Pending ({summary.sources_pending})
              </button>
            )}
          </div>
        ) : (
          <div className="space-y-2.5">
            {resources.map((item) => {
              const safeUrl = safeHttpUrl(item.canonical_url);
              const isExpanded = expandedIds.has(item.id);
              const isEditing = editingId === item.id;
              const isUpdating = updatingId === item.id;

              return (
                <div
                  key={item.id}
                  className="min-w-0 rounded-xl border border-[#332f29] bg-[#1d1b18] p-3.5 transition hover:border-[#464038]"
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 flex-1 basis-full sm:basis-0">
                      <div className="flex min-w-0 flex-wrap items-center gap-2">
                        <h3 className="min-w-0 max-w-full text-sm font-semibold text-[#f4f1ec] [overflow-wrap:anywhere]">
                          {item.display_name}
                        </h3>
                        {safeUrl && (
                          <a
                            href={safeUrl}
                            target="_blank"
                            rel="noreferrer noopener"
                            className="inline-flex max-w-full items-center gap-1 text-[11px] text-[#b9b2a7] hover:text-[#e87a3d]"
                          >
                            <ExternalLink className="h-3 w-3 shrink-0" />
                            <span className="truncate">{item.domain || 'Open'}</span>
                          </a>
                        )}
                      </div>

                      {/* Clean unboxed typographic taxonomy + provenance line */}
                      <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-[#b9b2a7]">
                        <span className={item.origin_kind === 'explicit' ? 'font-medium text-[#67b2d9]' : 'font-medium text-[#e87a3d]'}>
                          {item.origin_kind === 'explicit' ? 'Stage 2A Explicit' : 'Stage 2C Implicit'}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="font-medium text-[#f4f1ec]">
                          {RESOURCE_TYPE_LABELS[item.resource_type] || item.resource_type}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>{item.category}</span>
                        <span aria-hidden="true">/</span>
                        <span className="text-[#f4f1ec]">{item.subcategory}</span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums text-[#4ea876]">
                          {formatPct(item.confidence)} confidence
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className={REVIEW_TEXT_CLASS[item.review_status]}>
                          {item.review_status === 'verified'
                            ? 'Verified'
                            : item.review_status === 'overridden'
                              ? 'Overridden'
                              : 'Auto-classified'}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums text-[#847d73]">
                          {item.source_count} source{item.source_count === 1 ? '' : 's'}
                        </span>
                      </div>
                    </div>

                    {/* Row Controls */}
                    <div className="flex flex-wrap items-center gap-1.5">
                      {item.review_status !== 'verified' && (
                        <button
                          type="button"
                          disabled={isUpdating}
                          onClick={() => void handleReviewAction(item, 'verify')}
                          className="inline-flex items-center gap-1 rounded-lg border border-[#4ea876]/40 bg-[#4ea876]/10 px-2.5 py-1 text-[11px] font-medium text-[#4ea876] hover:bg-[#4ea876]/20 disabled:opacity-50"
                        >
                          <Check className="h-3 w-3" />
                          <span>Verify</span>
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={isUpdating}
                        onClick={() => (isEditing ? setEditingId(null) : beginOverride(item))}
                        className="inline-flex items-center gap-1 rounded-lg border border-[#332f29] bg-[#151412] px-2.5 py-1 text-[11px] text-[#b9b2a7] hover:border-[#67b2d9]/60 hover:text-[#f4f1ec] disabled:opacity-50"
                      >
                        <Pencil className="h-3 w-3" />
                        <span>{isEditing ? 'Cancel' : 'Override'}</span>
                      </button>
                      {item.review_status !== 'auto_classified' && (
                        <button
                          type="button"
                          disabled={isUpdating}
                          onClick={() => void handleReviewAction(item, 'reset')}
                          className="inline-flex items-center gap-1 rounded-lg border border-[#332f29] bg-[#151412] px-2.5 py-1 text-[11px] text-[#b9b2a7] hover:border-[#e87a3d]/60 hover:text-[#f4f1ec] disabled:opacity-50"
                        >
                          <RotateCcw className="h-3 w-3" />
                          <span>Reset</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => toggleExpand(item.id)}
                        className="rounded-lg border border-[#332f29] bg-[#151412] px-2.5 py-1 text-[11px] font-medium text-[#f4f1ec] hover:border-[#e87a3d]/60"
                      >
                        {isExpanded ? 'Hide Evidence' : 'Explain'}
                      </button>
                    </div>
                  </div>

                  {/* Inline Manual Override Form */}
                  {isEditing && (
                    <div className="mt-3 grid grid-cols-1 gap-2 border-t border-[#332f29] pt-3 sm:grid-cols-4">
                      <div>
                        <label className="mb-1 block text-[10px] font-medium text-[#847d73]">Resource Type</label>
                        <select
                          value={editType}
                          onChange={(e) => setEditType(e.target.value as UnifiedResourceType)}
                          className="w-full rounded-lg border border-[#332f29] bg-[#151412] px-2 py-1.5 text-xs text-[#f4f1ec] focus:border-[#e87a3d] focus:outline-none"
                        >
                          {(Object.keys(RESOURCE_TYPE_LABELS) as UnifiedResourceType[]).map((rt) => (
                            <option key={rt} value={rt}>
                              {RESOURCE_TYPE_LABELS[rt]}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="mb-1 block text-[10px] font-medium text-[#847d73]">Category</label>
                        <input
                          type="text"
                          value={editCategory}
                          onChange={(e) => setEditCategory(e.target.value)}
                          className="w-full rounded-lg border border-[#332f29] bg-[#151412] px-2.5 py-1.5 text-xs text-[#f4f1ec] focus:border-[#e87a3d] focus:outline-none"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-[10px] font-medium text-[#847d73]">Subcategory</label>
                        <input
                          type="text"
                          value={editSubcategory}
                          onChange={(e) => setEditSubcategory(e.target.value)}
                          className="w-full rounded-lg border border-[#332f29] bg-[#151412] px-2.5 py-1.5 text-xs text-[#f4f1ec] focus:border-[#e87a3d] focus:outline-none"
                        />
                      </div>
                      <div className="flex items-end gap-2">
                        <input
                          type="text"
                          value={editNote}
                          onChange={(e) => setEditNote(e.target.value)}
                          placeholder="Override note (optional)"
                          className="min-w-0 flex-1 rounded-lg border border-[#332f29] bg-[#151412] px-2.5 py-1.5 text-xs text-[#f4f1ec] placeholder-[#847d73] focus:border-[#e87a3d] focus:outline-none"
                        />
                        <button
                          type="button"
                          disabled={isUpdating}
                          onClick={() =>
                            void handleReviewAction(item, 'override', {
                              resource_type: editType,
                              category: editCategory.trim() || item.category,
                              subcategory: editSubcategory.trim() || item.subcategory,
                              note: editNote.trim(),
                            })
                          }
                          className="shrink-0 rounded-lg bg-[#e87a3d] px-3 py-1.5 text-xs font-semibold text-[#151412] hover:bg-[#f08b53] disabled:opacity-50"
                        >
                          Save
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Expanded Explainability Panel */}
                  {isExpanded && (
                    <div className="mt-3 space-y-3 border-t border-[#332f29] pt-3 text-xs">
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-[#b9b2a7]">
                        <span>
                          Method:{' '}
                          <span className="font-mono text-[#f4f1ec]">
                            {METHOD_LABELS[item.classification_method] || item.classification_method}
                          </span>
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>
                          Deterministic Score:{' '}
                          <span className="font-mono tabular-nums text-[#f4f1ec]">
                            {formatPct(item.deterministic_score)}
                          </span>
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>
                          Local BGE Semantic Score:{' '}
                          <span className="font-mono tabular-nums text-[#4ea876]">
                            {formatPct(item.semantic_score)}
                          </span>
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>
                          Prior Stage Type:{' '}
                          <span className="font-mono text-[#f4f1ec]">{item.prior_type}</span>
                        </span>
                      </div>

                      {item.override_note && (
                        <div className="text-[11px] text-[#67b2d9]">
                          Manual override note: {item.override_note}
                          {item.auto_category !== item.category || item.auto_subcategory !== item.subcategory
                            ? ` (Auto was: ${item.auto_category} / ${item.auto_subcategory})`
                            : ''}
                        </div>
                      )}

                      {/* Evidence Breakdown */}
                      <div>
                        <div className="mb-1.5 text-[11px] font-medium uppercase tracking-wider text-[#847d73]">
                          Explainable Classification Evidence
                        </div>
                        <div className="divide-y divide-[#332f29] rounded-lg border border-[#332f29] bg-[#151412]">
                          {item.evidence.length === 0 ? (
                            <div className="px-3 py-2 text-[11px] text-[#847d73]">
                              Classified via baseline prior metadata.
                            </div>
                          ) : (
                            item.evidence.map((ev, eIdx) => (
                              <div key={eIdx} className="flex flex-wrap items-start justify-between gap-2 px-3 py-2 text-[11px]">
                                <div className="min-w-0 flex-1">
                                  <div className="flex flex-wrap items-center gap-2">
                                    <span className="font-mono font-medium text-[#e87a3d]">
                                      {LAYER_LABELS[ev.signal_layer] || ev.signal_layer}
                                    </span>
                                    <span aria-hidden="true">·</span>
                                    <span className="font-mono text-[#f4f1ec]">{ev.feature}</span>
                                  </div>
                                  <div className="mt-0.5 text-[#b9b2a7]">{ev.explanation}</div>
                                </div>
                                <div className="shrink-0 font-mono tabular-nums text-[#4ea876]">
                                  +{ev.weight.toFixed(2)}
                                </div>
                              </div>
                            ))
                          )}
                        </div>
                      </div>

                      {/* Runner-up Categories & Linked Sources */}
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        {item.alternatives.length > 0 && (
                          <div>
                            <div className="mb-1 text-[11px] font-medium uppercase tracking-wider text-[#847d73]">
                              Runner-up Candidates
                            </div>
                            <div className="space-y-1 rounded-lg border border-[#332f29] bg-[#151412] p-2.5 text-[11px]">
                              {item.alternatives.map((alt, aIdx) => (
                                <div key={aIdx} className="flex items-center justify-between gap-2">
                                  <span className="truncate text-[#b9b2a7]">
                                    {alt.category} / {alt.subcategory}
                                  </span>
                                  <span className="shrink-0 font-mono tabular-nums text-[#847d73]">
                                    {formatPct(alt.score)}
                                  </span>
                                </div>
                              ))}
                            </div>
                          </div>
                        )}

                        {item.sources && item.sources.length > 0 && (
                          <div>
                            <div className="mb-1 text-[11px] font-medium uppercase tracking-wider text-[#847d73]">
                              Linked Capture Sources ({item.sources.length})
                            </div>
                            <div className="space-y-1 rounded-lg border border-[#332f29] bg-[#151412] p-2.5 text-[11px]">
                              {item.sources.map((src, sIdx) => (
                                <div key={sIdx} className="flex items-center justify-between gap-2">
                                  <span className="truncate text-[#f4f1ec]">
                                    #{src.source_id} · {src.platform} · {src.capture_title || src.source_type}
                                  </span>
                                  {src.linked_shortcode && (
                                    <button
                                      type="button"
                                      onClick={() => onOpenReel(src.linked_shortcode!)}
                                      className="shrink-0 text-[#e87a3d] hover:underline"
                                    >
                                      Open Reel
                                    </button>
                                  )}
                                </div>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )
      ) : viewMode === 'sources' ? (
        runs.length === 0 ? (
          <div className="rounded-xl border border-[#332f29] bg-[#1d1b18] p-10 text-center text-xs text-[#847d73]">
            No classification runs found for the active filters.
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
            {/* Left Source List */}
            <div className="space-y-2 lg:col-span-5">
              {runs.map((run) => {
                const isSelected = selectedRun?.source_id === run.source_id;
                const isBusy = busySourceIds.has(run.source_id);
                return (
                  <button
                    key={run.source_id}
                    type="button"
                    onClick={() => setSelectedSourceId(run.source_id)}
                    className={`w-full rounded-xl border p-3 text-left transition ${
                      isSelected
                        ? 'border-[#e87a3d] bg-[#1d1b18]'
                        : 'border-[#332f29] bg-[#1d1b18] hover:border-[#4d463e]'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-xs font-semibold text-[#f4f1ec]">
                          {run.capture_title || run.capture_original_filename || run.original_input}
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-[#847d73]">
                          <span className="font-mono text-[#b9b2a7]">#{run.source_id}</span>
                          <span aria-hidden="true">·</span>
                          <span>{run.platform}</span>
                          <span aria-hidden="true">·</span>
                          <span className={STATUS_TEXT_CLASS[run.status] || 'text-[#b9b2a7]'}>
                            {run.status}
                          </span>
                        </div>
                      </div>
                      <div className="shrink-0 text-right font-mono text-xs tabular-nums">
                        <div className="font-semibold text-[#e87a3d]">{run.total_classified}</div>
                        <div className="text-[10px] text-[#847d73]">
                          {isBusy ? 'running...' : `${run.explicit_count}E · ${run.implicit_count}I`}
                        </div>
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>

            {/* Right Source Inspector */}
            <div className="lg:col-span-7">
              {selectedRun ? (
                <div className="rounded-xl border border-[#332f29] bg-[#1d1b18] p-4">
                  <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[#332f29] pb-3">
                    <div className="min-w-0 flex-1">
                      <div className="text-[11px] font-mono text-[#847d73]">
                        Source #{selectedRun.source_id} · {selectedRun.platform} · {selectedRun.source_type}
                      </div>
                      <h2 className="mt-0.5 truncate text-base font-bold text-[#f4f1ec]">
                        {selectedRun.capture_title || selectedRun.capture_original_filename || selectedRun.original_input}
                      </h2>
                    </div>
                    <div className="flex items-center gap-2">
                      {selectedRun.linked_shortcode && (
                        <button
                          type="button"
                          onClick={() => onOpenReel(selectedRun.linked_shortcode!)}
                          className="rounded-lg border border-[#332f29] bg-[#151412] px-2.5 py-1.5 text-xs text-[#b9b2a7] hover:border-[#e87a3d] hover:text-[#f4f1ec]"
                        >
                          Open Reel
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={busySourceIds.has(selectedRun.source_id)}
                        onClick={() => void handleClassifyOne(selectedRun.source_id, true)}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-[#e87a3d] px-3 py-1.5 text-xs font-semibold text-[#151412] hover:bg-[#f08b53] disabled:opacity-50"
                      >
                        {busySourceIds.has(selectedRun.source_id) ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <RefreshCw className="h-3.5 w-3.5" />
                        )}
                        Re-classify
                      </button>
                    </div>
                  </div>

                  {/* Inspector Tabs */}
                  <div className="mt-3 flex items-center gap-1 border-b border-[#332f29] pb-2">
                    {(
                      [
                        ['classified', `Classified Resources (${selectedRun.classifications.length})`],
                        ['telemetry', 'Run Telemetry'],
                      ] as [InspectorTab, string][]
                    ).map(([t, label]) => (
                      <button
                        key={t}
                        type="button"
                        onClick={() => setInspectorTab(t)}
                        className={`rounded-md px-3 py-1 text-xs font-medium transition ${
                          inspectorTab === t
                            ? 'bg-[#e87a3d]/15 text-[#e87a3d]'
                            : 'text-[#847d73] hover:text-[#f4f1ec]'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>

                  {inspectorTab === 'classified' ? (
                    selectedRun.classifications.length === 0 ? (
                      <div className="py-10 text-center text-xs text-[#847d73]">
                        No explicit or implicit resources attached to this source yet.
                      </div>
                    ) : (
                      <div className="mt-3 divide-y divide-[#332f29]">
                        {selectedRun.classifications.map((cls) => (
                          <div key={cls.id} className="py-2.5 text-xs">
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0 flex-1">
                                <div className="font-semibold text-[#f4f1ec]">{cls.display_name}</div>
                                <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[11px] text-[#b9b2a7]">
                                  <span className={cls.origin_kind === 'explicit' ? 'text-[#67b2d9]' : 'text-[#e87a3d]'}>
                                    {cls.origin_kind}
                                  </span>
                                  <span aria-hidden="true">·</span>
                                  <span>{RESOURCE_TYPE_LABELS[cls.resource_type] || cls.resource_type}</span>
                                  <span aria-hidden="true">·</span>
                                  <span>{cls.category} / {cls.subcategory}</span>
                                </div>
                              </div>
                              <div className="shrink-0 font-mono tabular-nums text-[#4ea876]">
                                {formatPct(cls.confidence)}
                              </div>
                            </div>
                          </div>
                        ))}
                      </div>
                    )
                  ) : (
                    <div className="mt-3 grid grid-cols-2 gap-2.5 text-xs sm:grid-cols-3">
                      <div className="rounded-lg border border-[#332f29] bg-[#151412] p-2.5">
                        <div className="text-[10px] text-[#847d73]">Status</div>
                        <div className={`mt-0.5 font-mono font-semibold ${STATUS_TEXT_CLASS[selectedRun.status] || ''}`}>
                          {selectedRun.status}
                        </div>
                      </div>
                      <div className="rounded-lg border border-[#332f29] bg-[#151412] p-2.5">
                        <div className="text-[10px] text-[#847d73]">Duration</div>
                        <div className="mt-0.5 font-mono tabular-nums text-[#f4f1ec]">
                          {formatMs(selectedRun.processing_ms)}
                        </div>
                      </div>
                      <div className="rounded-lg border border-[#332f29] bg-[#151412] p-2.5">
                        <div className="text-[10px] text-[#847d73]">Classified At</div>
                        <div className="mt-0.5 font-mono tabular-nums text-[#f4f1ec]">
                          {formatTs(selectedRun.classified_at)}
                        </div>
                      </div>
                      <div className="rounded-lg border border-[#332f29] bg-[#151412] p-2.5">
                        <div className="text-[10px] text-[#847d73]">Explicit / Implicit</div>
                        <div className="mt-0.5 font-mono tabular-nums text-[#f4f1ec]">
                          {selectedRun.explicit_count} / {selectedRun.implicit_count}
                        </div>
                      </div>
                      <div className="rounded-lg border border-[#332f29] bg-[#151412] p-2.5">
                        <div className="text-[10px] text-[#847d73]">Model Used</div>
                        <div className="mt-0.5 truncate font-mono text-[11px] text-[#4ea876]">
                          {selectedRun.model_used || 'Rules + NLP only'}
                        </div>
                      </div>
                      <div className="rounded-lg border border-[#332f29] bg-[#151412] p-2.5">
                        <div className="text-[10px] text-[#847d73]">Attempts</div>
                        <div className="mt-0.5 font-mono tabular-nums text-[#f4f1ec]">
                          {selectedRun.attempt_count}
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              ) : null}
            </div>
          </div>
        )
      ) : eligible.length === 0 ? (
        <div className="rounded-xl border border-[#332f29] bg-[#1d1b18] p-10 text-center">
          <p className="text-xs text-[#847d73]">No captured sources available yet.</p>
          <button
            type="button"
            onClick={onOpenCapture}
            className="mt-3 rounded-lg bg-[#e87a3d] px-4 py-2 text-xs font-semibold text-[#151412]"
          >
            Go to Capture
          </button>
        </div>
      ) : (
        <div className="divide-y divide-[#332f29] rounded-xl border border-[#332f29] bg-[#1d1b18]">
          {eligible.map((row) => {
            const isBusy = busySourceIds.has(row.source.id);
            return (
              <div
                key={row.source.id}
                className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-xs"
              >
                <div className="min-w-0 flex-1">
                  <div className="truncate font-semibold text-[#f4f1ec]">
                    {row.source.capture_title || row.source.capture_original_filename || row.source.original_input}
                  </div>
                  <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[11px] text-[#847d73]">
                    <span className="font-mono text-[#b9b2a7]">#{row.source.id}</span>
                    <span aria-hidden="true">·</span>
                    <span>{row.source.platform}</span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums text-[#b9b2a7]">
                      {row.explicit_count} explicit · {row.implicit_count} implicit
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className={STATUS_TEXT_CLASS[row.status] || 'text-[#847d73]'}>
                      {row.status} ({row.total_classified} classified)
                    </span>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => void handleClassifyOne(row.source.id, true)}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-[#332f29] bg-[#151412] px-3 py-1.5 text-xs font-medium text-[#f4f1ec] hover:border-[#e87a3d] disabled:opacity-50"
                >
                  {isBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5 text-[#e87a3d]" />}
                  Classify
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
