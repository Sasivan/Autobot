import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeftRight,
  ArrowRight,
  CheckCircle2,
  ExternalLink,
  GitBranch,
  History,
  Layers,
  Loader2,
  Network,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldCheck,
  Sparkles,
  Wrench,
  X,
  XCircle,
} from 'lucide-react';
import { RelationshipLab4D4H, type Batch4BTab } from './RelationshipLab4D4H';

type LabTab = '4a' | '4b' | '4c' | '4d' | '4e' | '4f' | '4g' | '4h' | 'graph' | 'audit';

interface RelEvidenceItem {
  source_table: string;
  source_record_id: string;
  method: string;
  location: string;
  excerpt: string;
  url: string | null;
}

interface RelationshipRow {
  id: number;
  relationship_key: string;
  scope: '4a' | '4b' | '4c' | '4g';
  relationship_type: string;
  source_node_type: string;
  source_node_id: string;
  source_label: string;
  target_node_type: string;
  target_node_id: string;
  target_label: string;
  is_directional: boolean;
  inverse_label: string | null;
  confidence: number;
  confidence_factors: Record<string, number | string>;
  status: 'active' | 'verified' | 'rejected' | 'superseded';
  is_manual: boolean;
  is_user_edited: boolean;
  evidence_count: number;
  supporting_evidence: RelEvidenceItem[];
  provenance: {
    extraction_rule?: string;
    capture_ids?: number[];
    source_ids?: number[];
    registry_ids?: number[];
    shortcodes?: string[];
    urls?: string[];
    origin?: string;
  };
  curator_note: string | null;
  has_previous_state: boolean;
  created_at: number;
  updated_at: number;
}

interface GraphNodeInfo {
  key: string;
  node_type: string;
  node_id: string;
  label: string;
  degree: number;
  centrality: number;
  scopes: string[];
}

interface GraphMetrics {
  nodes_count: number;
  edges_count: number;
  active_edges_count: number;
  density: number;
  top_hubs: GraphNodeInfo[];
  nodes: GraphNodeInfo[];
}

interface RelStats {
  integrity?: string;
  total?: number;
  count_4a?: number;
  count_4b?: number;
  count_4c?: number;
  count_4g?: number;
  verified?: number;
  rejected?: number;
  manual?: number;
  edited?: number;
  dups?: number;
  audit_count?: number;
  runs_count?: number;
  emb_total?: number;
  sim_pairs_total?: number;
  kg_snapshots_total?: number;
  disc_total?: number;
  disc_promoted?: number;
}

interface AuditEntry {
  id: number;
  relationship_id: number;
  relationship_key?: string;
  scope?: string;
  relationship_type?: string;
  source_label?: string;
  target_label?: string;
  action: string;
  note: string | null;
  created_at: number;
}

interface BuildRunEntry {
  id: number;
  scope: string;
  status: string;
  scanned_records: number;
  inserted_count: number;
  updated_count: number;
  deduped_count: number;
  skipped_edited_count: number;
  summary: string;
  duration_ms: number;
  created_at: number;
}

interface DependencyInfo {
  name: string;
  version: string;
  license: string;
  repository: string;
  offline_capable: boolean;
  stage: string;
  purpose: string;
}

interface VerifyCheckResult {
  substage: string;
  status: 'passed' | 'partial' | 'failed';
  passed: number;
  total: number;
  checks: Array<{ name: string; ok: boolean; detail: string }>;
}

interface TracePayload {
  relationship: RelationshipRow;
  audit_history: AuditEntry[];
  trace: {
    captures: Array<{ id: number; input_kind: string; original_url: string | null; title: string | null; linked_shortcode: string | null }>;
    resources: Array<{ id: number; canonical_name: string; canonical_url: string | null; domain: string | null; resource_type: string; curation_status: string }>;
    evidence_map: Array<{ id: number; stage_origin: string; mention_kind: string; location_value: string | null; verbatim_snippet: string | null; confidence_score: number }>;
    citations: Array<{ id: number; citation_key: string; title: string; publisher: string | null; source_url: string | null; location_context: string | null; apa_formatted: string }>;
    claims: Array<{ id: number; claim_key: string; subject_name: string; claim_text: string; verification_status: string; source_table: string | null }>;
  };
}

interface PathPayload {
  path: Array<{
    key: string;
    label: string;
    node_type: string;
    edge_via?: string;
    edge_scope?: string;
    edge_direction?: 'forward' | 'reverse' | 'undirected';
  }>;
  neighborhood: {
    center: GraphNodeInfo | null;
    neighbors: Array<{ key: string; label: string; node_type: string; depth: number }>;
    edges: RelationshipRow[];
  };
}

function safeHref(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url.trim());
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

function normalizeInitialTab(raw?: string): LabTab {
  const s = (raw || '').toLowerCase();
  if (s === '4b' || s === '4c' || s === '4d' || s === '4e' || s === '4f' || s === '4g' || s === '4h' || s === 'graph' || s === 'audit') {
    return s;
  }
  return '4a';
}

function formatTs(ts: number | null | undefined): string {
  if (!ts) return '—';
  return new Date(ts * 1000).toLocaleString();
}

function nodeTypeColor(nt: string): string {
  if (nt === 'resource') return '#e87a3d';
  if (nt === 'reel' || nt === 'capture') return '#4ea876';
  if (nt === 'evidence_citation' || nt === 'claim') return '#5c9ce6';
  if (nt === 'website_inspection' || nt === 'repo_intelligence' || nt === 'resource_research') return '#c58af9';
  return '#b9b2a7';
}

