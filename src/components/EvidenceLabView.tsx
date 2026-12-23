import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  ExternalLink,
  EyeOff,
  FileSearch,
  History,
  Layers,
  Loader2,
  MessageSquare,
  Pin,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldCheck,
  X,
} from 'lucide-react';
import type {
  EvidenceAuditLogRecord,
  EvidenceConflictRecord,
  EvidenceDiagnostics,
  EvidenceItemRecord,
  EvidenceLabResponse,
  EvidenceMappingRunRecord,
  EvidenceMappingSummary,
  EvidenceQualityFlag,
  EvidenceResourceDetailResponse,
  EvidenceStatus,
} from '../types';

interface Props {
  onOpenReel: (shortcode: string) => void;
  onOpenCapture: () => void;
}

type LabTab = 'evidence' | 'conflicts' | 'audit' | 'runs';

const EMPTY_SUMMARY: EvidenceMappingSummary = {
  total_evidence_count: 0,
  resources_covered: 0,
  resources_total: 0,
  coverage_rate: 0,
  verbatim_count: 0,
  corroborated_resources_count: 0,
  duplicates_collapsed: 0,
  missing_verbatim_count: 0,
  conflicts_detected: 0,
  unresolved_conflicts: 0,
  suppressed_count: 0,
  verified_count: 0,
  pinned_count: 0,
  by_stage: [],
  by_kind: [],
  by_quality: [],
};

const STAGE_LABELS: Record<string, string> = {
  stage_1c_metadata: '1C Metadata',
  stage_1d_media_asr: '1D Transcript',
  stage_1e_visual_ocr: '1E Visual OCR',
  stage_1f_web_content: '1F Web Article',
  stage_1g_repo_doc: '1G Repo / Doc',
  stage_1h_content_understanding: '1H Understanding',
  stage_2a_explicit: '2A Explicit',
  stage_2b_entity_mention: '2B Entity Mention',
  stage_2c_implicit: '2C Implicit',
};

const QUALITY_META: Record<EvidenceQualityFlag, { label: string; colorClass: string }> = {
  corroborated: { label: 'Corroborated', colorClass: 'text-[#4ea876]' },
  single_source: { label: 'Single Source', colorClass: 'text-[#67b2d9]' },
  weak_context: { label: 'Weak Context', colorClass: 'text-[#d9a043]' },
  missing_verbatim: { label: 'Missing Verbatim', colorClass: 'text-[#e05d5d]' },
  inferred_only: { label: 'Inferred Only', colorClass: 'text-[#b9b2a7]' },
};

const STATUS_META: Record<EvidenceStatus, { label: string; colorClass: string }> = {
  active: { label: 'Active', colorClass: 'text-[#f4f1ec]' },
  verified: { label: 'Verified', colorClass: 'text-[#4ea876]' },
  pinned: { label: 'Pinned', colorClass: 'text-[#e87a3d]' },
  suppressed: { label: 'Suppressed', colorClass: 'text-[#847d73]' },
  disputed: { label: 'Disputed', colorClass: 'text-[#e05d5d]' },
};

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

function stageLabel(stage: string): string {
  return STAGE_LABELS[stage] || stage;
}