export function RelationshipLabView({ initialTab }: { initialTab?: string }) {
  const [tab, setTab] = useState<LabTab>(() => normalizeInitialTab(initialTab));
  const [loading, setLoading] = useState(true);
  const [building, setBuilding] = useState<string | null>(null);
  const [mutating, setMutating] = useState(false);
  const [toast, setToast] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const [relationships, setRelationships] = useState<RelationshipRow[]>([]);
  const [stats, setStats] = useState<RelStats>({});
  const [graphMetrics, setGraphMetrics] = useState<GraphMetrics>({
    nodes_count: 0,
    edges_count: 0,
    active_edges_count: 0,
    density: 0,
    top_hubs: [],
    nodes: [],
  });
  const [auditLogs, setAuditLogs] = useState<AuditEntry[]>([]);
  const [buildRuns, setBuildRuns] = useState<BuildRunEntry[]>([]);
  const [dependencies, setDependencies] = useState<DependencyInfo[]>([]);

  // Filters
  const [searchQ, setSearchQ] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [typeFilter, setTypeFilter] = useState('');

  // Selected edge & trace
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [traceData, setTraceData] = useState<TracePayload | null>(null);
  const [traceLoading, setTraceLoading] = useState(false);

  // Edit form on selected edge
  const [editingEdge, setEditingEdge] = useState(false);
  const [editType, setEditType] = useState('');
  const [editConf, setEditConf] = useState('0.85');
  const [editNote, setEditNote] = useState('');
  const [editDir, setEditDir] = useState(true);
  const [editInverse, setEditInverse] = useState('');

  // Manual creation modal
  const [showCreate, setShowCreate] = useState(false);
  const [mScope, setMScope] = useState<'4a' | '4b' | '4c'>('4b');
  const [mType, setMType] = useState('integrates_with');
  const [mSrcType, setMSrcType] = useState('resource');
  const [mSrcId, setMSrcId] = useState('');
  const [mSrcLabel, setMSrcLabel] = useState('');
  const [mTgtType, setMTgtType] = useState('resource');
  const [mTgtId, setMTgtId] = useState('');
  const [mTgtLabel, setMTgtLabel] = useState('');
  const [mDirectional, setMDirectional] = useState(true);
  const [mInverse, setMInverse] = useState('integrated_by');
  const [mConf, setMConf] = useState('0.9');
  const [mNote, setMNote] = useState('');

  // Graph Explorer state
  const [fromNode, setFromNode] = useState('');
  const [toNode, setToNode] = useState('');
  const [pathResult, setPathResult] = useState<PathPayload | null>(null);
  const [pathLoading, setPathLoading] = useState(false);

  // Per-substage live verification state
  const [verifyResults, setVerifyResults] = useState<Record<string, VerifyCheckResult>>({});
  const [verifyingSub, setVerifyingSub] = useState<string | null>(null);
  const [explorerClusterFilter, setExplorerClusterFilter] = useState<number | null>(null);

  const selectTab = useCallback((nextTab: LabTab) => {
    setTab(nextTab);
    setTypeFilter('');
    if (typeof window !== 'undefined' && window.location.pathname === '/relationship-lab') {
      const qs = nextTab === '4a' ? '' : `?tab=${nextTab}`;
      window.history.replaceState({}, '', `/relationship-lab${qs}`);
    }
  }, []);

  const showToast = useCallback((kind: 'ok' | 'err', text: string) => {
    setToast({ kind, text });
    window.setTimeout(() => setToast((cur) => (cur?.text === text ? null : cur)), 5000);
  }, []);
  const showToastRef = useRef(showToast);
  showToastRef.current = showToast;

  useEffect(() => {
    if (initialTab) {
      setTab(normalizeInitialTab(initialTab));
    }
  }, [initialTab]);

  const loadOverview = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/relationship-lab');
      const data = await res.json();
      if (!res.ok || !data.ok) {
        throw new Error(data.error || 'Failed to load Relationship Lab.');
      }
      setRelationships(data.relationships || []);
      setStats(data.stats || {});
      if (data.graph_metrics) setGraphMetrics(data.graph_metrics);
      setAuditLogs(data.audit_logs || []);
      setBuildRuns(data.build_runs || []);
      setDependencies(data.dependencies || []);

      const nodes: GraphNodeInfo[] = data.graph_metrics?.nodes || [];
      if (nodes.length >= 2) {
        setFromNode((prev) => prev || nodes[0].key);
        setToNode((prev) => prev || nodes[1].key);
      } else if (nodes.length === 1) {
        setFromNode((prev) => prev || nodes[0].key);
      }
    } catch (err) {
      showToastRef.current('err', err instanceof Error ? err.message : 'Failed to load relationships.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  const loadTrace = useCallback(async (id: number) => {
    setTraceLoading(true);
    try {
      const res = await fetch(`/api/relationship-lab/trace/${id}`);
      const data = await res.json();
      if (res.ok && data.ok) {
        setTraceData(data);
        const rel: RelationshipRow = data.relationship;
        setEditType(rel.relationship_type);
        setEditConf(String(rel.confidence));
        setEditNote(rel.curator_note || '');
        setEditDir(rel.is_directional);
        setEditInverse(rel.inverse_label || '');
      }
    } catch {
      // ignore transient
    } finally {
      setTraceLoading(false);
    }
  }, []);

  useEffect(() => {
    if (selectedId != null) {
      setEditingEdge(false);
      void loadTrace(selectedId);
    } else {
      setTraceData(null);
    }
  }, [selectedId, loadTrace]);

  const runPathQuery = useCallback(async (f: string, t: string) => {
    if (!f) return;
    setPathLoading(true);
    try {
      const qs = new URLSearchParams({ from: f, ...(t ? { to: t } : {}) });
      const res = await fetch(`/api/relationship-lab/path?${qs.toString()}`);
      const data = await res.json();
      if (res.ok && data.ok) {
        setPathResult(data);
      }
    } catch {
      // ignore
    } finally {
      setPathLoading(false);
    }
  }, []);

  useEffect(() => {
    if (tab === 'graph' && fromNode) {
      void runPathQuery(fromNode, toNode);
    }
  }, [tab, fromNode, toNode, runPathQuery]);

  const handleBuild = async (scope: 'all' | '4a' | '4b' | '4c') => {
    setBuilding(scope);
    try {
      const res = await fetch('/api/relationship-lab/build', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ scope }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || 'Relationship build failed.');
      showToast(
        'ok',
        `Built scope ${scope.toUpperCase()}: +${data.inserted} new, ${data.updated} refreshed, ${data.dedup_collapsed} duplicates collapsed.`
      );
      await loadOverview();
    } catch (err) {
      showToast('err', err instanceof Error ? err.message : 'Build failed.');
    } finally {
      setBuilding(null);
    }
  };

  const handleVerify = async (substage: '4A' | '4B' | '4C' | '4D' | '4E' | '4F' | '4G' | '4H') => {
    setVerifyingSub(substage);
    try {
      const res = await fetch(`/api/relationship-lab/verify/${substage}`, { method: 'POST' });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || `Verification ${substage} failed.`);
      setVerifyResults((prev) => ({ ...prev, [substage]: data }));
      showToast(
        data.status === 'passed' ? 'ok' : 'err',
        `${substage} verification: ${data.passed}/${data.total} checks passed.`
      );
    } catch (err) {
      showToast('err', err instanceof Error ? err.message : 'Verification error.');
    } finally {
      setVerifyingSub(null);
    }
  };

  const handleMutateEdge = async (
    id: number,
    action: 'verify' | 'reject' | 'restore' | 'reverse' | 'edit',
    extra?: Record<string, unknown>
  ) => {
    setMutating(true);
    try {
      const res = await fetch(`/api/relationship-lab/relationships/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, ...(extra || {}) }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || 'Update failed.');
      showToast('ok', `Relationship #${id} ${action === 'edit' ? 'updated' : action} cleanly.`);
      setEditingEdge(false);
      await loadOverview();
      await loadTrace(id);
    } catch (err) {
      showToast('err', err instanceof Error ? err.message : 'Mutation failed.');
    } finally {
      setMutating(false);
    }
  };

  const handleRevertEdge = async (id: number) => {
    setMutating(true);
    try {
      const res = await fetch(`/api/relationship-lab/relationships/${id}/revert`, { method: 'POST' });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || 'Revert failed.');
      showToast('ok', `Reverted relationship #${id} to previous snapshot.`);
      await loadOverview();
      if (selectedId === id) await loadTrace(id);
    } catch (err) {
      showToast('err', err instanceof Error ? err.message : 'Revert failed.');
    } finally {
      setMutating(false);
    }
  };

  const handleCreateManual = async (e: React.FormEvent) => {
    e.preventDefault();
    setMutating(true);
    try {
      const res = await fetch('/api/relationship-lab/relationships', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          scope: mScope,
          relationship_type: mType.trim(),
          source_node_type: mSrcType,
          source_node_id: mSrcId.trim(),
          source_label: (mSrcLabel || mSrcId).trim(),
          target_node_type: mTgtType,
          target_node_id: mTgtId.trim(),
          target_label: (mTgtLabel || mTgtId).trim(),
          is_directional: mDirectional,
          inverse_label: mDirectional && mInverse.trim() ? mInverse.trim() : null,
          confidence: Number(mConf) || 0.9,
          mark_verified: true,
          curator_note: mNote.trim() || null,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || 'Failed to create relationship.');
      showToast('ok', `Created manual ${mScope.toUpperCase()} link "${mType}".`);
      setShowCreate(false);
      setMSrcId('');
      setMSrcLabel('');
      setMTgtId('');
      setMTgtLabel('');
      setMNote('');
      await loadOverview();
      if (data.relationship?.id) setSelectedId(data.relationship.id);
    } catch (err) {
      showToast('err', err instanceof Error ? err.message : 'Create failed.');
    } finally {
      setMutating(false);
    }
  };

  const activeScopeTab = tab === '4a' || tab === '4b' || tab === '4c' ? tab : null;

  const filteredRelationships = useMemo(() => {
    const q = searchQ.trim().toLowerCase();
    return relationships.filter((r) => {
      if (activeScopeTab && r.scope !== activeScopeTab) return false;
      if (statusFilter && r.status !== statusFilter) return false;
      if (typeFilter && r.relationship_type !== typeFilter) return false;
      if (q) {
        const hay = `${r.source_label} ${r.target_label} ${r.relationship_type} ${r.curator_note || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [relationships, activeScopeTab, statusFilter, typeFilter, searchQ]);

  const availableRelTypes = useMemo(() => {
    const set = new Set<string>();
    for (const r of relationships) {
      if (!activeScopeTab || r.scope === activeScopeTab) set.add(r.relationship_type);
    }
    return Array.from(set).sort();
  }, [relationships, activeScopeTab]);

  // Select first visible edge automatically when changing tabs if none selected in scope
  useEffect(() => {
    if (!activeScopeTab) return;
    const stillVisible = filteredRelationships.some((r) => r.id === selectedId);
    if (!stillVisible) {
      setSelectedId(filteredRelationships[0]?.id ?? null);
    }
  }, [activeScopeTab, filteredRelationships, selectedId]);

  const scopeMeta: Record<'4a' | '4b' | '4c', { code: '4A' | '4B' | '4C'; title: string; subtitle: string }> = {
    '4a': {
      code: '4A',
      title: '4A · Reel-to-Content Relationships',
      subtitle:
        'Connects Instagram reels & universal captures to transcripts, visual OCR, web/repo extractions, content summaries, and extracted claims.',
    },
    '4b': {
      code: '4B',
      title: '4B · Resource-to-Resource Relationships',
      subtitle:
        'Connects canonical resources via manifest dependencies, official homepages, hosting hierarchies, author handles, merge ancestry, and co-occurrence.',
    },
    '4c': {
      code: '4C',
      title: '4C · Source-to-Resource Relationships',
      subtitle:
        'Connects originating captures, Stage 2 evidence maps, and Stage 3 inspections, repo analyses, research dossiers, claims, and citations back into canonical resources.',
    },
  };

  return (
    <div className="mx-auto max-w-7xl px-4 py-6 sm:px-6">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-[#2d2923] pb-5">
        <div className="min-w-0">
          <div className="flex items-center gap-2 text-xs font-medium text-[#e87a3d]">
            <Network className="h-3.5 w-3.5 shrink-0" />
            <span>Stage 4 · Knowledge Graph &amp; Semantic Relationships</span>
          </div>
          <h1 className="mt-1 text-xl font-semibold tracking-tight text-[#f4f1ec] sm:text-2xl">
            Relationship &amp; Graph Intelligence (4A–4H)
          </h1>
          <p className="mt-1 max-w-3xl text-xs leading-relaxed text-[#b9b2a7]">
            Deterministic typed relationships (4A–4C), local 384-d{' '}
            <span className="font-mono text-[#f4f1ec]">bge-small-en-v1.5</span> embeddings (4D), explainable{' '}
            <span className="font-mono text-[#f4f1ec]">MiniSearch</span> hybrid similarity (4E), Louvain + ForceAtlas2 graph &amp; discovery (4F–4H). Zero paid inference.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setShowCreate(true)}
            className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#3a342c] bg-[#1d1b18] px-3 py-2 text-xs font-medium text-[#f4f1ec] transition hover:border-[#e87a3d]/70"
          >
            <Plus className="h-3.5 w-3.5 text-[#e87a3d]" />
            Manual Link
          </button>
          <button
            type="button"
            disabled={building !== null}
            onClick={() => void handleBuild('all')}
            className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg bg-[#e87a3d] px-3.5 py-2 text-xs font-semibold text-[#12110f] transition hover:bg-[#f08b53] disabled:opacity-60"
          >
            {building === 'all' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
            Build All (4A–4C)
          </button>
          <button
            type="button"
            disabled={loading}
            onClick={() => void loadOverview()}
            className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#3a342c] bg-[#1d1b18] px-3 py-2 text-xs font-medium text-[#b9b2a7] transition hover:text-[#f4f1ec]"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      {/* Inline Toast */}
      {toast && (
        <div
          role="status"
          className={`mt-4 flex items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-xs ${
            toast.kind === 'ok'
              ? 'border-[#4ea876]/45 bg-[#1d1b18] text-[#bfe8cf]'
              : 'border-[#d45a4f]/45 bg-[#1d1b18] text-[#f4b3ad]'
          }`}
        >
          <span className="flex items-center gap-2">
            {toast.kind === 'ok' ? (
              <CheckCircle2 className="h-4 w-4 shrink-0 text-[#4ea876]" />
            ) : (
              <AlertTriangle className="h-4 w-4 shrink-0 text-[#d45a4f]" />
            )}
            {toast.text}
          </span>
          <button type="button" onClick={() => setToast(null)} className="text-[#847d73] hover:text-[#f4f1ec]">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* KPI Strip */}
      <div className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <div className="rounded-xl border border-[#2d2923] bg-[#1d1b18] p-3.5">
          <div className="text-[11px] font-medium text-[#847d73]">Total Edges</div>
          <div className="mt-1 font-mono text-xl font-semibold tabular-nums text-[#f4f1ec]">{stats.total ?? 0}</div>
          <div className="mt-1 text-[11px] text-[#9d9589]">
            {stats.verified ?? 0} verified · {stats.count_4g ?? 0} 4G promoted
          </div>
        </div>
        <div className="rounded-xl border border-[#2d2923] bg-[#1d1b18] p-3.5">
          <div className="text-[11px] font-medium text-[#847d73]">4A · Reel Links</div>
          <div className="mt-1 font-mono text-xl font-semibold tabular-nums text-[#f4f1ec]">{stats.count_4a ?? 0}</div>
          <div className="mt-1 text-[11px] text-[#9d9589]">Captures &amp; artifacts</div>
        </div>
        <div className="rounded-xl border border-[#2d2923] bg-[#1d1b18] p-3.5">
          <div className="text-[11px] font-medium text-[#847d73]">4B · Resource Links</div>
          <div className="mt-1 font-mono text-xl font-semibold tabular-nums text-[#f4f1ec]">{stats.count_4b ?? 0}</div>
          <div className="mt-1 text-[11px] text-[#9d9589]">Deps, domains &amp; merges</div>
        </div>
        <div className="rounded-xl border border-[#2d2923] bg-[#1d1b18] p-3.5">
          <div className="text-[11px] font-medium text-[#847d73]">4C · Source Links</div>
          <div className="mt-1 font-mono text-xl font-semibold tabular-nums text-[#f4f1ec]">{stats.count_4c ?? 0}</div>
          <div className="mt-1 text-[11px] text-[#9d9589]">Evidence &amp; citations</div>
        </div>
        <div className="rounded-xl border border-[#2d2923] bg-[#1d1b18] p-3.5">
          <div className="text-[11px] font-medium text-[#847d73]">4D Embeddings &amp; 4E Pairs</div>
          <div className="mt-1 font-mono text-xl font-semibold tabular-nums text-[#f4f1ec]">
            {stats.emb_total ?? 0}
          </div>
          <div className="mt-1 font-mono text-[11px] tabular-nums text-[#9d9589]">
            {stats.sim_pairs_total ?? 0} hybrid pairs
          </div>
        </div>
        <div className="rounded-xl border border-[#2d2923] bg-[#1d1b18] p-3.5">
          <div className="text-[11px] font-medium text-[#847d73]">4F Graph &amp; 4G Discovery</div>
          <div className="mt-1 font-mono text-xl font-semibold tabular-nums text-[#f4f1ec]">
            {graphMetrics.nodes_count}
          </div>
          <div className="mt-1 font-mono text-[11px] tabular-nums text-[#9d9589]">
            density {graphMetrics.density} · {stats.disc_total ?? 0} cands
          </div>
        </div>
      </div>

      {/* Tab Bar */}
      <div
        role="tablist"
        aria-label="Relationship Lab Sections"
        className="mt-5 flex flex-wrap items-center gap-1.5 border-b border-[#2d2923] pb-3"
      >
        {(
          [
            { id: '4a', label: '4A · Reel-to-Content', count: stats.count_4a ?? 0 },
            { id: '4b', label: '4B · Resource Links', count: stats.count_4b ?? 0 },
            { id: '4c', label: '4C · Source-to-Resource', count: stats.count_4c ?? 0 },
            { id: '4d', label: '4D · Embeddings', count: stats.emb_total ?? 0 },
            { id: '4e', label: '4E · Hybrid Similarity', count: stats.sim_pairs_total ?? 0 },
            { id: '4f', label: '4F · Knowledge Graph', count: graphMetrics.nodes_count },
            { id: '4g', label: '4G · Discovery', count: stats.disc_total ?? 0 },
            { id: '4h', label: '4H · Graph Explorer', count: graphMetrics.active_edges_count },
            { id: 'graph', label: 'Path Workbench', count: graphMetrics.top_hubs.length },
            { id: 'audit', label: 'Audit & Dependencies', count: auditLogs.length },
          ] as Array<{ id: LabTab; label: string; count: number }>
        ).map((item) => {
          const active = tab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => selectTab(item.id)}
              className={`inline-flex shrink-0 items-center gap-2 whitespace-nowrap rounded-lg border px-3 py-1.5 text-xs font-medium transition ${
                active
                  ? 'border-[#e87a3d]/60 bg-[#e87a3d]/15 text-[#f4f1ec]'
                  : 'border-[#2d2923] bg-[#1d1b18] text-[#9d9589] hover:text-[#f4f1ec]'
              }`}
            >
              <span>{item.label}</span>
              <span className="font-mono text-[11px] tabular-nums text-[#847d73]">{item.count}</span>
            </button>
          );
        })}
      </div>

      {/* Empty Initial Prompt */}
      {!loading && relationships.length === 0 && (
        <div className="mt-6 rounded-2xl border border-dashed border-[#3a342c] bg-[#1d1b18] p-8 text-center">
          <Network className="mx-auto h-7 w-7 text-[#e87a3d]" />
          <h2 className="mt-3 text-sm font-semibold text-[#f4f1ec]">No relationships built yet</h2>
          <p className="mx-auto mt-1 max-w-lg text-xs text-[#9d9589]">
            Run the unified Stage 4A–4C builder to link your existing captures, reels, Stage 2 resources, and Stage 3 evidence into a deduplicated graph.
          </p>
          <button
            type="button"
            disabled={building !== null}
            onClick={() => void handleBuild('all')}
            className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-[#e87a3d] px-4 py-2 text-xs font-semibold text-[#12110f]"
          >
            <Sparkles className="h-3.5 w-3.5" />
            Build Stage 4A–4C Relationships
          </button>
        </div>
      )}

      {/* 4A / 4B / 4C Scoped Views */}
      {activeScopeTab && (
        <div className="mt-5 space-y-5">
          {/* Substage Scope Header & Separate Verification Bar */}
          <div className="rounded-xl border border-[#2d2923] bg-[#1d1b18] p-4">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="min-w-0 flex-1">
                <h2 className="text-sm font-semibold text-[#f4f1ec]">{scopeMeta[activeScopeTab].title}</h2>
                <p className="mt-1 text-xs leading-relaxed text-[#9d9589]">{scopeMeta[activeScopeTab].subtitle}</p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={building !== null}
                  onClick={() => void handleBuild(activeScopeTab)}
                  className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#3a342c] bg-[#161411] px-3 py-1.5 text-xs font-medium text-[#f4f1ec] hover:border-[#e87a3d]/70 disabled:opacity-60"
                >
                  {building === activeScopeTab ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-[#e87a3d]" />
                  ) : (
                    <RefreshCw className="h-3.5 w-3.5 text-[#e87a3d]" />
                  )}
                  Rebuild {scopeMeta[activeScopeTab].code}
                </button>
                <button
                  type="button"
                  disabled={verifyingSub !== null}
                  onClick={() => void handleVerify(scopeMeta[activeScopeTab].code)}
                  className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#4ea876]/45 bg-[#4ea876]/12 px-3 py-1.5 text-xs font-semibold text-[#a5e1be] hover:bg-[#4ea876]/20 disabled:opacity-60"
                >
                  {verifyingSub === scopeMeta[activeScopeTab].code ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <ShieldCheck className="h-3.5 w-3.5" />
                  )}
                  Verify {scopeMeta[activeScopeTab].code}
                </button>
              </div>
            </div>

            {verifyResults[scopeMeta[activeScopeTab].code] && (
              <div className="mt-3.5 border-t border-[#2d2923] pt-3">
                <div className="flex items-center justify-between text-xs font-medium">
                  <span className="text-[#f4f1ec]">
                    Live Verification · {scopeMeta[activeScopeTab].code} (
                    {verifyResults[scopeMeta[activeScopeTab].code].passed}/
                    {verifyResults[scopeMeta[activeScopeTab].code].total} passed)
                  </span>
                  <span
                    className={
                      verifyResults[scopeMeta[activeScopeTab].code].status === 'passed'
                        ? 'text-[#4ea876]'
                        : 'text-[#e87a3d]'
                    }
                  >
                    {verifyResults[scopeMeta[activeScopeTab].code].status.toUpperCase()}
                  </span>
                </div>
                <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {verifyResults[scopeMeta[activeScopeTab].code].checks.map((chk) => (
                    <div
                      key={chk.name}
                      className="flex items-start gap-2 rounded-lg border border-[#2d2923] bg-[#161411] p-2.5 text-xs"
                    >
                      {chk.ok ? (
                        <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#4ea876]" />
                      ) : (
                        <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#d45a4f]" />
                      )}
                      <div className="min-w-0">
                        <div className="font-medium text-[#f4f1ec]">{chk.name}</div>
                        <div className="mt-0.5 text-[11px] text-[#9d9589]">{chk.detail}</div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Filter Strip */}
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="relative min-w-[220px] flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#847d73]" />
              <input
                type="text"
                value={searchQ}
                onChange={(e) => setSearchQ(e.target.value)}
                placeholder="Filter by source, target, edge type, or note..."
                className="w-full rounded-lg border border-[#2d2923] bg-[#1d1b18] py-1.5 pl-8 pr-3 text-xs text-[#f4f1ec] placeholder:text-[#6f685f] focus:border-[#e87a3d] focus:outline-none"
              />
            </div>

            <select
              value={typeFilter}
              onChange={(e) => setTypeFilter(e.target.value)}
              aria-label="Filter by relationship type"
              className="rounded-lg border border-[#2d2923] bg-[#1d1b18] px-3 py-1.5 text-xs text-[#f4f1ec] focus:border-[#e87a3d] focus:outline-none"
            >
              <option value="">All relationship types ({availableRelTypes.length})</option>
              {availableRelTypes.map((rt) => (
                <option key={rt} value={rt}>
                  {rt}
                </option>
              ))}
            </select>

            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              aria-label="Filter by relationship status"
              className="rounded-lg border border-[#2d2923] bg-[#1d1b18] px-3 py-1.5 text-xs text-[#f4f1ec] focus:border-[#e87a3d] focus:outline-none"
            >
              <option value="">All statuses</option>
              <option value="active">Active</option>
              <option value="verified">Verified</option>
              <option value="rejected">Rejected</option>
            </select>
          </div>

          {/* Main 2-Column Split: Edge List + Deep Inspector */}
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
            {/* Edge List */}
            <div className="space-y-2 lg:col-span-7">
              {loading ? (
                <div className="flex items-center justify-center rounded-xl border border-[#2d2923] bg-[#1d1b18] py-16 text-xs text-[#847d73]">
                  <Loader2 className="mr-2 h-4 w-4 animate-spin text-[#e87a3d]" />
                  Loading {scopeMeta[activeScopeTab].code} relationships...
                </div>
              ) : filteredRelationships.length === 0 ? (
                <div className="rounded-xl border border-[#2d2923] bg-[#1d1b18] p-8 text-center text-xs text-[#847d73]">
                  No relationships match your filters in {scopeMeta[activeScopeTab].code}.
                </div>
              ) : (
                filteredRelationships.map((rel) => {
                  const isSel = selectedId === rel.id;
                  return (
                    <button
                      key={rel.id}
                      type="button"
                      onClick={() => setSelectedId(rel.id)}
                      className={`block w-full rounded-xl border p-3.5 text-left transition ${
                        isSel
                          ? 'border-[#e87a3d]/70 bg-[#23201b]'
                          : 'border-[#2d2923] bg-[#1d1b18] hover:border-[#3f382f]'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2 text-[11px] font-medium">
                          <span
                            className={`h-2 w-2 rounded-full ${
                              rel.status === 'verified'
                                ? 'bg-[#4ea876]'
                                : rel.status === 'rejected'
                                  ? 'bg-[#d45a4f]'
                                  : 'bg-[#e87a3d]'
                            }`}
                          />
                          <span className="font-mono text-[#e87a3d]">{rel.relationship_type}</span>
                          <span className="text-[#6f685f]">·</span>
                          <span className="text-[#9d9589]">
                            {rel.is_directional ? 'Directed' : 'Undirected'}
                          </span>
                          {rel.is_manual && <span className="text-[#c58af9]">· Manual</span>}
                          {rel.is_user_edited && !rel.is_manual && (
                            <span className="text-[#5c9ce6]">· Curated</span>
                          )}
                        </div>
                        <div className="font-mono text-[11px] tabular-nums text-[#9d9589]">
                          conf {rel.confidence.toFixed(2)} · ev {rel.evidence_count}
                        </div>
                      </div>

                      <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-[#f4f1ec]">
                        <span className="font-medium">{rel.source_label}</span>
                        <span className="text-[10px] font-mono text-[#7c756b]">[{rel.source_node_type}]</span>
                        {rel.is_directional ? (
                          <ArrowRight className="h-3.5 w-3.5 shrink-0 text-[#e87a3d]" />
                        ) : (
                          <ArrowLeftRight className="h-3.5 w-3.5 shrink-0 text-[#5c9ce6]" />
                        )}
                        <span className="font-medium">{rel.target_label}</span>
                        <span className="text-[10px] font-mono text-[#7c756b]">[{rel.target_node_type}]</span>
                      </div>

                      {rel.supporting_evidence[0] && (
                        <div className="mt-1.5 truncate text-[11px] text-[#847d73]">
                          {rel.supporting_evidence[0].source_table} · {rel.supporting_evidence[0].excerpt}
                        </div>
                      )}
                    </button>
                  );
                })
              )}
            </div>

            {/* Right Inspector Drawer */}
            <div className="lg:col-span-5">
              <div className="sticky top-4 rounded-xl border border-[#2d2923] bg-[#1d1b18] p-4">
                {!traceData || selectedId == null ? (
                  <div className="py-12 text-center text-xs text-[#847d73]">
                    Select a relationship edge on the left to inspect provenance, cross-source trace, and reversible controls.
                  </div>
                ) : traceLoading ? (
                  <div className="flex items-center justify-center py-12 text-xs text-[#847d73]">
                    <Loader2 className="mr-2 h-4 w-4 animate-spin text-[#e87a3d]" />
                    Resolving cross-source trace...
                  </div>
                ) : (
                  (() => {
                    const rel = traceData.relationship;
                    return (
                      <div className="space-y-4">
                        {/* Edge Title & Reversible Toolbar */}
                        <div>
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-mono text-xs font-semibold text-[#e87a3d]">
                              #{rel.id} · {rel.relationship_type}
                            </span>
                            <span className="font-mono text-[11px] uppercase text-[#9d9589]">
                              {rel.status}
                            </span>
                          </div>
                          <div className="mt-1.5 text-xs font-medium text-[#f4f1ec]">
                            {rel.source_label}{' '}
                            <span className="text-[#e87a3d]">{rel.is_directional ? '→' : '↔'}</span>{' '}
                            {rel.target_label}
                          </div>
                          {rel.inverse_label && (
                            <div className="mt-0.5 text-[11px] text-[#847d73]">
                              Inverse semantic: <span className="font-mono text-[#b9b2a7]">{rel.inverse_label}</span>
                            </div>
                          )}
                        </div>

                        {/* Actions */}
                        <div className="flex flex-wrap gap-1.5 border-y border-[#2d2923] py-2.5">
                          {rel.status !== 'verified' && (
                            <button
                              type="button"
                              disabled={mutating}
                              onClick={() => void handleMutateEdge(rel.id, 'verify')}
                              className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-[#4ea876]/45 bg-[#4ea876]/12 px-2.5 py-1 text-[11px] font-medium text-[#a5e1be] hover:bg-[#4ea876]/20"
                            >
                              <CheckCircle2 className="h-3 w-3" />
                              Verify
                            </button>
                          )}
                          {rel.status !== 'rejected' ? (
                            <button
                              type="button"
                              disabled={mutating}
                              onClick={() => void handleMutateEdge(rel.id, 'reject')}
                              className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-[#d45a4f]/45 bg-[#d45a4f]/10 px-2.5 py-1 text-[11px] font-medium text-[#f4b3ad] hover:bg-[#d45a4f]/20"
                            >
                              <XCircle className="h-3 w-3" />
                              Reject
                            </button>
                          ) : (
                            <button
                              type="button"
                              disabled={mutating}
                              onClick={() => void handleMutateEdge(rel.id, 'restore')}
                              className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-[#5c9ce6]/45 bg-[#5c9ce6]/12 px-2.5 py-1 text-[11px] font-medium text-[#a8cbf4]"
                            >
                              <RotateCcw className="h-3 w-3" />
                              Restore
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={mutating}
                            onClick={() => void handleMutateEdge(rel.id, 'reverse')}
                            className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-[#3a342c] bg-[#161411] px-2.5 py-1 text-[11px] font-medium text-[#f4f1ec] hover:border-[#e87a3d]/70"
                          >
                            <ArrowLeftRight className="h-3 w-3 text-[#e87a3d]" />
                            Reverse
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditingEdge((v) => !v)}
                            className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-[#3a342c] bg-[#161411] px-2.5 py-1 text-[11px] font-medium text-[#b9b2a7] hover:text-[#f4f1ec]"
                          >
                            <Wrench className="h-3 w-3" />
                            Edit
                          </button>
                          {rel.has_previous_state && (
                            <button
                              type="button"
                              disabled={mutating}
                              onClick={() => void handleRevertEdge(rel.id)}
                              className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-[#e87a3d]/45 bg-[#e87a3d]/12 px-2.5 py-1 text-[11px] font-medium text-[#f3a67b]"
                            >
                              <RotateCcw className="h-3 w-3" />
                              Revert
                            </button>
                          )}
                        </div>

                        {/* Inline Reversible Editor */}
                        {editingEdge && (
                          <div className="space-y-2.5 rounded-lg border border-[#3a342c] bg-[#161411] p-3 text-xs">
                            <div>
                              <label className="block text-[11px] text-[#9d9589]">Relationship Type (snake_case)</label>
                              <input
                                type="text"
                                value={editType}
                                onChange={(e) => setEditType(e.target.value)}
                                className="mt-1 w-full rounded border border-[#2d2923] bg-[#1d1b18] px-2.5 py-1 font-mono text-xs text-[#f4f1ec]"
                              />
                            </div>
                            <div className="grid grid-cols-2 gap-2">
                              <div>
                                <label className="block text-[11px] text-[#9d9589]">Confidence (0.05–1.0)</label>
                                <input
                                  type="number"
                                  step="0.05"
                                  min="0.05"
                                  max="1"
                                  value={editConf}
                                  onChange={(e) => setEditConf(e.target.value)}
                                  className="mt-1 w-full rounded border border-[#2d2923] bg-[#1d1b18] px-2.5 py-1 font-mono text-xs text-[#f4f1ec]"
                                />
                              </div>
                              <div>
                                <label className="block text-[11px] text-[#9d9589]">Inverse Label</label>
                                <input
                                  type="text"
                                  value={editInverse}
                                  onChange={(e) => setEditInverse(e.target.value)}
                                  className="mt-1 w-full rounded border border-[#2d2923] bg-[#1d1b18] px-2.5 py-1 font-mono text-xs text-[#f4f1ec]"
                                />
                              </div>
                            </div>
                            <label className="flex items-center gap-2 text-[11px] text-[#b9b2a7]">
                              <input
                                type="checkbox"
                                checked={editDir}
                                onChange={(e) => setEditDir(e.target.checked)}
                              />
                              Directional edge
                            </label>
                            <div>
                              <label className="block text-[11px] text-[#9d9589]">Curator Note</label>
                              <input
                                type="text"
                                value={editNote}
                                onChange={(e) => setEditNote(e.target.value)}
                                placeholder="Reason for manual adjustment..."
                                className="mt-1 w-full rounded border border-[#2d2923] bg-[#1d1b18] px-2.5 py-1 text-xs text-[#f4f1ec]"
                              />
                            </div>
                            <div className="flex justify-end gap-2">
                              <button
                                type="button"
                                onClick={() => setEditingEdge(false)}
                                className="rounded border border-[#2d2923] px-2.5 py-1 text-[11px] text-[#9d9589]"
                              >
                                Cancel
                              </button>
                              <button
                                type="button"
                                disabled={mutating}
                                onClick={() =>
                                  void handleMutateEdge(rel.id, 'edit', {
                                    relationship_type: editType.trim(),
                                    confidence: Number(editConf) || rel.confidence,
                                    is_directional: editDir,
                                    inverse_label: editInverse.trim() || null,
                                    curator_note: editNote.trim() || null,
                                  })
                                }
                                className="rounded bg-[#e87a3d] px-3 py-1 text-[11px] font-semibold text-[#12110f]"
                              >
                                Save Change
                              </button>
                            </div>
                          </div>
                        )}

                        {/* Confidence & Provenance */}
                        <div className="space-y-1.5 text-xs">
                          <div className="font-medium text-[#b9b2a7]">Confidence &amp; Factors</div>
                          <div className="flex flex-wrap gap-x-3 gap-y-1 rounded-lg border border-[#2d2923] bg-[#161411] p-2.5 font-mono text-[11px] text-[#9d9589]">
                            <span className="text-[#f4f1ec]">score={rel.confidence.toFixed(3)}</span>
                            {Object.entries(rel.confidence_factors || {}).map(([k, v]) => (
                              <span key={k}>
                                {k}={String(v)}
                              </span>
                            ))}
                          </div>
                        </div>

                        {/* Supporting Evidence Stack */}
                        <div className="space-y-1.5 text-xs">
                          <div className="font-medium text-[#b9b2a7]">
                            Deduplicated Evidence ({rel.supporting_evidence.length} / count {rel.evidence_count})
                          </div>
                          <div className="max-h-44 space-y-1.5 overflow-y-auto pr-1">
                            {rel.supporting_evidence.map((ev, idx) => {
                              const link = safeHref(ev.url);
                              return (
                                <div
                                  key={`${ev.source_table}-${ev.source_record_id}-${idx}`}
                                  className="rounded-lg border border-[#2d2923] bg-[#161411] p-2 text-[11px]"
                                >
                                  <div className="flex items-center justify-between gap-2 font-mono text-[10px] text-[#e87a3d]">
                                    <span>
                                      {ev.source_table} #{ev.source_record_id} · {ev.location}
                                    </span>
                                    {link && (
                                      <a
                                        href={link}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        className="text-[#847d73] hover:text-[#f4f1ec]"
                                      >
                                        <ExternalLink className="h-3 w-3" />
                                      </a>
                                    )}
                                  </div>
                                  <div className="mt-1 text-[#d2cbc1]">{ev.excerpt}</div>
                                </div>
                              );
                            })}
                          </div>
                        </div>

                        {/* Cross-Source Traceability Chain */}
                        <div className="space-y-1.5 text-xs">
                          <div className="font-medium text-[#b9b2a7]">Cross-Source Traceability</div>
                          <div className="space-y-1.5 rounded-lg border border-[#2d2923] bg-[#161411] p-2.5 text-[11px] text-[#9d9589]">
                            <div>
                              Rule: <span className="font-mono text-[#f4f1ec]">{rel.provenance?.extraction_rule || 'manual'}</span>
                            </div>
                            {traceData.trace.captures.length > 0 && (
                              <div>
                                Stage 1 Captures:{' '}
                                <span className="text-[#f4f1ec]">
                                  {traceData.trace.captures.map((c) => `#${c.id} ${c.title || c.input_kind}`).join(' · ')}
                                </span>
                              </div>
                            )}
                            {traceData.trace.resources.length > 0 && (
                              <div>
                                Stage 2 Resources:{' '}
                                <span className="text-[#f4f1ec]">
                                  {traceData.trace.resources.map((r) => `${r.canonical_name} (${r.resource_type})`).join(' · ')}
                                </span>
                              </div>
                            )}
                            {traceData.trace.evidence_map.length > 0 && (
                              <div>
                                Stage 2 Evidence Map rows:{' '}
                                <span className="font-mono text-[#f4f1ec]">{traceData.trace.evidence_map.length}</span>
                              </div>
                            )}
                            {traceData.trace.citations.length > 0 && (
                              <div>
                                Stage 3F Citations:{' '}
                                <span className="text-[#f4f1ec]">
                                  {traceData.trace.citations.map((c) => c.title).join(' · ')}
                                </span>
                              </div>
                            )}
                            {traceData.trace.claims.length > 0 && (
                              <div>
                                Stage 3E Claims:{' '}
                                <span className="font-mono text-[#f4f1ec]">{traceData.trace.claims.length}</span>
                              </div>
                            )}
                          </div>
                        </div>

                        {/* Audit History on Edge */}
                        {traceData.audit_history.length > 0 && (
                          <div className="space-y-1 text-xs">
                            <div className="font-medium text-[#b9b2a7]">Edge Revision History</div>
                            <div className="space-y-1 text-[11px] text-[#847d73]">
                              {traceData.audit_history.slice(0, 5).map((a) => (
                                <div key={a.id} className="flex items-center justify-between gap-2">
                                  <span>
                                    <span className="font-mono text-[#e87a3d]">{a.action}</span>
                                    {a.note ? ` · ${a.note}` : ''}
                                  </span>
                                  <span className="shrink-0 font-mono text-[10px]">{formatTs(a.created_at)}</span>
                                </div>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })()
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Batch 4B Views (4D, 4E, 4F, 4G, 4H) */}
      {(tab === '4d' || tab === '4e' || tab === '4f' || tab === '4g' || tab === '4h') && (
        <RelationshipLab4D4H
          activeTab={tab as Batch4BTab}
          verifyResults={verifyResults}
          verifyingSub={verifyingSub}
          onVerify={(sub) => void handleVerify(sub)}
          onNotify={showToast}
          onRefreshParent={loadOverview}
          externalClusterFilter={explorerClusterFilter}
          onSwitchToExplorerCluster={(cid) => {
            setExplorerClusterFilter(cid);
            selectTab('4h');
          }}
        />
      )}

      {/* Tab 4: Graph & Shortest Path Explorer */}
      {tab === 'graph' && (
        <div className="mt-5 space-y-5">
          <div className="rounded-xl border border-[#2d2923] bg-[#1d1b18] p-4">
            <div className="flex flex-wrap items-end gap-3">
              <div className="min-w-[200px] flex-1">
                <label className="block text-[11px] font-medium text-[#9d9589]">From Node (graphology BFS center)</label>
                <select
                  value={fromNode}
                  onChange={(e) => setFromNode(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-[#2d2923] bg-[#161411] px-3 py-1.5 text-xs text-[#f4f1ec]"
                >
                  {graphMetrics.nodes.map((n) => (
                    <option key={n.key} value={n.key}>
                      [{n.node_type}] {n.label} (deg {n.degree})
                    </option>
                  ))}
                </select>
              </div>
              <div className="min-w-[200px] flex-1">
                <label className="block text-[11px] font-medium text-[#9d9589]">To Node (Shortest Path target)</label>
                <select
                  value={toNode}
                  onChange={(e) => setToNode(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-[#2d2923] bg-[#161411] px-3 py-1.5 text-xs text-[#f4f1ec]"
                >
                  <option value="">— Inspect neighborhood only —</option>
                  {graphMetrics.nodes.map((n) => (
                    <option key={n.key} value={n.key}>
                      [{n.node_type}] {n.label} (deg {n.degree})
                    </option>
                  ))}
                </select>
              </div>
              <button
                type="button"
                disabled={!fromNode || pathLoading}
                onClick={() => void runPathQuery(fromNode, toNode)}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-[#e87a3d] px-3.5 py-2 text-xs font-semibold text-[#12110f]"
              >
                {pathLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <GitBranch className="h-3.5 w-3.5" />}
                Trace Path
              </button>
            </div>

            {/* Shortest Path Strip */}
            {pathResult && toNode && (
              <div className="mt-4 border-t border-[#2d2923] pt-3">
                <div className="text-xs font-medium text-[#b9b2a7]">
                  Bidirectional Shortest Path ({pathResult.path.length > 0 ? `${pathResult.path.length - 1} hop(s)` : 'No path found'})
                </div>
                {pathResult.path.length === 0 ? (
                  <p className="mt-1 text-xs text-[#847d73]">
                    The selected nodes sit in disconnected graph components.
                  </p>
                ) : (
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    {pathResult.path.map((step, idx) => (
                      <React.Fragment key={step.key}>
                        {idx > 0 && (
                          <span className="inline-flex items-center gap-1 font-mono text-[11px] text-[#e87a3d]">
                            <ArrowRight className="h-3 w-3" />
                            {step.edge_via}
                            <ArrowRight className="h-3 w-3" />
                          </span>
                        )}
                        <button
                          type="button"
                          onClick={() => setFromNode(step.key)}
                          className="rounded-lg border border-[#3a342c] bg-[#161411] px-2.5 py-1 text-xs text-[#f4f1ec] hover:border-[#e87a3d]"
                        >
                          <span className="font-mono text-[10px] text-[#847d73]">{step.node_type}:</span>{' '}
                          {step.label}
                        </button>
                      </React.Fragment>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
            {/* Clean Interactive Radial SVG Neighborhood */}
            <div className="rounded-xl border border-[#2d2923] bg-[#1d1b18] p-4 lg:col-span-7">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-[#f4f1ec]">
                  Local Neighborhood (click any node to recenter)
                </span>
                <span className="font-mono text-[11px] text-[#847d73]">
                  1–2 hop BFS · {pathResult?.neighborhood.neighbors.length ?? 0} neighbors
                </span>
              </div>
              {(() => {
                const center = pathResult?.neighborhood.center;
                const nbrs = (pathResult?.neighborhood.neighbors || []).slice(0, 14);
                if (!center) {
                  return (
                    <div className="py-16 text-center text-xs text-[#847d73]">
                      Build relationships and select a node to render its graph neighborhood.
                    </div>
                  );
                }
                const w = 560;
                const h = 340;
                const cx = w / 2;
                const cy = h / 2;
                const coords = new Map<string, { x: number; y: number }>();
                coords.set(center.key, { x: cx, y: cy });
                nbrs.forEach((n, idx) => {
                  const angle = (2 * Math.PI * idx) / Math.max(1, nbrs.length);
                  const rad = n.depth === 1 ? 115 : 152;
                  coords.set(n.key, {
                    x: cx + rad * Math.cos(angle),
                    y: cy + rad * 0.85 * Math.sin(angle),
                  });
                });
                const edges = (pathResult?.neighborhood.edges || []).filter((e) => {
                  const u = `${e.source_node_type}:${e.source_node_id}`;
                  const v = `${e.target_node_type}:${e.target_node_id}`;
                  return coords.has(u) && coords.has(v);
                });

                return (
                  <div className="mt-3 overflow-x-auto">
                    <svg
                      viewBox={`0 0 ${w} ${h}`}
                      className="h-auto w-full rounded-lg border border-[#2d2923] bg-[#141210]"
                      role="img"
                      aria-label={`Neighborhood graph centered on ${center.label}`}
                    >
                      {edges.map((e) => {
                        const u = coords.get(`${e.source_node_type}:${e.source_node_id}`)!;
                        const v = coords.get(`${e.target_node_type}:${e.target_node_id}`)!;
                        return (
                          <line
                            key={e.id}
                            x1={u.x}
                            y1={u.y}
                            x2={v.x}
                            y2={v.y}
                            stroke={e.scope === '4a' ? '#4ea876' : e.scope === '4b' ? '#e87a3d' : '#5c9ce6'}
                            strokeOpacity={0.45}
                            strokeWidth={1.4}
                          />
                        );
                      })}
                      {nbrs.map((n) => {
                        const p = coords.get(n.key)!;
                        const col = nodeTypeColor(n.node_type);
                        const lbl = n.label.length > 18 ? `${n.label.slice(0, 17)}…` : n.label;
                        return (
                          <g
                            key={n.key}
                            onClick={() => setFromNode(n.key)}
                            className="cursor-pointer"
                          >
                            <circle cx={p.x} cy={p.y} r={9} fill="#1d1b18" stroke={col} strokeWidth={2} />
                            <text
                              x={p.x}
                              y={p.y + 19}
                              textAnchor="middle"
                              fill="#cfc7bc"
                              fontSize="10"
                              fontFamily="ui-sans-serif, system-ui, sans-serif"
                            >
                              {lbl}
                            </text>
                          </g>
                        );
                      })}
                      <g>
                        <circle
                          cx={cx}
                          cy={cy}
                          r={14}
                          fill="#e87a3d"
                          stroke="#f4f1ec"
                          strokeWidth={2}
                        />
                        <text
                          x={cx}
                          y={cy + 25}
                          textAnchor="middle"
                          fill="#f4f1ec"
                          fontSize="11"
                          fontWeight="600"
                          fontFamily="ui-sans-serif, system-ui, sans-serif"
                        >
                          {center.label.length > 26 ? `${center.label.slice(0, 25)}…` : center.label}
                        </text>
                      </g>
                    </svg>
                  </div>
                );
              })()}
            </div>

            {/* Top Degree Centrality Hubs */}
            <div className="rounded-xl border border-[#2d2923] bg-[#1d1b18] p-4 lg:col-span-5">
              <h3 className="text-xs font-semibold text-[#f4f1ec]">Highest-Degree Hubs (graphology-metrics)</h3>
              <div className="mt-3 space-y-2">
                {graphMetrics.top_hubs.map((hub) => (
                  <button
                    key={hub.key}
                    type="button"
                    onClick={() => setFromNode(hub.key)}
                    className={`flex w-full items-center justify-between gap-2 rounded-lg border p-2.5 text-left text-xs transition ${
                      fromNode === hub.key
                        ? 'border-[#e87a3d]/70 bg-[#23201b]'
                        : 'border-[#2d2923] bg-[#161411] hover:border-[#3a342c]'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="truncate font-medium text-[#f4f1ec]">{hub.label}</div>
                      <div className="mt-0.5 font-mono text-[10px] text-[#847d73]">
                        {hub.node_type} · scopes {hub.scopes.join(', ').toUpperCase()}
                      </div>
                    </div>
                    <div className="shrink-0 text-right font-mono text-[11px] tabular-nums">
                      <div className="text-[#e87a3d]">deg {hub.degree}</div>
                      <div className="text-[10px] text-[#847d73]">cent {hub.centrality}</div>
                    </div>
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Tab 5: Audit, Build Runs & Adopted Dependencies */}
      {tab === 'audit' && (
        <div className="mt-5 space-y-5">
          {/* Adopted Batch 4A Dependencies */}
          <div className="rounded-xl border border-[#2d2923] bg-[#1d1b18] p-4">
            <div className="flex items-center gap-2 text-sm font-semibold text-[#f4f1ec]">
              <Layers className="h-4 w-4 text-[#e87a3d]" />
              Adopted Open-Source Dependencies (Stage 4 Batch 4A · Offline ₹0)
            </div>
            <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-2">
              {dependencies.map((dep) => {
                const repoHref = safeHref(dep.repository);
                return (
                  <div key={dep.name} className="rounded-lg border border-[#2d2923] bg-[#161411] p-3 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono font-semibold text-[#f4f1ec]">{dep.name}</span>
                      <span className="font-mono text-[11px] text-[#4ea876]">
                        {dep.license} · {dep.version}
                      </span>
                    </div>
                    <p className="mt-1 text-[11px] leading-relaxed text-[#9d9589]">{dep.purpose}</p>
                    {repoHref && (
                      <a
                        href={repoHref}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="mt-1.5 inline-flex items-center gap-1 font-mono text-[10px] text-[#e87a3d] hover:underline"
                      >
                        Repository <ExternalLink className="h-2.5 w-2.5" />
                      </a>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
            {/* Build Runs */}
            <div className="rounded-xl border border-[#2d2923] bg-[#1d1b18] p-4">
              <div className="flex items-center gap-2 text-xs font-semibold text-[#f4f1ec]">
                <History className="h-3.5 w-3.5 text-[#e87a3d]" />
                Relationship Build Runs
              </div>
              <div className="mt-3 space-y-2">
                {buildRuns.length === 0 ? (
                  <p className="text-xs text-[#847d73]">No build runs recorded yet.</p>
                ) : (
                  buildRuns.map((run) => (
                    <div key={run.id} className="rounded-lg border border-[#2d2923] bg-[#161411] p-2.5 text-xs">
                      <div className="flex items-center justify-between font-mono text-[11px]">
                        <span className="text-[#e87a3d]">
                          Run #{run.id} · scope {run.scope.toUpperCase()}
                        </span>
                        <span className="text-[#847d73]">{run.duration_ms}ms</span>
                      </div>
                      <div className="mt-1 text-[#d2cbc1]">{run.summary}</div>
                      <div className="mt-0.5 font-mono text-[10px] text-[#7c756b]">{formatTs(run.created_at)}</div>
                    </div>
                  ))
                )}
              </div>
            </div>

            {/* Audit Revisions */}
            <div className="rounded-xl border border-[#2d2923] bg-[#1d1b18] p-4">
              <div className="flex items-center gap-2 text-xs font-semibold text-[#f4f1ec]">
                <ShieldCheck className="h-3.5 w-3.5 text-[#4ea876]" />
                Reversible Curation Audit Log
              </div>
              <div className="mt-3 space-y-2">
                {auditLogs.length === 0 ? (
                  <p className="text-xs text-[#847d73]">No manual relationship edits recorded yet.</p>
                ) : (
                  auditLogs.map((a) => (
                    <div key={a.id} className="rounded-lg border border-[#2d2923] bg-[#161411] p-2.5 text-xs">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-[11px] text-[#e87a3d]">
                          #{a.relationship_id} · {a.action}
                        </span>
                        <span className="font-mono text-[10px] text-[#7c756b]">{formatTs(a.created_at)}</span>
                      </div>
                      <div className="mt-1 text-[#f4f1ec]">
                        {a.source_label} → {a.target_label} ({a.relationship_type})
                      </div>
                      {a.note && <div className="mt-0.5 text-[11px] text-[#9d9589]">{a.note}</div>}
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Manual Link Modal */}
      {showCreate && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Create Manual Relationship"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
        >
          <form
            onSubmit={(e) => void handleCreateManual(e)}
            className="w-full max-w-lg rounded-2xl border border-[#3a342c] bg-[#1d1b18] p-5 shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-[#2d2923] pb-3">
              <h2 className="text-sm font-semibold text-[#f4f1ec]">Create Manual Relationship</h2>
              <button
                type="button"
                onClick={() => setShowCreate(false)}
                className="text-[#847d73] hover:text-[#f4f1ec]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 space-y-3 text-xs">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] text-[#9d9589]">Scope</label>
                  <select
                    value={mScope}
                    onChange={(e) => setMScope(e.target.value as '4a' | '4b' | '4c')}
                    className="mt-1 w-full rounded-lg border border-[#2d2923] bg-[#161411] px-2.5 py-1.5 text-xs text-[#f4f1ec]"
                  >
                    <option value="4a">4A · Reel-to-Content</option>
                    <option value="4b">4B · Resource-to-Resource</option>
                    <option value="4c">4C · Source-to-Resource</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] text-[#9d9589]">Relationship Type</label>
                  <input
                    required
                    type="text"
                    value={mType}
                    onChange={(e) => setMType(e.target.value)}
                    placeholder="e.g. depends_on, integrates_with"
                    className="mt-1 w-full rounded-lg border border-[#2d2923] bg-[#161411] px-2.5 py-1.5 font-mono text-xs text-[#f4f1ec]"
                  />
                </div>
              </div>

              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label className="block text-[11px] text-[#9d9589]">Source Type</label>
                  <select
                    value={mSrcType}
                    onChange={(e) => setMSrcType(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-[#2d2923] bg-[#161411] px-2 py-1.5 text-xs text-[#f4f1ec]"
                  >
                    <option value="resource">resource</option>
                    <option value="capture">capture</option>
                    <option value="reel">reel</option>
                    <option value="claim">claim</option>
                    <option value="evidence_citation">evidence_citation</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] text-[#9d9589]">Source ID</label>
                  <input
                    required
                    type="text"
                    value={mSrcId}
                    onChange={(e) => setMSrcId(e.target.value)}
                    placeholder="e.g. 7"
                    className="mt-1 w-full rounded-lg border border-[#2d2923] bg-[#161411] px-2.5 py-1.5 font-mono text-xs text-[#f4f1ec]"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-[#9d9589]">Source Label</label>
                  <input
                    required
                    type="text"
                    value={mSrcLabel}
                    onChange={(e) => setMSrcLabel(e.target.value)}
                    placeholder="Display name"
                    className="mt-1 w-full rounded-lg border border-[#2d2923] bg-[#161411] px-2.5 py-1.5 text-xs text-[#f4f1ec]"
                  />
                </div>
              </div>

              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label className="block text-[11px] text-[#9d9589]">Target Type</label>
                  <select
                    value={mTgtType}
                    onChange={(e) => setMTgtType(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-[#2d2923] bg-[#161411] px-2 py-1.5 text-xs text-[#f4f1ec]"
                  >
                    <option value="resource">resource</option>
                    <option value="transcript">transcript</option>
                    <option value="claim">claim</option>
                    <option value="capture">capture</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] text-[#9d9589]">Target ID</label>
                  <input
                    required
                    type="text"
                    value={mTgtId}
                    onChange={(e) => setMTgtId(e.target.value)}
                    placeholder="e.g. 10"
                    className="mt-1 w-full rounded-lg border border-[#2d2923] bg-[#161411] px-2.5 py-1.5 font-mono text-xs text-[#f4f1ec]"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-[#9d9589]">Target Label</label>
                  <input
                    required
                    type="text"
                    value={mTgtLabel}
                    onChange={(e) => setMTgtLabel(e.target.value)}
                    placeholder="Display name"
                    className="mt-1 w-full rounded-lg border border-[#2d2923] bg-[#161411] px-2.5 py-1.5 text-xs text-[#f4f1ec]"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] text-[#9d9589]">Inverse Label</label>
                  <input
                    type="text"
                    value={mInverse}
                    onChange={(e) => setMInverse(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-[#2d2923] bg-[#161411] px-2.5 py-1.5 font-mono text-xs text-[#f4f1ec]"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-[#9d9589]">Confidence</label>
                  <input
                    type="number"
                    step="0.05"
                    min="0.05"
                    max="1"
                    value={mConf}
                    onChange={(e) => setMConf(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-[#2d2923] bg-[#161411] px-2.5 py-1.5 font-mono text-xs text-[#f4f1ec]"
                  />
                </div>
              </div>

              <label className="flex items-center gap-2 text-[11px] text-[#b9b2a7]">
                <input
                  type="checkbox"
                  checked={mDirectional}
                  onChange={(e) => setMDirectional(e.target.checked)}
                />
                Directional relationship
              </label>

              <div>
                <label className="block text-[11px] text-[#9d9589]">Curator Note</label>
                <input
                  type="text"
                  value={mNote}
                  onChange={(e) => setMNote(e.target.value)}
                  placeholder="Optional justification or citation reference"
                  className="mt-1 w-full rounded-lg border border-[#2d2923] bg-[#161411] px-2.5 py-1.5 text-xs text-[#f4f1ec]"
                />
              </div>
            </div>

            <div className="mt-5 flex justify-end gap-2 border-t border-[#2d2923] pt-3">
              <button
                type="button"
                onClick={() => setShowCreate(false)}
                className="rounded-lg border border-[#2d2923] px-3 py-1.5 text-xs text-[#9d9589]"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={mutating}
                className="rounded-lg bg-[#e87a3d] px-4 py-1.5 text-xs font-semibold text-[#12110f]"
              >
                Save Relationship
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