export const EvidenceLabView: React.FC<Props> = ({ onOpenReel, onOpenCapture }) => {
  const [activeTab, setActiveTab] = useState<LabTab>('evidence');
  const [items, setItems] = useState<EvidenceItemRecord[]>([]);
  const [conflicts, setConflicts] = useState<EvidenceConflictRecord[]>([]);
  const [auditLogs, setAuditLogs] = useState<EvidenceAuditLogRecord[]>([]);
  const [runs, setRuns] = useState<EvidenceMappingRunRecord[]>([]);
  const [summary, setSummary] = useState<EvidenceMappingSummary>(EMPTY_SUMMARY);
  const [diagnostics, setDiagnostics] = useState<EvidenceDiagnostics | null>(null);

  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState('');
  const [noticeMsg, setNoticeMsg] = useState('');
  const [showDependencies, setShowDependencies] = useState(false);

  // Filters
  const [searchQuery, setSearchQuery] = useState('');
  const [stageFilter, setStageFilter] = useState('');
  const [kindFilter, setKindFilter] = useState('');
  const [qualityFilter, setQualityFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [conflictsOnly, setConflictsOnly] = useState(false);
  const [conflictStatusFilter, setConflictStatusFilter] = useState<'all' | 'pending' | 'resolved' | 'dismissed'>('all');
  const [visibleLimit, setVisibleLimit] = useState(60);

  // UI state
  const [expandedIds, setExpandedIds] = useState<Set<number>>(new Set());
  const [editingNoteId, setEditingNoteId] = useState<number | null>(null);
  const [noteDraft, setNoteDraft] = useState('');
  const [dossier, setDossier] = useState<EvidenceResourceDetailResponse | null>(null);
  const [dossierLoading, setDossierLoading] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    setErrorMsg('');
    try {
      const qs = new URLSearchParams();
      if (stageFilter) qs.set('stage_origin', stageFilter);
      if (kindFilter) qs.set('mention_kind', kindFilter);
      if (qualityFilter) qs.set('quality_flag', qualityFilter);
      if (statusFilter) qs.set('status', statusFilter);
      if (conflictsOnly) qs.set('conflicts_only', 'true');
      if (searchQuery.trim()) qs.set('q', searchQuery.trim());

      const res = await fetch(`/api/evidence-lab?${qs.toString()}`);
      const data = (await res.json()) as EvidenceLabResponse & { error?: string };
      if (!res.ok || !data.ok) {
        throw new Error(data.error || 'Failed to load evidence mapping data.');
      }
      setItems(data.items || []);
      setConflicts(data.conflicts || []);
      setAuditLogs(data.audit_logs || []);
      setRuns(data.runs || []);
      setSummary(data.summary || EMPTY_SUMMARY);
      setDiagnostics(data.diagnostics || null);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [stageFilter, kindFilter, qualityFilter, statusFilter, conflictsOnly, searchQuery]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleSync = async (force: boolean) => {
    setSyncing(true);
    setErrorMsg('');
    setNoticeMsg('');
    try {
      const res = await fetch('/api/evidence-lab/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ force, trigger: force ? 'force_rebuild' : 'manual' }),
      });
      const data = (await res.json()) as EvidenceLabResponse & { cached?: boolean; error?: string };
      if (!res.ok || !data.ok) {
        throw new Error(data.error || 'Evidence mapping sync failed.');
      }
      setNoticeMsg(
        data.cached
          ? `Cache hit: evidence map is already up to date (${data.summary?.total_evidence_count ?? 0} items across ${data.summary?.resources_covered ?? 0}/${data.summary?.resources_total ?? 0} resources).`
          : `Synced ${data.summary?.total_evidence_count ?? 0} evidence items covering ${data.summary?.resources_covered ?? 0}/${data.summary?.resources_total ?? 0} resources (${data.summary?.duplicates_collapsed ?? 0} duplicates collapsed, ${data.summary?.conflicts_detected ?? 0} conflicts).`
      );
      await loadData();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setSyncing(false);
    }
  };

  const handleUpdateStatus = async (evidenceId: number, status: EvidenceStatus, reason: string) => {
    setBusyId(`ev:${evidenceId}`);
    setErrorMsg('');
    try {
      const res = await fetch(`/api/evidence-lab/evidence/${evidenceId}/status`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status, reason }),
      });
      const data = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok || !data.ok) throw new Error(data.error || 'Failed to update evidence status.');
      setNoticeMsg(`Evidence #${evidenceId} marked as ${status}.`);
      await loadData();
      if (dossier && dossier.evidence.some((e) => e.id === evidenceId)) {
        await openDossier(dossier.resource.id);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleSaveNote = async (evidenceId: number) => {
    setBusyId(`note:${evidenceId}`);
    setErrorMsg('');
    try {
      const res = await fetch(`/api/evidence-lab/evidence/${evidenceId}/annotation`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ curator_note: noteDraft }),
      });
      const data = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok || !data.ok) throw new Error(data.error || 'Failed to save annotation.');
      setEditingNoteId(null);
      setNoteDraft('');
      setNoticeMsg(`Saved curator note on evidence #${evidenceId}.`);
      await loadData();
      if (dossier && dossier.evidence.some((e) => e.id === evidenceId)) {
        await openDossier(dossier.resource.id);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleConflictAction = async (
    conflictId: number,
    action: 'resolve' | 'dismiss' | 'reopen',
    resolutionChoice: string,
    note: string
  ) => {
    setBusyId(`conf:${conflictId}`);
    setErrorMsg('');
    try {
      const res = await fetch(`/api/evidence-lab/conflicts/${conflictId}/resolve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action,
          resolution_choice: resolutionChoice,
          resolution_note: note,
        }),
      });
      const data = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok || !data.ok) throw new Error(data.error || 'Failed to update conflict.');
      setNoticeMsg(`Conflict #${conflictId} ${action === 'reopen' ? 'reopened' : action === 'dismiss' ? 'dismissed' : 'resolved'}.`);
      await loadData();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const openDossier = async (registryId: number) => {
    setDossierLoading(true);
    setErrorMsg('');
    try {
      const res = await fetch(`/api/evidence-lab/resources/${registryId}`);
      const data = (await res.json()) as EvidenceResourceDetailResponse & { error?: string };
      if (!res.ok || !data.ok) throw new Error(data.error || 'Failed to load resource dossier.');
      setDossier(data);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setDossierLoading(false);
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

  const filteredConflicts = useMemo(() => {
    if (conflictStatusFilter === 'all') return conflicts;
    return conflicts.filter((c) => c.status === conflictStatusFilter);
  }, [conflicts, conflictStatusFilter]);

  const visibleItems = useMemo(() => items.slice(0, visibleLimit), [items, visibleLimit]);
  const entityMentionCount = useMemo(
    () => summary.by_stage.find((s) => s.name === 'stage_2b_entity_mention')?.count ?? 0,
    [summary.by_stage]
  );

  return (
    <div className="mx-auto w-full max-w-[1280px] min-w-0 px-3 py-5 sm:px-6 sm:py-7">
      {/* Header */}
      <div className="mb-5 flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <FileSearch className="h-5 w-5 shrink-0 text-[#e87a3d]" />
            <h1 className="text-xl font-semibold tracking-tight text-[#f4f1ec] sm:text-2xl">
              Evidence Mapping Lab
            </h1>
            <span className="font-mono text-[11px] uppercase tracking-wider text-[#847d73]">
              Stage 2F
            </span>
          </div>
          <p className="mt-1 max-w-2xl text-xs leading-relaxed text-[#b9b2a7] sm:text-sm">
            Trace every canonical resource back to originating captures, source locations, Stage 2B entity mentions, extraction provenance, supporting context, and cross-source corroboration. Offline deterministic mapping only.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setShowDependencies((v) => !v)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#332f29] bg-[#1d1b18] px-3 py-1.5 text-xs font-medium text-[#b9b2a7] transition hover:border-[#e87a3d]/60 hover:text-[#f4f1ec]"
          >
            <Layers className="h-3.5 w-3.5" />
            <span>Dependencies</span>
          </button>
          <button
            type="button"
            disabled={syncing}
            onClick={() => void handleSync(false)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#332f29] bg-[#1d1b18] px-3 py-1.5 text-xs font-medium text-[#f4f1ec] transition hover:border-[#e87a3d]/60 disabled:opacity-50"
          >
            {syncing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
            <span>Sync Evidence</span>
          </button>
          <button
            type="button"
            disabled={syncing}
            onClick={() => void handleSync(true)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#e87a3d] bg-[#e87a3d]/15 px-3 py-1.5 text-xs font-medium text-[#e87a3d] transition hover:bg-[#e87a3d]/25 disabled:opacity-50"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            <span>Force Rebuild</span>
          </button>
        </div>
      </div>

      {/* Banners */}
      {errorMsg && (
        <div className="mb-4 flex items-start justify-between gap-2 rounded-lg border border-[#e05d5d]/50 bg-[#e05d5d]/10 px-3 py-2 text-xs text-[#f4f1ec]">
          <div className="flex min-w-0 items-start gap-2">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#e05d5d]" />
            <span className="[overflow-wrap:anywhere]">{errorMsg}</span>
          </div>
          <button type="button" onClick={() => setErrorMsg('')} className="shrink-0 text-[#b9b2a7] hover:text-[#f4f1ec]">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
      {noticeMsg && (
        <div className="mb-4 flex items-start justify-between gap-2 rounded-lg border border-[#4ea876]/50 bg-[#4ea876]/10 px-3 py-2 text-xs text-[#f4f1ec]">
          <div className="flex min-w-0 items-start gap-2">
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[#4ea876]" />
            <span className="[overflow-wrap:anywhere]">{noticeMsg}</span>
          </div>
          <button type="button" onClick={() => setNoticeMsg('')} className="shrink-0 text-[#b9b2a7] hover:text-[#f4f1ec]">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Dependencies Drawer */}
      {showDependencies && diagnostics && (
        <section className="mb-5 rounded-xl border border-[#332f29] bg-[#1d1b18] p-4">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0">
              <h2 className="text-xs font-semibold uppercase tracking-wider text-[#f4f1ec]">
                Adopted Local & Open-Source Evidence Stack (100% Offline)
              </h2>
              <p className="mt-0.5 text-[11px] text-[#847d73]">
                {diagnostics.engine} · External APIs: {diagnostics.external_apis_used ? 'Enabled' : 'None'}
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
          <div className="mt-3 border-t border-[#332f29] pt-2.5 text-[11px] leading-relaxed text-[#847d73]">
            Strategies: {diagnostics.mapping_strategies.join(' · ')}
          </div>
        </section>
      )}

      {/* 6-Card KPI Strip */}
      <div className="mb-5 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <div className="rounded-xl border border-[#332f29] bg-[#1d1b18] p-3.5">
          <div className="text-[11px] text-[#847d73]">Mapped Evidence</div>
          <div className="mt-1 text-xl font-semibold tabular-nums text-[#f4f1ec]">
            {summary.total_evidence_count}
          </div>
          <div className="mt-0.5 font-mono text-[10px] tabular-nums text-[#847d73]">
            {summary.duplicates_collapsed ?? 0} dupes collapsed
          </div>
        </div>

        <div className="rounded-xl border border-[#332f29] bg-[#1d1b18] p-3.5">
          <div className="text-[11px] text-[#847d73]">Resource Coverage</div>
          <div className="mt-1 text-xl font-semibold tabular-nums text-[#4ea876]">
            {formatPct(summary.coverage_rate)}
          </div>
          <div className="mt-0.5 font-mono text-[10px] tabular-nums text-[#847d73]">
            {summary.resources_covered}/{summary.resources_total} canonical
          </div>
        </div>

        <div className="rounded-xl border border-[#332f29] bg-[#1d1b18] p-3.5">
          <div className="text-[11px] text-[#847d73]">Verbatim & Entity</div>
          <div className="mt-1 text-xl font-semibold tabular-nums text-[#67b2d9]">
            {summary.verbatim_count}
          </div>
          <div className="mt-0.5 font-mono text-[10px] tabular-nums text-[#847d73]">
            {entityMentionCount} entity mentions
          </div>
        </div>

        <div className="rounded-xl border border-[#332f29] bg-[#1d1b18] p-3.5">
          <div className="text-[11px] text-[#847d73]">Corroborated</div>
          <div className="mt-1 text-xl font-semibold tabular-nums text-[#e87a3d]">
            {summary.corroborated_resources_count}
          </div>
          <div className="mt-0.5 font-mono text-[10px] tabular-nums text-[#847d73]">
            multi-source resources
          </div>
        </div>

        <div className="rounded-xl border border-[#332f29] bg-[#1d1b18] p-3.5">
          <div className="text-[11px] text-[#847d73]">Conflicts</div>
          <div className="mt-1 text-xl font-semibold tabular-nums text-[#d9a043]">
            {summary.unresolved_conflicts}
          </div>
          <div className="mt-0.5 font-mono text-[10px] tabular-nums text-[#847d73]">
            of {summary.conflicts_detected} detected
          </div>
        </div>

        <div className="rounded-xl border border-[#332f29] bg-[#1d1b18] p-3.5">
          <div className="text-[11px] text-[#847d73]">Curated</div>
          <div className="mt-1 text-xl font-semibold tabular-nums text-[#f4f1ec]">
            {summary.verified_count + summary.pinned_count}
          </div>
          <div className="mt-0.5 font-mono text-[10px] tabular-nums text-[#847d73]">
            {summary.suppressed_count} suppressed · {summary.missing_verbatim_count ?? 0} missing
          </div>
        </div>
      </div>

      {/* Mode Tabs */}
      <div className="mb-4 flex flex-wrap items-center gap-2 border-b border-[#332f29] pb-2">
        {(
          [
            { id: 'evidence', label: `Evidence Explorer (${items.length})` },
            { id: 'conflicts', label: `Conflicts (${summary.unresolved_conflicts}/${summary.conflicts_detected})` },
            { id: 'audit', label: `Audit Log (${auditLogs.length})` },
            { id: 'runs', label: `Sync Runs (${runs.length})` },
          ] as { id: LabTab; label: string }[]
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setActiveTab(tab.id)}
            className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition ${
              activeTab === tab.id
                ? 'border-[#e87a3d] bg-[#e87a3d]/15 text-[#e87a3d]'
                : 'border-transparent bg-[#1d1b18] text-[#b9b2a7] hover:border-[#332f29] hover:text-[#f4f1ec]'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Tab 1: Evidence Explorer */}
      {activeTab === 'evidence' && (
        <div className="space-y-4">
          {/* Filter Bar */}
          <div className="flex flex-col gap-2.5 rounded-xl border border-[#332f29] bg-[#1d1b18] p-3 sm:flex-row sm:flex-wrap sm:items-center">
            <div className="relative min-w-0 flex-1 sm:min-w-[200px]">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#847d73]" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search resource, quote, context, location..."
                className="w-full rounded-lg border border-[#332f29] bg-[#151412] py-1.5 pl-8 pr-3 text-xs text-[#f4f1ec] placeholder-[#847d73] focus:border-[#e87a3d]/60 focus:outline-none"
              />
            </div>

            <select
              value={stageFilter}
              onChange={(e) => setStageFilter(e.target.value)}
              className="rounded-lg border border-[#332f29] bg-[#151412] px-2.5 py-1.5 text-xs text-[#f4f1ec] focus:border-[#e87a3d]/60 focus:outline-none"
            >
              <option value="">All Stages</option>
              {summary.by_stage.map((s) => (
                <option key={s.name} value={s.name}>
                  {stageLabel(s.name)} ({s.count})
                </option>
              ))}
            </select>

            <select
              value={qualityFilter}
              onChange={(e) => setQualityFilter(e.target.value)}
              className="rounded-lg border border-[#332f29] bg-[#151412] px-2.5 py-1.5 text-xs text-[#f4f1ec] focus:border-[#e87a3d]/60 focus:outline-none"
            >
              <option value="">All Quality</option>
              {summary.by_quality.map((q) => (
                <option key={q.name} value={q.name}>
                  {QUALITY_META[q.name as EvidenceQualityFlag]?.label || q.name} ({q.count})
                </option>
              ))}
            </select>

            <select
              value={kindFilter}
              onChange={(e) => setKindFilter(e.target.value)}
              className="rounded-lg border border-[#332f29] bg-[#151412] px-2.5 py-1.5 text-xs text-[#f4f1ec] focus:border-[#e87a3d]/60 focus:outline-none"
            >
              <option value="">All Kinds</option>
              {summary.by_kind.map((k) => (
                <option key={k.name} value={k.name}>
                  {k.name.replace(/_/g, ' ')} ({k.count})
                </option>
              ))}
            </select>

            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="rounded-lg border border-[#332f29] bg-[#151412] px-2.5 py-1.5 text-xs text-[#f4f1ec] focus:border-[#e87a3d]/60 focus:outline-none"
            >
              <option value="">All Statuses</option>
              <option value="active">Active</option>
              <option value="verified">Verified</option>
              <option value="pinned">Pinned</option>
              <option value="suppressed">Suppressed</option>
            </select>

            <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-[#b9b2a7]">
              <input
                type="checkbox"
                checked={conflictsOnly}
                onChange={(e) => setConflictsOnly(e.target.checked)}
                className="accent-[#e87a3d]"
              />
              <span>With Conflicts</span>
            </label>
          </div>

          {loading ? (
            <div className="flex items-center justify-center gap-2 rounded-xl border border-[#332f29] bg-[#1d1b18] py-12 text-xs text-[#847d73]">
              <Loader2 className="h-4 w-4 animate-spin text-[#e87a3d]" />
              <span>Loading mapped evidence…</span>
            </div>
          ) : items.length === 0 ? (
            <div className="rounded-xl border border-[#332f29] bg-[#1d1b18] p-8 text-center">
              <p className="text-sm text-[#f4f1ec]">No evidence items match the current filters.</p>
              <p className="mt-1 text-xs text-[#847d73]">
                Try clearing filters, or click Sync Evidence to build the Stage 2F evidence map.
              </p>
              <button
                type="button"
                onClick={onOpenCapture}
                className="mt-3 inline-flex items-center gap-1.5 rounded-lg border border-[#332f29] bg-[#151412] px-3 py-1.5 text-xs text-[#b9b2a7] hover:text-[#f4f1ec]"
              >
                <span>Open Capture</span>
              </button>
            </div>
          ) : (
            <div className="space-y-2.5">
              {visibleItems.map((ev) => {
                const isExpanded = expandedIds.has(ev.id);
                const qMeta = QUALITY_META[ev.quality_flag] || { label: ev.quality_flag, colorClass: 'text-[#b9b2a7]' };
                const sMeta = STATUS_META[ev.status] || { label: ev.status, colorClass: 'text-[#f4f1ec]' };
                const isBusy = busyId === `ev:${ev.id}` || busyId === `note:${ev.id}`;
                return (
                  <article
                    key={ev.id}
                    className={`overflow-hidden rounded-xl border bg-[#1d1b18] transition ${
                      ev.status === 'suppressed'
                        ? 'border-[#332f29]/60 opacity-65'
                        : ev.is_primary
                        ? 'border-[#e87a3d]/35'
                        : 'border-[#332f29]'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => toggleExpand(ev.id)}
                      className="flex w-full min-w-0 max-w-full items-start gap-2.5 px-3.5 py-3 text-left transition hover:bg-[#24211d]"
                    >
                      {isExpanded ? (
                        <ChevronDown className="mt-0.5 h-4 w-4 shrink-0 text-[#847d73]" />
                      ) : (
                        <ChevronRight className="mt-0.5 h-4 w-4 shrink-0 text-[#847d73]" />
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                          <span className="font-semibold text-[#f4f1ec] [overflow-wrap:anywhere]">
                            {ev.canonical_name || `Resource #${ev.registry_id}`}
                          </span>
                          {ev.is_primary && (
                            <span className="font-mono text-[10px] uppercase tracking-wider text-[#e87a3d]">
                              Primary
                            </span>
                          )}
                          <span className="font-mono text-[10px] text-[#847d73]">
                            {stageLabel(ev.stage_origin)}
                          </span>
                          <span className={`font-mono text-[10px] ${qMeta.colorClass}`}>
                            {qMeta.label}
                          </span>
                          {ev.status !== 'active' && (
                            <span className={`font-mono text-[10px] uppercase ${sMeta.colorClass}`}>
                              {sMeta.label}
                            </span>
                          )}
                          {ev.occurrence_count > 1 && (
                            <span className="font-mono text-[10px] text-[#67b2d9]">
                              ×{ev.occurrence_count} collapsed
                            </span>
                          )}
                        </div>
                        <p className="mt-1 line-clamp-2 text-xs text-[#b9b2a7] [overflow-wrap:anywhere]">
                          {ev.verbatim_snippet}
                        </p>
                        <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[10px] text-[#847d73]">
                          <span className="[overflow-wrap:anywhere]">Loc: {ev.location_value}</span>
                          <span>Kind: {ev.mention_kind.replace(/_/g, ' ')}</span>
                          <span>Source #{ev.source_id} ({ev.platform || 'unknown'})</span>
                          <span>Conf: {formatPct(ev.confidence_score)}</span>
                        </div>
                      </div>
                    </button>

                    {isExpanded && (
                      <div className="border-t border-[#332f29] bg-[#151412]/70 px-4 py-3 text-xs">
                        <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
                          <div className="min-w-0 lg:col-span-2">
                            <div className="text-[10px] font-semibold uppercase tracking-wider text-[#847d73]">
                              Supporting Context Window
                            </div>
                            <p className="mt-1 rounded-lg border border-[#332f29] bg-[#151412] p-2.5 leading-relaxed text-[#f4f1ec] [overflow-wrap:anywhere]">
                              {ev.context_window}
                            </p>
                            <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 font-mono text-[10px] text-[#847d73]">
                              <span>Key: {ev.evidence_key.slice(0, 12)}…</span>
                              <span>Capture #{ev.capture_id}</span>
                              {ev.capture_title && <span className="[overflow-wrap:anywhere]">{ev.capture_title}</span>}
                              {ev.frame_filename && <span>Frame: {ev.frame_filename}</span>}
                              {ev.timestamp_ms !== null && (
                                <span className="inline-flex items-center gap-1">
                                  <Clock className="h-3 w-3" /> {ev.timestamp_ms} ms
                                </span>
                              )}
                            </div>

                            {/* Curator Note */}
                            {ev.curator_note && editingNoteId !== ev.id && (
                              <div className="mt-2.5 rounded-lg border border-[#4ea876]/30 bg-[#4ea876]/5 px-2.5 py-2 text-[11px] text-[#b9b2a7]">
                                <span className="font-semibold text-[#4ea876]">Curator note:</span> {ev.curator_note}
                              </div>
                            )}

                            {editingNoteId === ev.id && (
                              <div className="mt-2.5 flex flex-col gap-2 sm:flex-row">
                                <input
                                  type="text"
                                  value={noteDraft}
                                  onChange={(e) => setNoteDraft(e.target.value)}
                                  placeholder="Add provenance or verification note…"
                                  className="min-w-0 flex-1 rounded-lg border border-[#332f29] bg-[#1d1b18] px-2.5 py-1.5 text-xs text-[#f4f1ec] focus:border-[#e87a3d]/60 focus:outline-none"
                                />
                                <div className="flex items-center gap-1.5">
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => void handleSaveNote(ev.id)}
                                    className="rounded-lg border border-[#4ea876]/60 bg-[#4ea876]/15 px-2.5 py-1.5 text-xs text-[#4ea876] hover:bg-[#4ea876]/25 disabled:opacity-50"
                                  >
                                    Save Note
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setEditingNoteId(null);
                                      setNoteDraft('');
                                    }}
                                    className="rounded-lg border border-[#332f29] px-2.5 py-1.5 text-xs text-[#847d73] hover:text-[#f4f1ec]"
                                  >
                                    Cancel
                                  </button>
                                </div>
                              </div>
                            )}
                          </div>

                          {/* Reversible Actions */}
                          <div className="flex flex-col gap-2">
                            <div className="text-[10px] font-semibold uppercase tracking-wider text-[#847d73]">
                              Reversible Actions
                            </div>
                            <div className="flex flex-wrap gap-1.5">
                              {ev.status !== 'verified' && (
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => void handleUpdateStatus(ev.id, 'verified', 'Verified in Evidence Mapping Lab')}
                                  className="inline-flex items-center gap-1 rounded-lg border border-[#4ea876]/50 bg-[#4ea876]/10 px-2.5 py-1 text-[11px] text-[#4ea876] hover:bg-[#4ea876]/20 disabled:opacity-50"
                                >
                                  <ShieldCheck className="h-3 w-3" /> Verify
                                </button>
                              )}
                              {ev.status !== 'pinned' && (
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => void handleUpdateStatus(ev.id, 'pinned', 'Pinned as key citation')}
                                  className="inline-flex items-center gap-1 rounded-lg border border-[#e87a3d]/50 bg-[#e87a3d]/10 px-2.5 py-1 text-[11px] text-[#e87a3d] hover:bg-[#e87a3d]/20 disabled:opacity-50"
                                >
                                  <Pin className="h-3 w-3" /> Pin
                                </button>
                              )}
                              {ev.status !== 'suppressed' && (
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => void handleUpdateStatus(ev.id, 'suppressed', 'Suppressed low-value or duplicate citation')}
                                  className="inline-flex items-center gap-1 rounded-lg border border-[#332f29] bg-[#1d1b18] px-2.5 py-1 text-[11px] text-[#847d73] hover:text-[#f4f1ec] disabled:opacity-50"
                                >
                                  <EyeOff className="h-3 w-3" /> Suppress
                                </button>
                              )}
                              {ev.status !== 'active' && (
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => void handleUpdateStatus(ev.id, 'active', 'Restored to active')}
                                  className="inline-flex items-center gap-1 rounded-lg border border-[#332f29] bg-[#1d1b18] px-2.5 py-1 text-[11px] text-[#b9b2a7] hover:text-[#f4f1ec] disabled:opacity-50"
                                >
                                  <RotateCcw className="h-3 w-3" /> Restore
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingNoteId(ev.id);
                                  setNoteDraft(ev.curator_note || '');
                                }}
                                className="inline-flex items-center gap-1 rounded-lg border border-[#332f29] bg-[#1d1b18] px-2.5 py-1 text-[11px] text-[#b9b2a7] hover:text-[#f4f1ec]"
                              >
                                <MessageSquare className="h-3 w-3" /> Note
                              </button>
                            </div>

                            <div className="mt-1 flex flex-wrap gap-1.5 border-t border-[#332f29] pt-2">
                              <button
                                type="button"
                                onClick={() => void openDossier(ev.registry_id)}
                                className="inline-flex items-center gap-1 rounded-lg border border-[#67b2d9]/40 bg-[#67b2d9]/10 px-2.5 py-1 text-[11px] text-[#67b2d9] hover:bg-[#67b2d9]/20"
                              >
                                <FileSearch className="h-3 w-3" /> Resource Dossier
                              </button>
                              {ev.linked_shortcode && (
                                <button
                                  type="button"
                                  onClick={() => onOpenReel(ev.linked_shortcode!)}
                                  className="inline-flex items-center gap-1 rounded-lg border border-[#332f29] bg-[#1d1b18] px-2.5 py-1 text-[11px] text-[#b9b2a7] hover:text-[#f4f1ec]"
                                >
                                  <ExternalLink className="h-3 w-3" /> Open Reel
                                </button>
                              )}
                            </div>
                          </div>
                        </div>
                      </div>
                    )}
                  </article>
                );
              })}

              {items.length > visibleLimit && (
                <div className="flex justify-center pt-2">
                  <button
                    type="button"
                    onClick={() => setVisibleLimit((n) => n + 60)}
                    className="rounded-lg border border-[#332f29] bg-[#1d1b18] px-4 py-2 text-xs font-medium text-[#b9b2a7] hover:border-[#e87a3d]/60 hover:text-[#f4f1ec]"
                  >
                    Load more ({items.length - visibleLimit} remaining)
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Tab 2: Conflicts */}
      {activeTab === 'conflicts' && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            {(['all', 'pending', 'resolved', 'dismissed'] as const).map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => setConflictStatusFilter(st)}
                className={`rounded-lg border px-2.5 py-1 text-xs capitalize ${
                  conflictStatusFilter === st
                    ? 'border-[#e87a3d] bg-[#e87a3d]/15 text-[#e87a3d]'
                    : 'border-[#332f29] bg-[#1d1b18] text-[#b9b2a7] hover:text-[#f4f1ec]'
                }`}
              >
                {st}
              </button>
            ))}
          </div>

          {filteredConflicts.length === 0 ? (
            <div className="rounded-xl border border-[#332f29] bg-[#1d1b18] p-8 text-center text-xs text-[#847d73]">
              No conflicts in this status bucket.
            </div>
          ) : (
            filteredConflicts.map((c) => {
              const sevColor =
                c.severity === 'high'
                  ? 'text-[#e05d5d]'
                  : c.severity === 'medium'
                  ? 'text-[#d9a043]'
                  : 'text-[#67b2d9]';
              const isBusy = busyId === `conf:${c.id}`;
              return (
                <div
                  key={c.id}
                  className="overflow-hidden rounded-xl border border-[#332f29] bg-[#1d1b18] p-4"
                >
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <AlertTriangle className={`h-3.5 w-3.5 shrink-0 ${sevColor}`} />
                        <span className="font-semibold text-[#f4f1ec] [overflow-wrap:anywhere]">
                          {c.canonical_name || `Resource #${c.registry_id}`}
                        </span>
                        <span className={`font-mono text-[10px] uppercase ${sevColor}`}>
                          {c.severity} · {c.conflict_type.replace(/_/g, ' ')}
                        </span>
                        <span className="font-mono text-[10px] uppercase text-[#847d73]">
                          {c.status}
                        </span>
                      </div>
                      <p className="mt-1.5 text-xs leading-relaxed text-[#b9b2a7] [overflow-wrap:anywhere]">
                        {c.explanation}
                      </p>
                      <div className="mt-2 flex flex-wrap items-center gap-2 font-mono text-[11px]">
                        <span className="rounded border border-[#332f29] bg-[#151412] px-2 py-0.5 text-[#d9a043]">
                          {c.left_value}
                        </span>
                        <span className="text-[#847d73]">vs</span>
                        <span className="rounded border border-[#332f29] bg-[#151412] px-2 py-0.5 text-[#4ea876]">
                          {c.right_value}
                        </span>
                      </div>
                      {c.resolution_note && (
                        <p className="mt-2 text-[11px] text-[#847d73]">
                          Resolution: {c.resolution_choice} — {c.resolution_note}
                        </p>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => void openDossier(c.registry_id)}
                        className="rounded-lg border border-[#332f29] bg-[#151412] px-2.5 py-1 text-[11px] text-[#67b2d9] hover:border-[#67b2d9]/60"
                      >
                        Dossier
                      </button>
                      {c.status === 'pending' ? (
                        <>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() =>
                              void handleConflictAction(
                                c.id,
                                'resolve',
                                'accept_right',
                                `Confirmed "${c.right_value}" as authoritative`
                              )
                            }
                            className="rounded-lg border border-[#4ea876]/50 bg-[#4ea876]/10 px-2.5 py-1 text-[11px] text-[#4ea876] hover:bg-[#4ea876]/20 disabled:opacity-50"
                          >
                            Accept {c.right_value}
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() =>
                              void handleConflictAction(c.id, 'dismiss', 'benign_variance', 'Dismissed as acceptable variance')
                            }
                            className="rounded-lg border border-[#332f29] bg-[#151412] px-2.5 py-1 text-[11px] text-[#847d73] hover:text-[#f4f1ec] disabled:opacity-50"
                          >
                            Dismiss
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleConflictAction(c.id, 'reopen', '', 'Reopened for re-review')}
                          className="inline-flex items-center gap-1 rounded-lg border border-[#332f29] bg-[#151412] px-2.5 py-1 text-[11px] text-[#b9b2a7] hover:text-[#f4f1ec] disabled:opacity-50"
                        >
                          <RotateCcw className="h-3 w-3" /> Reopen
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}

      {/* Tab 3: Audit Log */}
      {activeTab === 'audit' && (
        <div className="overflow-x-auto rounded-xl border border-[#332f29] bg-[#1d1b18]">
          <table className="w-full min-w-[640px] text-left text-xs">
            <thead className="border-b border-[#332f29] bg-[#151412] text-[10px] uppercase tracking-wider text-[#847d73]">
              <tr>
                <th className="px-3.5 py-2.5">Time</th>
                <th className="px-3.5 py-2.5">Action</th>
                <th className="px-3.5 py-2.5">Resource</th>
                <th className="px-3.5 py-2.5">Transition</th>
                <th className="px-3.5 py-2.5">Reason</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#332f29]/70">
              {auditLogs.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-3.5 py-8 text-center text-[#847d73]">
                    No audit events recorded yet.
                  </td>
                </tr>
              ) : (
                auditLogs.map((log) => (
                  <tr key={log.id} className="hover:bg-[#24211d]">
                    <td className="whitespace-nowrap px-3.5 py-2.5 font-mono text-[11px] text-[#847d73]">
                      {formatTs(log.created_at)}
                    </td>
                    <td className="px-3.5 py-2.5 font-mono text-[11px] text-[#e87a3d]">
                      {log.action}
                    </td>
                    <td className="px-3.5 py-2.5 text-[#f4f1ec]">
                      {log.canonical_name || (log.registry_id ? `#${log.registry_id}` : 'System')}
                    </td>
                    <td className="px-3.5 py-2.5 font-mono text-[11px] text-[#b9b2a7]">
                      {log.previous_status || '—'} → {log.new_status || '—'}
                    </td>
                    <td className="px-3.5 py-2.5 text-[#b9b2a7]">{log.reason || '—'}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* Tab 4: Sync Runs */}
      {activeTab === 'runs' && (
        <div className="overflow-x-auto rounded-xl border border-[#332f29] bg-[#1d1b18]">
          <table className="w-full min-w-[680px] text-left text-xs">
            <thead className="border-b border-[#332f29] bg-[#151412] text-[10px] uppercase tracking-wider text-[#847d73]">
              <tr>
                <th className="px-3.5 py-2.5">Run</th>
                <th className="px-3.5 py-2.5">Trigger</th>
                <th className="px-3.5 py-2.5">Coverage</th>
                <th className="px-3.5 py-2.5">Evidence</th>
                <th className="px-3.5 py-2.5">Corrob.</th>
                <th className="px-3.5 py-2.5">Conflicts</th>
                <th className="px-3.5 py-2.5">Duration</th>
                <th className="px-3.5 py-2.5">Input Hash</th>
                <th className="px-3.5 py-2.5">Created</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#332f29]/70">
              {runs.length === 0 ? (
                <tr>
                  <td colSpan={9} className="px-3.5 py-8 text-center text-[#847d73]">
                    No evidence mapping runs yet.
                  </td>
                </tr>
              ) : (
                runs.map((run) => (
                  <tr key={run.id} className="hover:bg-[#24211d]">
                    <td className="px-3.5 py-2.5 font-mono text-[#f4f1ec]">#{run.id}</td>
                    <td className="px-3.5 py-2.5 text-[#b9b2a7]">{run.trigger}</td>
                    <td className="px-3.5 py-2.5 font-mono text-[#4ea876]">
                      {run.resources_covered}/{run.resources_total} ({formatPct(run.coverage_rate)})
                    </td>
                    <td className="px-3.5 py-2.5 font-mono text-[#f4f1ec]">{run.total_evidence_count}</td>
                    <td className="px-3.5 py-2.5 font-mono text-[#e87a3d]">{run.corroborated_resources_count}</td>
                    <td className="px-3.5 py-2.5 font-mono text-[#d9a043]">{run.conflicts_detected}</td>
                    <td className="px-3.5 py-2.5 font-mono text-[#847d73]">{formatMs(run.processing_ms)}</td>
                    <td className="px-3.5 py-2.5 font-mono text-[10px] text-[#847d73]">
                      {run.input_hash ? `${run.input_hash.slice(0, 10)}…` : '—'}
                    </td>
                    <td className="whitespace-nowrap px-3.5 py-2.5 font-mono text-[11px] text-[#847d73]">
                      {formatTs(run.created_at)}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* Resource Evidence Dossier Modal */}
      {(dossier || dossierLoading) && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-3 sm:p-6"
          onClick={() => !dossierLoading && setDossier(null)}
        >
          <div
            className="max-h-[88vh] w-full max-w-3xl overflow-y-auto rounded-2xl border border-[#332f29] bg-[#1d1b18] p-4 sm:p-6"
            onClick={(e) => e.stopPropagation()}
          >
            {dossierLoading || !dossier ? (
              <div className="flex items-center justify-center gap-2 py-12 text-xs text-[#847d73]">
                <Loader2 className="h-4 w-4 animate-spin text-[#e87a3d]" />
                <span>Loading resource dossier…</span>
              </div>
            ) : (
              <div>
                <div className="flex items-start justify-between gap-3 border-b border-[#332f29] pb-3">
                  <div className="min-w-0">
                    <h2 className="text-lg font-semibold text-[#f4f1ec] [overflow-wrap:anywhere]">
                      {dossier.resource.canonical_name}
                    </h2>
                    <div className="mt-1 flex flex-wrap items-center gap-2 font-mono text-[11px] text-[#847d73]">
                      <span>{dossier.resource.category} / {dossier.resource.resource_type}</span>
                      <span>· {dossier.evidence.length} evidence items</span>
                      <span>· {dossier.resource.source_count} sources</span>
                      <span>· {dossier.conflicts.length} conflicts</span>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setDossier(null)}
                    className="rounded-lg border border-[#332f29] p-1.5 text-[#847d73] hover:text-[#f4f1ec]"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>

                {dossier.conflicts.length > 0 && (
                  <div className="mt-4 space-y-2">
                    <h3 className="text-[11px] font-semibold uppercase tracking-wider text-[#d9a043]">
                      Detected Conflicts ({dossier.conflicts.length})
                    </h3>
                    {dossier.conflicts.map((c) => (
                      <div key={c.id} className="rounded-lg border border-[#d9a043]/30 bg-[#d9a043]/5 p-2.5 text-xs text-[#b9b2a7]">
                        <span className="font-mono text-[10px] uppercase text-[#d9a043]">{c.severity} · {c.status}</span>
                        <p className="mt-0.5">{c.explanation}</p>
                      </div>
                    ))}
                  </div>
                )}

                <div className="mt-4 space-y-2">
                  <h3 className="text-[11px] font-semibold uppercase tracking-wider text-[#847d73]">
                    Complete Provenance Chain ({dossier.evidence.length})
                  </h3>
                  {dossier.evidence.map((ev) => (
                    <div key={ev.id} className="rounded-lg border border-[#332f29] bg-[#151412] p-3 text-xs">
                      <div className="flex flex-wrap items-center gap-2 font-mono text-[10px]">
                        <span className="text-[#e87a3d]">{stageLabel(ev.stage_origin)}</span>
                        <span className="text-[#67b2d9]">{ev.mention_kind.replace(/_/g, ' ')}</span>
                        <span className={QUALITY_META[ev.quality_flag]?.colorClass || 'text-[#b9b2a7]'}>
                          {QUALITY_META[ev.quality_flag]?.label || ev.quality_flag}
                        </span>
                        <span className="text-[#847d73]">Source #{ev.source_id} ({ev.platform || '—'})</span>
                        <span className="text-[#847d73]">Loc: {ev.location_value}</span>
                      </div>
                      <p className="mt-1.5 text-[#f4f1ec] [overflow-wrap:anywhere]">{ev.context_window}</p>
                      {ev.curator_note && (
                        <p className="mt-1 text-[11px] text-[#4ea876]">Note: {ev.curator_note}</p>
                      )}
                    </div>
                  ))}
                </div>

                {dossier.audit_logs.length > 0 && (
                  <div className="mt-4">
                    <h3 className="mb-2 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[#847d73]">
                      <History className="h-3.5 w-3.5" /> Audit History ({dossier.audit_logs.length})
                    </h3>
                    <div className="space-y-1 text-[11px] text-[#847d73]">
                      {dossier.audit_logs.map((al) => (
                        <div key={al.id} className="font-mono">
                          {formatTs(al.created_at)} · <span className="text-[#b9b2a7]">{al.action}</span> · {al.reason}
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
