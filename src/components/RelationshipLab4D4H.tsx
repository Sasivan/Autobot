import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  CheckCircle2,
  Compass,
  Cpu,
  GitBranch,
  Layers,
  Loader2,
  Network,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  XCircle,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';

export type Batch4BTab = '4d' | '4e' | '4f' | '4g' | '4h';

export interface VerifyCheckResult4B {
  substage: string;
  status: 'passed' | 'partial' | 'failed';
  passed: number;
  total: number;
  checks: Array<{ name: string; ok: boolean; detail: string }>;
}

interface StoredEmbeddingItem {
  id: number;
  entity_key: string;
  node_type: string;
  node_id: string;
  label: string;
  source_table: string;
  text_excerpt: string;
  model_name: string;
  dimensions: number;
  norm: number;
  metadata: Record<string, unknown>;
  updated_at: number;
}

interface SemanticSearchHit {
  entity_key: string;
  node_type: string;
  node_id: string;
  label: string;
  source_table: string;
  text_excerpt: string;
  similarity: number;
}

interface HybridPairItem {
  id?: number;
  pair_key: string;
  source_entity_key: string;
  source_label: string;
  source_node_type: string;
  target_entity_key: string;
  target_label: string;
  target_node_type: string;
  hybrid_score: number;
  semantic_score: number;
  lexical_score: number;
  structural_score: number;
  metadata_score: number;
  factors: {
    matched_terms?: string[];
    shared_neighbors?: string[];
    shortest_path_hops?: number | null;
    same_domain?: string | null;
    same_category?: string | null;
    already_directly_linked?: boolean;
  };
  confidence_tier: string;
}

interface GraphNodeSnap {
  key: string;
  node_type: string;
  node_id: string;
  label: string;
  degree: number;
  centrality: number;
  community: number;
  component_id: number;
  x: number;
  y: number;
  scopes: string[];
}

interface GraphEdgeSnap {
  id: number;
  relationship_key: string;
  scope: string;
  relationship_type: string;
  source: string;
  target: string;
  source_label: string;
  target_label: string;
  is_directional: boolean;
  confidence: number;
  status: string;
  is_manual: boolean;
}

interface CommunityItem {
  community_id: number;
  node_count: number;
  hub_label: string;
  node_types: Record<string, number>;
  top_nodes: Array<{ key: string; label: string; node_type: string; degree: number }>;
}

interface SnapshotPayload {
  nodes_count: number;
  edges_count: number;
  communities_count: number;
  modularity: number;
  density: number;
  components_count: number;
  computed_at?: number | null;
  graph: {
    nodes: GraphNodeSnap[];
    edges: GraphEdgeSnap[];
    communities: CommunityItem[];
    node_types: string[];
    relationship_types: string[];
  };
}

interface DiscoveredCandidateItem {
  id: number;
  candidate_key: string;
  relationship_type: string;
  source_node_type: string;
  source_node_id: string;
  source_label: string;
  target_node_type: string;
  target_node_id: string;
  target_label: string;
  is_directional: boolean;
  discovery_method: 'hybrid_similarity' | 'triadic_closure' | 'community_bridge';
  confidence: number;
  hybrid_score: number;
  semantic_score: number;
  structural_score: number;
  explanation: string;
  factors: Record<string, unknown>;
  supporting_evidence: Array<{ source_table?: string; method?: string; excerpt?: string }>;
  status: 'candidate' | 'promoted' | 'dismissed';
  promoted_relationship_id: number | null;
  has_previous_state: boolean;
  curator_note: string | null;
}

interface ExploreResponse {
  snapshot_meta: {
    nodes_count: number;
    edges_count: number;
    communities_count: number;
    modularity: number;
    density: number;
    components_count: number;
  };
  nodes: GraphNodeSnap[];
  edges: GraphEdgeSnap[];
  communities: CommunityItem[];
  available_node_types: string[];
  available_relationship_types: string[];
  focus_detail: {
    node: GraphNodeSnap | null;
    direct_edges: GraphEdgeSnap[];
    semantic_neighbors: Array<{ entity_key: string; label: string; node_type: string; similarity: number }>;
  } | null;
  path_analysis: {
    mode: 'undirected' | 'directed' | 'all_paths';
    from_key: string;
    to_key: string;
    steps: Array<{
      key: string;
      label: string;
      node_type: string;
      edge_via?: string;
      edge_scope?: string;
      edge_direction?: 'forward' | 'reverse' | 'undirected';
    }>;
    alternative_paths: Array<Array<{ key: string; label: string; edge_via?: string }>>;
    hops: number | null;
  } | null;
}

const COMMUNITY_PALETTE = [
  '#e87a3d',
  '#4ea876',
  '#5c9ce6',
  '#c58af9',
  '#d4a84f',
  '#e06c75',
  '#56b6c2',
  '#a3be8c',
  '#d19a66',
  '#b48ead',
];

function clusterColor(commId: number): string {
  return COMMUNITY_PALETTE[Math.abs(commId) % COMMUNITY_PALETTE.length];
}

function VerificationCard({
  code,
  title,
  subtitle,
  actionNode,
  verifyResult,
  verifying,
  onVerify,
}: {
  code: '4D' | '4E' | '4F' | '4G' | '4H';
  title: string;
  subtitle: string;
  actionNode: React.ReactNode;
  verifyResult?: VerifyCheckResult4B;
  verifying: boolean;
  onVerify: () => void;
}) {
  return (
    <div className="rounded-xl border border-[#2d2923] bg-[#1d1b18] p-4">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 flex-1">
          <h2 className="text-sm font-semibold text-[#f4f1ec]">{title}</h2>
          <p className="mt-1 text-xs leading-relaxed text-[#9d9589]">{subtitle}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {actionNode}
          <button
            type="button"
            disabled={verifying}
            onClick={onVerify}
            className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#4ea876]/45 bg-[#4ea876]/12 px-3 py-1.5 text-xs font-semibold text-[#a5e1be] hover:bg-[#4ea876]/20 disabled:opacity-60"
          >
            {verifying ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ShieldCheck className="h-3.5 w-3.5" />}
            Verify {code}
          </button>
        </div>
      </div>

      {verifyResult && (
        <div className="mt-3.5 border-t border-[#2d2923] pt-3">
          <div className="flex items-center justify-between text-xs font-medium">
            <span className="text-[#f4f1ec]">
              Live Verification · {code} ({verifyResult.passed}/{verifyResult.total} passed)
            </span>
            <span className={verifyResult.status === 'passed' ? 'text-[#4ea876]' : 'text-[#e87a3d]'}>
              {verifyResult.status.toUpperCase()}
            </span>
          </div>
          <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
            {verifyResult.checks.map((chk) => (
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
  );
}

interface RelationshipLab4D4HProps {
  activeTab: Batch4BTab;
  verifyResults: Record<string, VerifyCheckResult4B>;
  verifyingSub: string | null;
  onVerify: (sub: '4D' | '4E' | '4F' | '4G' | '4H') => void;
  onNotify: (kind: 'ok' | 'err', text: string) => void;
  onRefreshParent: () => Promise<void>;
  onSwitchToExplorerCluster: (communityId: number) => void;
  externalClusterFilter: number | null;
}

export function RelationshipLab4D4H({
  activeTab,
  verifyResults,
  verifyingSub,
  onVerify,
  onNotify,
  onRefreshParent,
  onSwitchToExplorerCluster,
  externalClusterFilter,
}: RelationshipLab4D4HProps) {
  // 4D State
  const [embLoading, setEmbLoading] = useState(false);
  const [embIndexing, setEmbIndexing] = useState(false);
  const [embeddings, setEmbeddings] = useState<StoredEmbeddingItem[]>([]);
  const [embByType, setEmbByType] = useState<Record<string, number>>({});
  const [embDiag, setEmbDiag] = useState<{ model_name?: string; dimensions?: number; weights_cached?: boolean }>({});
  const [embTypeFilter, setEmbTypeFilter] = useState('');
  const [embFilterQ, setEmbFilterQ] = useState('');
  const [semQuery, setSemQuery] = useState('local AI workflow tool and web scraping');
  const [semSearching, setSemSearching] = useState(false);
  const [semHits, setSemHits] = useState<SemanticSearchHit[]>([]);

  // 4E State
  const [simLoading, setSimLoading] = useState(false);
  const [simComputing, setSimComputing] = useState(false);
  const [pairs, setPairs] = useState<HybridPairItem[]>([]);
  const [simFilterQ, setSimFilterQ] = useState('');
  const [wSem, setWSem] = useState(0.42);
  const [wLex, setWLex] = useState(0.25);
  const [wStr, setWStr] = useState(0.23);
  const [wMeta, setWMeta] = useState(0.10);
  const [compareInput, setCompareInput] = useState('');
  const [comparing, setComparing] = useState(false);
  const [compareMatches, setCompareMatches] = useState<HybridPairItem[]>([]);

  // 4F State
  const [kgLoading, setKgLoading] = useState(false);
  const [kgBuilding, setKgBuilding] = useState(false);
  const [snapshot, setSnapshot] = useState<SnapshotPayload | null>(null);

  // 4G State
  const [discLoading, setDiscLoading] = useState(false);
  const [discRunning, setDiscRunning] = useState(false);
  const [candidates, setCandidates] = useState<DiscoveredCandidateItem[]>([]);
  const [discStatusF, setDiscStatusF] = useState('');
  const [discMethodF, setDiscMethodF] = useState('');
  const [discQ, setDiscQ] = useState('');
  const [mutatingCandId, setMutatingCandId] = useState<number | null>(null);

  // 4H Explorer State
  const [expLoading, setExpLoading] = useState(false);
  const [exploreData, setExploreData] = useState<ExploreResponse | null>(null);
  const [expScope, setExpScope] = useState('');
  const [expNodeType, setExpNodeType] = useState('');
  const [expRelType, setExpRelType] = useState('');
  const [expComm, setExpComm] = useState<string>('');
  const [expMinConf, setExpMinConf] = useState('0');
  const [expQ, setExpQ] = useState('');
  const [expIncludeRej, setExpIncludeRej] = useState(false);
  const [focusKey, setFocusKey] = useState('');
  const [pathFrom, setPathFrom] = useState('');
  const [pathTo, setPathTo] = useState('');
  const [pathMode, setPathMode] = useState<'undirected' | 'directed' | 'all_paths'>('undirected');
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [dragging, setDragging] = useState<{ startX: number; startY: number; origX: number; origY: number } | null>(null);

  useEffect(() => {
    if (externalClusterFilter !== null) {
      setExpComm(String(externalClusterFilter));
    }
  }, [externalClusterFilter]);

  // ── Data Loaders ────────────────────────────────────────────────────────

  const load4D = useCallback(async () => {
    setEmbLoading(true);
    try {
      const qs = new URLSearchParams();
      if (embTypeFilter) qs.set('node_type', embTypeFilter);
      if (embFilterQ.trim()) qs.set('q', embFilterQ.trim());
      const res = await fetch(`/api/relationship-lab/4d?${qs.toString()}`);
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || 'Failed to load 4D embeddings');
      setEmbeddings(data.embeddings || []);
      setEmbByType(data.by_node_type || {});
      setEmbDiag(data.diagnostics || {});
    } catch (err) {
      onNotify('err', err instanceof Error ? err.message : 'Failed to load 4D data');
    } finally {
      setEmbLoading(false);
    }
  }, [embTypeFilter, embFilterQ, onNotify]);

  const load4E = useCallback(async () => {
    setSimLoading(true);
    try {
      const qs = new URLSearchParams({ limit: '100' });
      if (simFilterQ.trim()) qs.set('q', simFilterQ.trim());
      const res = await fetch(`/api/relationship-lab/4e?${qs.toString()}`);
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || 'Failed to load 4E similarity pairs');
      setPairs(data.pairs || []);
    } catch (err) {
      onNotify('err', err instanceof Error ? err.message : 'Failed to load 4E data');
    } finally {
      setSimLoading(false);
    }
  }, [simFilterQ, onNotify]);

  const load4F = useCallback(async () => {
    setKgLoading(true);
    try {
      const res = await fetch('/api/relationship-lab/4f');
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || 'Failed to load 4F snapshot');
      setSnapshot(data.snapshot || null);
    } catch (err) {
      onNotify('err', err instanceof Error ? err.message : 'Failed to load 4F graph snapshot');
    } finally {
      setKgLoading(false);
    }
  }, [onNotify]);

  const load4G = useCallback(async () => {
    setDiscLoading(true);
    try {
      const qs = new URLSearchParams();
      if (discStatusF) qs.set('status', discStatusF);
      if (discMethodF) qs.set('method', discMethodF);
      if (discQ.trim()) qs.set('q', discQ.trim());
      const res = await fetch(`/api/relationship-lab/4g?${qs.toString()}`);
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || 'Failed to load 4G candidates');
      setCandidates(data.candidates || []);
    } catch (err) {
      onNotify('err', err instanceof Error ? err.message : 'Failed to load 4G candidates');
    } finally {
      setDiscLoading(false);
    }
  }, [discStatusF, discMethodF, discQ, onNotify]);

  const load4H = useCallback(async () => {
    setExpLoading(true);
    try {
      const qs = new URLSearchParams();
      if (expScope) qs.set('scope', expScope);
      if (expNodeType) qs.set('node_type', expNodeType);
      if (expRelType) qs.set('relationship_type', expRelType);
      if (expComm !== '') qs.set('community', expComm);
      if (Number(expMinConf) > 0) qs.set('min_confidence', expMinConf);
      if (expQ.trim()) qs.set('q', expQ.trim());
      if (expIncludeRej) qs.set('include_rejected', '1');
      if (focusKey) qs.set('focus', focusKey);
      if (pathFrom && pathTo) {
        qs.set('from', pathFrom);
        qs.set('to', pathTo);
        qs.set('path_mode', pathMode);
      }
      const res = await fetch(`/api/relationship-lab/4h/explore?${qs.toString()}`);
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || 'Failed to load 4H explorer');
      setExploreData(data);
      if (!focusKey && data.nodes?.length > 0) {
        setFocusKey(data.nodes[0].key);
      }
      if (!pathFrom && data.nodes?.length >= 2) {
        setPathFrom(data.nodes[0].key);
        setPathTo(data.nodes[1].key);
      }
    } catch (err) {
      onNotify('err', err instanceof Error ? err.message : 'Failed to load 4H explorer');
    } finally {
      setExpLoading(false);
    }
  }, [expScope, expNodeType, expRelType, expComm, expMinConf, expQ, expIncludeRej, focusKey, pathFrom, pathTo, pathMode, onNotify]);

  useEffect(() => {
    if (activeTab === '4d') void load4D();
    else if (activeTab === '4e') void load4E();
    else if (activeTab === '4f') void load4F();
    else if (activeTab === '4g') void load4G();
    else if (activeTab === '4h') void load4H();
  }, [activeTab, load4D, load4E, load4F, load4G, load4H]);

  // ── Mutations / Actions ─────────────────────────────────────────────────

  const handleIndex4D = async (force = false) => {
    setEmbIndexing(true);
    try {
      const res = await fetch('/api/relationship-lab/4d/index', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ force }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || 'Embedding indexing failed');
      onNotify(
        'ok',
        `4D Indexed ${data.scanned_docs} docs (+${data.inserted} new, ${data.updated} updated, ${data.skipped_unchanged} unchanged) via ${data.model_used} in ${data.duration_ms}ms.`
      );
      await Promise.all([load4D(), onRefreshParent()]);
    } catch (err) {
      onNotify('err', err instanceof Error ? err.message : 'Indexing failed');
    } finally {
      setEmbIndexing(false);
    }
  };

  const handleSemSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!semQuery.trim()) return;
    setSemSearching(true);
    try {
      const res = await fetch('/api/relationship-lab/4d/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query: semQuery.trim(), node_type: embTypeFilter || undefined, top_k: 10 }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || 'Semantic search failed');
      setSemHits(data.results || []);
      if (data.empty_index) onNotify('err', 'Index 4D embeddings first before running semantic search.');
    } catch (err) {
      onNotify('err', err instanceof Error ? err.message : 'Search failed');
    } finally {
      setSemSearching(false);
    }
  };

  const handleCompute4E = async () => {
    setSimComputing(true);
    try {
      const res = await fetch('/api/relationship-lab/4e/compute', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          weights: { semantic: wSem, lexical: wLex, structural: wStr, metadata: wMeta },
          min_score: 0.22,
          top_k: 100,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || 'Hybrid similarity computation failed');
      onNotify(
        'ok',
        `4E Evaluated ${data.evaluated_pairs} pairs → stored ${data.stored_pairs} (${data.inserted} new, ${data.updated} updated) in ${data.duration_ms}ms.`
      );
      await Promise.all([load4E(), onRefreshParent()]);
    } catch (err) {
      onNotify('err', err instanceof Error ? err.message : 'Compute failed');
    } finally {
      setSimComputing(false);
    }
  };

  const handleCompare4E = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!compareInput.trim()) return;
    setComparing(true);
    try {
      const res = await fetch('/api/relationship-lab/4e/compare', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          query_or_entity_key: compareInput.trim(),
          weights: { semantic: wSem, lexical: wLex, structural: wStr, metadata: wMeta },
          top_k: 10,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || 'Comparison failed');
      setCompareMatches(data.matches || []);
    } catch (err) {
      onNotify('err', err instanceof Error ? err.message : 'Comparison failed');
    } finally {
      setComparing(false);
    }
  };

  const handleBuild4F = async () => {
    setKgBuilding(true);
    try {
      const res = await fetch('/api/relationship-lab/4f/build', { method: 'POST' });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || 'Knowledge graph build failed');
      setSnapshot(data.snapshot || null);
      onNotify(
        'ok',
        `4F Snapshot built: ${data.snapshot.nodes_count} nodes, ${data.snapshot.edges_count} edges, ${data.snapshot.communities_count} Louvain clusters (modularity ${data.snapshot.modularity}) in ${data.duration_ms}ms.`
      );
      await onRefreshParent();
    } catch (err) {
      onNotify('err', err instanceof Error ? err.message : 'Build failed');
    } finally {
      setKgBuilding(false);
    }
  };

  const handleDiscover4G = async () => {
    setDiscRunning(true);
    try {
      const res = await fetch('/api/relationship-lab/4g/discover', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ min_confidence: 0.46, max_candidates: 75 }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || 'Discovery failed');
      onNotify(
        'ok',
        `4G Discovery: generated ${data.generated} candidates (+${data.inserted} new, ${data.updated} updated, ${data.skipped_curated} curated preserved).`
      );
      await Promise.all([load4G(), onRefreshParent()]);
    } catch (err) {
      onNotify('err', err instanceof Error ? err.message : 'Discovery failed');
    } finally {
      setDiscRunning(false);
    }
  };

  const handleMutate4G = async (id: number, action: 'promote' | 'dismiss' | 'restore' | 'revert') => {
    setMutatingCandId(id);
    try {
      const res = await fetch(`/api/relationship-lab/4g/candidates/${id}/${action}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || `Failed to ${action} candidate`);
      onNotify('ok', `Candidate #${id} ${action === 'promote' ? 'promoted to 4G edge' : action} cleanly.`);
      await Promise.all([load4G(), onRefreshParent()]);
    } catch (err) {
      onNotify('err', err instanceof Error ? err.message : 'Action failed');
    } finally {
      setMutatingCandId(null);
    }
  };

  const pathHighlightSet = useMemo(() => {
    const nodeKeys = new Set<string>();
    const edgePairs = new Set<string>();
    const steps = exploreData?.path_analysis?.steps || [];
    for (let i = 0; i < steps.length; i++) {
      nodeKeys.add(steps[i].key);
      if (i > 0) {
        const u = steps[i - 1].key;
        const v = steps[i].key;
        edgePairs.add(`${u}||${v}`);
        edgePairs.add(`${v}||${u}`);
      }
    }
    return { nodeKeys, edgePairs };
  }, [exploreData]);

  // ── Render Active Substage Panel ────────────────────────────────────────

  if (activeTab === '4d') {
    return (
      <div className="mt-5 space-y-5">
        <VerificationCard
          code="4D"
          title="4D · Local Semantic Embeddings (Xenova/bge-small-en-v1.5)"
          subtitle="Encodes resources, reels, captures, and extracted claims into normalized 384-dimensional local ONNX vectors keyed by SHA-256 content_digest for fast incremental updates and zero-cost semantic retrieval."
          verifying={verifyingSub === '4D'}
          verifyResult={verifyResults['4D']}
          onVerify={() => onVerify('4D')}
          actionNode={
            <>
              <button
                type="button"
                disabled={embIndexing}
                onClick={() => void handleIndex4D(false)}
                className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg bg-[#e87a3d] px-3 py-1.5 text-xs font-semibold text-[#12110f] hover:bg-[#f08b53] disabled:opacity-60"
              >
                {embIndexing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Cpu className="h-3.5 w-3.5" />}
                Index Incremental
              </button>
              <button
                type="button"
                disabled={embIndexing}
                onClick={() => void handleIndex4D(true)}
                className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#3a342c] bg-[#161411] px-3 py-1.5 text-xs font-medium text-[#b9b2a7] hover:text-[#f4f1ec] disabled:opacity-60"
              >
                Force Rebuild
              </button>
            </>
          }
        />

        {/* Diagnostics & Node Type Breakdown */}
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
          <div className="rounded-xl border border-[#2d2923] bg-[#1d1b18] p-3">
            <div className="text-[11px] text-[#847d73]">Model (ONNX Local)</div>
            <div className="mt-1 truncate font-mono text-xs font-semibold text-[#f4f1ec]">
              {embDiag.model_name || 'Xenova/bge-small-en-v1.5'}
            </div>
            <div className="mt-0.5 text-[11px] text-[#4ea876]">
              {embDiag.dimensions || 384}-d · {embDiag.weights_cached ? 'cached offline' : 'on-demand cache'}
            </div>
          </div>
          {['resource', 'reel', 'capture', 'claim'].map((nt) => (
            <div key={nt} className="rounded-xl border border-[#2d2923] bg-[#1d1b18] p-3">
              <div className="text-[11px] capitalize text-[#847d73]">{nt} Vectors</div>
              <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-[#f4f1ec]">
                {embByType[nt] ?? 0}
              </div>
              <div className="mt-0.5 text-[11px] text-[#6f685f]">unit L2 norm</div>
            </div>
          ))}
        </div>

        {/* Live Semantic Vector Query Box */}
        <div className="rounded-xl border border-[#2d2923] bg-[#1d1b18] p-4">
          <form onSubmit={(e) => void handleSemSearch(e)} className="flex flex-wrap items-center gap-2.5">
            <div className="relative min-w-[240px] flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#847d73]" />
              <input
                type="text"
                value={semQuery}
                onChange={(e) => setSemQuery(e.target.value)}
                placeholder="Ask or describe concepts to query local 384-d embeddings..."
                className="w-full rounded-lg border border-[#2d2923] bg-[#161411] py-2 pl-8 pr-3 text-xs text-[#f4f1ec] placeholder:text-[#6f685f] focus:border-[#e87a3d] focus:outline-none"
              />
            </div>
            <button
              type="submit"
              disabled={semSearching}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-[#e87a3d] px-3.5 py-2 text-xs font-semibold text-[#12110f] disabled:opacity-60"
            >
              {semSearching ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
              Semantic Search
            </button>
          </form>

          {semHits.length > 0 && (
            <div className="mt-4 grid grid-cols-1 gap-2 md:grid-cols-2">
              {semHits.map((hit) => (
                <div key={hit.entity_key} className="rounded-lg border border-[#2d2923] bg-[#161411] p-3 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate font-semibold text-[#f4f1ec]">{hit.label}</span>
                    <span className="shrink-0 font-mono text-[11px] font-semibold tabular-nums text-[#4ea876]">
                      cos {hit.similarity.toFixed(4)}
                    </span>
                  </div>
                  <div className="mt-0.5 font-mono text-[10px] text-[#e87a3d]">
                    {hit.node_type} · {hit.source_table}
                  </div>
                  <p className="mt-1.5 line-clamp-2 text-[11px] text-[#9d9589]">{hit.text_excerpt}</p>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Stored Embeddings Inventory */}
        <div className="rounded-xl border border-[#2d2923] bg-[#1d1b18] p-4">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#2d2923] pb-3">
            <h3 className="text-xs font-semibold text-[#f4f1ec]">
              Indexed Semantic Entities ({embeddings.length})
            </h3>
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                value={embFilterQ}
                onChange={(e) => setEmbFilterQ(e.target.value)}
                placeholder="Filter indexed entities..."
                className="rounded-lg border border-[#2d2923] bg-[#161411] px-2.5 py-1 text-xs text-[#f4f1ec]"
              />
              <select
                value={embTypeFilter}
                onChange={(e) => setEmbTypeFilter(e.target.value)}
                aria-label="Filter embeddings by entity type"
                className="rounded-lg border border-[#2d2923] bg-[#161411] px-2.5 py-1 text-xs text-[#f4f1ec]"
              >
                <option value="">All types</option>
                <option value="resource">resource</option>
                <option value="reel">reel</option>
                <option value="capture">capture</option>
                <option value="claim">claim</option>
              </select>
            </div>
          </div>

          {embLoading ? (
            <div className="py-10 text-center text-xs text-[#847d73]">Loading indexed vectors...</div>
          ) : embeddings.length === 0 ? (
            <div className="py-10 text-center text-xs text-[#847d73]">
              No semantic vectors indexed yet. Click &ldquo;Index Incremental&rdquo; to encode vault resources, reels, captures, and claims.
            </div>
          ) : (
            <div className="mt-3 max-h-[380px] overflow-y-auto space-y-2 pr-1">
              {embeddings.slice(0, 60).map((emb) => (
                <div key={emb.entity_key} className="rounded-lg border border-[#2d2923] bg-[#161411] p-2.5 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium text-[#f4f1ec]">{emb.label}</span>
                    <span className="font-mono text-[10px] tabular-nums text-[#847d73]">
                      {emb.entity_key} · {emb.dimensions}d · norm {emb.norm.toFixed(3)}
                    </span>
                  </div>
                  <p className="mt-1 truncate text-[11px] text-[#9d9589]">{emb.text_excerpt}</p>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    );
  }

  if (activeTab === '4e') {
    const wTotal = wSem + wLex + wStr + wMeta || 1;
    return (
      <div className="mt-5 space-y-5">
        <VerificationCard
          code="4E"
          title="4E · Explainable Hybrid Similarity (Semantic + MiniSearch BM25 + Graphology)"
          subtitle="Combines 4D cosine similarity, MiniSearch BM25 token overlap, 4A–4C graph neighbor/shortest-path proximity, and domain metadata alignment with customizable weights and full factor transparency."
          verifying={verifyingSub === '4E'}
          verifyResult={verifyResults['4E']}
          onVerify={() => onVerify('4E')}
          actionNode={
            <button
              type="button"
              disabled={simComputing}
              onClick={() => void handleCompute4E()}
              className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg bg-[#e87a3d] px-3 py-1.5 text-xs font-semibold text-[#12110f] hover:bg-[#f08b53] disabled:opacity-60"
            >
              {simComputing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <SlidersHorizontal className="h-3.5 w-3.5" />}
              Compute Similarity Pairs
            </button>
          }
        />

        {/* Weight Controls + Live Query Comparison */}
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
          <div className="rounded-xl border border-[#2d2923] bg-[#1d1b18] p-4 lg:col-span-5 space-y-3">
            <div className="flex items-center justify-between text-xs font-semibold text-[#f4f1ec]">
              <span>Signal Weights (auto-normalized)</span>
              <span className="font-mono text-[11px] text-[#847d73]">sum = 1.00</span>
            </div>
            {(
              [
                { label: 'Semantic Cosine (4D)', val: wSem, set: setWSem },
                { label: 'Lexical BM25 (MiniSearch)', val: wLex, set: setWLex },
                { label: 'Graph Overlap & Path (4A–4C)', val: wStr, set: setWStr },
                { label: 'Domain & Category Metadata', val: wMeta, set: setWMeta },
              ] as const
            ).map((s) => (
              <div key={s.label} className="space-y-1 text-xs">
                <div className="flex justify-between text-[11px]">
                  <span className="text-[#b9b2a7]">{s.label}</span>
                  <span className="font-mono tabular-nums text-[#e87a3d]">
                    {((s.val / wTotal) * 100).toFixed(0)}%
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.05}
                  value={s.val}
                  onChange={(e) => s.set(Number(e.target.value))}
                  aria-label={s.label}
                  className="w-full accent-[#e87a3d]"
                />
              </div>
            ))}
          </div>

          <div className="rounded-xl border border-[#2d2923] bg-[#1d1b18] p-4 lg:col-span-7">
            <div className="text-xs font-semibold text-[#f4f1ec]">Live Hybrid Comparison (Entity Key or Text)</div>
            <form onSubmit={(e) => void handleCompare4E(e)} className="mt-2.5 flex gap-2">
              <input
                type="text"
                value={compareInput}
                onChange={(e) => setCompareInput(e.target.value)}
                placeholder="Enter entity key (e.g. resource:7) or search concept..."
                className="flex-1 rounded-lg border border-[#2d2923] bg-[#161411] px-3 py-1.5 text-xs text-[#f4f1ec] placeholder:text-[#6f685f]"
              />
              <button
                type="submit"
                disabled={comparing}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-[#e87a3d] px-3 py-1.5 text-xs font-semibold text-[#12110f]"
              >
                {comparing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Search className="h-3.5 w-3.5" />}
                Compare
              </button>
            </form>
            {compareMatches.length > 0 && (
              <div className="mt-3 max-h-[210px] overflow-y-auto space-y-1.5 pr-1">
                {compareMatches.map((m) => (
                  <div key={m.pair_key} className="rounded-lg border border-[#2d2923] bg-[#161411] p-2 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate font-medium text-[#f4f1ec]">
                        {m.target_label}{' '}
                        <span className="font-mono text-[10px] text-[#847d73]">({m.target_entity_key})</span>
                      </span>
                      <span className="shrink-0 font-mono text-[11px] font-semibold tabular-nums text-[#e87a3d]">
                        {m.hybrid_score.toFixed(3)}
                      </span>
                    </div>
                    <div className="mt-1 font-mono text-[10px] tabular-nums text-[#9d9589]">
                      sem {m.semantic_score.toFixed(2)} · lex {m.lexical_score.toFixed(2)} · graph {m.structural_score.toFixed(2)} · meta {m.metadata_score.toFixed(2)}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Stored Pairwise Matrix */}
        <div className="rounded-xl border border-[#2d2923] bg-[#1d1b18] p-4">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#2d2923] pb-3">
            <h3 className="text-xs font-semibold text-[#f4f1ec]">
              Top Stored Hybrid Similarity Pairs ({pairs.length})
            </h3>
            <input
              type="text"
              value={simFilterQ}
              onChange={(e) => setSimFilterQ(e.target.value)}
              placeholder="Filter pairs by entity label..."
              className="rounded-lg border border-[#2d2923] bg-[#161411] px-2.5 py-1 text-xs text-[#f4f1ec]"
            />
          </div>

          {simLoading ? (
            <div className="py-10 text-center text-xs text-[#847d73]">Loading hybrid pairs...</div>
          ) : pairs.length === 0 ? (
            <div className="py-10 text-center text-xs text-[#847d73]">
              No hybrid pairs stored yet. Index Stage 4D vectors and click &ldquo;Compute Similarity Pairs&rdquo;.
            </div>
          ) : (
            <div className="mt-3 space-y-2">
              {pairs.slice(0, 40).map((p) => (
                <div key={p.pair_key} className="rounded-lg border border-[#2d2923] bg-[#161411] p-3 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5 font-medium text-[#f4f1ec]">
                      <span>{p.source_label}</span>
                      <span className="font-mono text-[10px] text-[#847d73]">[{p.source_node_type}]</span>
                      <ArrowRight className="h-3 w-3 text-[#e87a3d]" />
                      <span>{p.target_label}</span>
                      <span className="font-mono text-[10px] text-[#847d73]">[{p.target_node_type}]</span>
                    </div>
                    <div className="font-mono text-xs font-semibold tabular-nums text-[#e87a3d]">
                      hybrid {p.hybrid_score.toFixed(3)} ({p.confidence_tier})
                    </div>
                  </div>
                  <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 font-mono text-[11px] tabular-nums text-[#9d9589]">
                    <span>sem: {p.semantic_score.toFixed(3)}</span>
                    <span>lex: {p.lexical_score.toFixed(3)}</span>
                    <span>graph: {p.structural_score.toFixed(3)}</span>
                    <span>meta: {p.metadata_score.toFixed(3)}</span>
                    {p.factors.shortest_path_hops != null && <span>hops: {p.factors.shortest_path_hops}</span>}
                    <span>direct_edge: {p.factors.already_directly_linked ? 'yes' : 'no'}</span>
                  </div>
                  {(p.factors.matched_terms?.length || 0) > 0 && (
                    <div className="mt-1 text-[11px] text-[#847d73]">
                      Matched terms: <span className="text-[#cfc7bc]">{p.factors.matched_terms?.join(', ')}</span>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    );
  }

  if (activeTab === '4f') {
    return (
      <div className="mt-5 space-y-5">
        <VerificationCard
          code="4F"
          title="4F · Unified Knowledge Graph Snapshot (Louvain + ForceAtlas2)"
          subtitle="Assembles all active 4A–4C and promoted 4G edges into a cohesive knowledge graph snapshot with Louvain modularity community clustering, connected components, and reproducible ForceAtlas2 coordinates."
          verifying={verifyingSub === '4F'}
          verifyResult={verifyResults['4F']}
          onVerify={() => onVerify('4F')}
          actionNode={
            <button
              type="button"
              disabled={kgBuilding}
              onClick={() => void handleBuild4F()}
              className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg bg-[#e87a3d] px-3 py-1.5 text-xs font-semibold text-[#12110f] hover:bg-[#f08b53] disabled:opacity-60"
            >
              {kgBuilding ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Network className="h-3.5 w-3.5" />}
              Build Graph Snapshot
            </button>
          }
        />

        {kgLoading ? (
          <div className="rounded-xl border border-[#2d2923] bg-[#1d1b18] py-12 text-center text-xs text-[#847d73]">
            Loading knowledge graph snapshot...
          </div>
        ) : !snapshot ? (
          <div className="rounded-xl border border-[#2d2923] bg-[#1d1b18] p-8 text-center text-xs text-[#847d73]">
            No graph snapshot computed yet. Click &ldquo;Build Graph Snapshot&rdquo; to run Louvain clustering and ForceAtlas2 layout.
          </div>
        ) : (
          <>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
              <div className="rounded-xl border border-[#2d2923] bg-[#1d1b18] p-3">
                <div className="text-[11px] text-[#847d73]">Nodes</div>
                <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-[#f4f1ec]">{snapshot.nodes_count}</div>
              </div>
              <div className="rounded-xl border border-[#2d2923] bg-[#1d1b18] p-3">
                <div className="text-[11px] text-[#847d73]">Active Edges</div>
                <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-[#f4f1ec]">{snapshot.edges_count}</div>
              </div>
              <div className="rounded-xl border border-[#2d2923] bg-[#1d1b18] p-3">
                <div className="text-[11px] text-[#847d73]">Louvain Clusters</div>
                <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-[#e87a3d]">{snapshot.communities_count}</div>
              </div>
              <div className="rounded-xl border border-[#2d2923] bg-[#1d1b18] p-3">
                <div className="text-[11px] text-[#847d73]">Modularity</div>
                <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-[#4ea876]">{snapshot.modularity}</div>
              </div>
              <div className="rounded-xl border border-[#2d2923] bg-[#1d1b18] p-3">
                <div className="text-[11px] text-[#847d73]">Graph Density</div>
                <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-[#f4f1ec]">{snapshot.density}</div>
              </div>
              <div className="rounded-xl border border-[#2d2923] bg-[#1d1b18] p-3">
                <div className="text-[11px] text-[#847d73]">Components</div>
                <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-[#f4f1ec]">{snapshot.components_count}</div>
              </div>
            </div>

            <div className="rounded-xl border border-[#2d2923] bg-[#1d1b18] p-4">
              <div className="flex items-center justify-between border-b border-[#2d2923] pb-3">
                <h3 className="text-xs font-semibold text-[#f4f1ec]">
                  Louvain Community Clusters ({snapshot.graph.communities.length})
                </h3>
                <span className="text-[11px] text-[#847d73]">Click any cluster to inspect in 4H Graph Explorer</span>
              </div>
              <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
                {snapshot.graph.communities.slice(0, 12).map((c) => (
                  <button
                    key={c.community_id}
                    type="button"
                    onClick={() => onSwitchToExplorerCluster(c.community_id)}
                    className="rounded-lg border border-[#2d2923] bg-[#161411] p-3 text-left transition hover:border-[#e87a3d]/70"
                  >
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-semibold text-[#f4f1ec]" style={{ color: clusterColor(c.community_id) }}>
                        Cluster #{c.community_id} · {c.hub_label}
                      </span>
                      <span className="font-mono text-[11px] tabular-nums text-[#847d73]">{c.node_count} nodes</span>
                    </div>
                    <div className="mt-1.5 font-mono text-[10px] text-[#9d9589]">
                      {Object.entries(c.node_types)
                        .map(([k, v]) => `${k}:${v}`)
                        .join(' · ')}
                    </div>
                    <div className="mt-2 truncate text-[11px] text-[#cfc7bc]">
                      Hubs: {c.top_nodes.slice(0, 3).map((n) => n.label).join(', ')}
                    </div>
                  </button>
                ))}
              </div>
            </div>
          </>
        )}
      </div>
    );
  }

  if (activeTab === '4g') {
    return (
      <div className="mt-5 space-y-5">
        <VerificationCard
          code="4G"
          title="4G · Automatic Relationship Discovery & Promotion Workflow"
          subtitle="Discovers implicit candidate links via 4E hybrid similarity, 2-hop triadic bridges, and Louvain community clusters. Promoting creates reversible scope='4g' edges without modifying curated 4A–4C edges."
          verifying={verifyingSub === '4G'}
          verifyResult={verifyResults['4G']}
          onVerify={() => onVerify('4G')}
          actionNode={
            <button
              type="button"
              disabled={discRunning}
              onClick={() => void handleDiscover4G()}
              className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg bg-[#e87a3d] px-3 py-1.5 text-xs font-semibold text-[#12110f] hover:bg-[#f08b53] disabled:opacity-60"
            >
              {discRunning ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
              Discover Candidates
            </button>
          }
        />

        {/* Filters */}
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="relative min-w-[200px] flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#847d73]" />
            <input
              type="text"
              value={discQ}
              onChange={(e) => setDiscQ(e.target.value)}
              placeholder="Filter candidate source, target, or rationale..."
              className="w-full rounded-lg border border-[#2d2923] bg-[#1d1b18] py-1.5 pl-8 pr-3 text-xs text-[#f4f1ec]"
            />
          </div>
          <select
            value={discStatusF}
            onChange={(e) => setDiscStatusF(e.target.value)}
            aria-label="Filter discovered relationships by status"
            className="rounded-lg border border-[#2d2923] bg-[#1d1b18] px-3 py-1.5 text-xs text-[#f4f1ec]"
          >
            <option value="">All statuses</option>
            <option value="candidate">Pending candidate</option>
            <option value="promoted">Promoted (in graph)</option>
            <option value="dismissed">Dismissed</option>
          </select>
          <select
            value={discMethodF}
            onChange={(e) => setDiscMethodF(e.target.value)}
            aria-label="Filter discovered relationships by method"
            className="rounded-lg border border-[#2d2923] bg-[#1d1b18] px-3 py-1.5 text-xs text-[#f4f1ec]"
          >
            <option value="">All discovery methods</option>
            <option value="hybrid_similarity">Hybrid Similarity</option>
            <option value="triadic_closure">Triadic Closure (2-Hop Bridge)</option>
            <option value="community_bridge">Louvain Community Bridge</option>
          </select>
        </div>

        {/* Candidates List */}
        {discLoading ? (
          <div className="rounded-xl border border-[#2d2923] bg-[#1d1b18] py-12 text-center text-xs text-[#847d73]">
            Loading discovered relationship candidates...
          </div>
        ) : candidates.length === 0 ? (
          <div className="rounded-xl border border-[#2d2923] bg-[#1d1b18] p-8 text-center text-xs text-[#847d73]">
            No discovered relationship candidates yet. Run 4D–4F and click &ldquo;Discover Candidates&rdquo;.
          </div>
        ) : (
          <div className="space-y-2.5">
            {candidates.slice(0, 50).map((c) => (
              <div key={c.id} className="rounded-xl border border-[#2d2923] bg-[#1d1b18] p-3.5 text-xs">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2 font-mono text-[11px]">
                      <span className="text-[#e87a3d]">{c.relationship_type}</span>
                      <span className="text-[#6f685f]">·</span>
                      <span className="text-[#5c9ce6]">{c.discovery_method}</span>
                      <span className="text-[#6f685f]">·</span>
                      <span
                        className={
                          c.status === 'promoted'
                            ? 'text-[#4ea876]'
                            : c.status === 'dismissed'
                              ? 'text-[#d45a4f]'
                              : 'text-[#d4a84f]'
                        }
                      >
                        {c.status.toUpperCase()}
                      </span>
                      <span className="font-mono tabular-nums text-[#847d73]">
                        conf {c.confidence.toFixed(2)} · hybrid {c.hybrid_score.toFixed(2)}
                      </span>
                    </div>
                    <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs font-medium text-[#f4f1ec]">
                      <span>{c.source_label}</span>
                      <ArrowRight className="h-3.5 w-3.5 text-[#847d73]" />
                      <span>{c.target_label}</span>
                    </div>
                    <p className="mt-1 text-[11px] leading-relaxed text-[#b9b2a7]">{c.explanation}</p>
                  </div>

                  <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                    {c.status !== 'promoted' && (
                      <button
                        type="button"
                        disabled={mutatingCandId === c.id}
                        onClick={() => void handleMutate4G(c.id, 'promote')}
                        className="rounded-lg border border-[#4ea876]/50 bg-[#4ea876]/15 px-2.5 py-1 text-[11px] font-semibold text-[#a5e1be] hover:bg-[#4ea876]/25"
                      >
                        Promote
                      </button>
                    )}
                    {c.status !== 'dismissed' && (
                      <button
                        type="button"
                        disabled={mutatingCandId === c.id}
                        onClick={() => void handleMutate4G(c.id, 'dismiss')}
                        className="rounded-lg border border-[#d45a4f]/40 bg-[#161411] px-2.5 py-1 text-[11px] text-[#f4b3ad] hover:border-[#d45a4f]"
                      >
                        Dismiss
                      </button>
                    )}
                    {c.status === 'dismissed' && (
                      <button
                        type="button"
                        disabled={mutatingCandId === c.id}
                        onClick={() => void handleMutate4G(c.id, 'restore')}
                        className="rounded-lg border border-[#3a342c] bg-[#161411] px-2.5 py-1 text-[11px] text-[#cfc7bc]"
                      >
                        Restore
                      </button>
                    )}
                    {c.has_previous_state && (
                      <button
                        type="button"
                        disabled={mutatingCandId === c.id}
                        onClick={() => void handleMutate4G(c.id, 'revert')}
                        className="inline-flex items-center gap-1 rounded-lg border border-[#3a342c] bg-[#161411] px-2 py-1 text-[11px] text-[#9d9589] hover:text-[#f4f1ec]"
                      >
                        <RotateCcw className="h-3 w-3" />
                        Revert
                      </button>
                    )}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  }

  // ── 4H: Interactive Knowledge Graph Explorer & Multi-Mode Pathfinder ─────
  const nodes = exploreData?.nodes || [];
  const edges = exploreData?.edges || [];
  const nodePosMap = new Map<string, GraphNodeSnap>(nodes.map((n) => [n.key, n]));

  return (
    <div className="mt-5 space-y-5">
      <VerificationCard
        code="4H"
        title="4H · Knowledge Graph Exploration & Multi-Mode Path Analysis"
        subtitle="Explore ForceAtlas2 clusters interactively with pan/zoom, filter across scopes (4A–4G) and Louvain communities, inspect node neighbors, and trace undirected, directed, or multi-hop paths."
        verifying={verifyingSub === '4H'}
        verifyResult={verifyResults['4H']}
        onVerify={() => onVerify('4H')}
        actionNode={
          <button
            type="button"
            disabled={expLoading}
            onClick={() => void load4H()}
            className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#3a342c] bg-[#161411] px-3 py-1.5 text-xs font-medium text-[#f4f1ec] hover:border-[#e87a3d]/70"
          >
            <RefreshCw className={`h-3.5 w-3.5 text-[#e87a3d] ${expLoading ? 'animate-spin' : ''}`} />
            Refresh Graph
          </button>
        }
      />

      {/* Multi-Facet Filter Bar */}
      <div className="grid grid-cols-2 gap-2.5 rounded-xl border border-[#2d2923] bg-[#1d1b18] p-3.5 sm:grid-cols-3 lg:grid-cols-6">
        <div className="col-span-2 sm:col-span-1">
          <label className="block text-[10px] uppercase tracking-wide text-[#847d73]">Search Nodes</label>
          <input
            type="text"
            value={expQ}
            onChange={(e) => setExpQ(e.target.value)}
            placeholder="Search node label..."
            className="mt-1 w-full rounded-lg border border-[#2d2923] bg-[#161411] px-2.5 py-1.5 text-xs text-[#f4f1ec]"
          />
        </div>
        <div>
          <label className="block text-[10px] uppercase tracking-wide text-[#847d73]">Scope</label>
          <select
            value={expScope}
            onChange={(e) => setExpScope(e.target.value)}
            aria-label="Filter graph by scope"
            className="mt-1 w-full rounded-lg border border-[#2d2923] bg-[#161411] px-2 py-1.5 text-xs text-[#f4f1ec]"
          >
            <option value="">All scopes (4A–4G)</option>
            <option value="4a">4A · Reel-to-Content</option>
            <option value="4b">4B · Resource-to-Resource</option>
            <option value="4c">4C · Source-to-Resource</option>
            <option value="4g">4G · Discovered Promoted</option>
          </select>
        </div>
        <div>
          <label className="block text-[10px] uppercase tracking-wide text-[#847d73]">Node Type</label>
          <select
            value={expNodeType}
            onChange={(e) => setExpNodeType(e.target.value)}
            aria-label="Filter graph by node type"
            className="mt-1 w-full rounded-lg border border-[#2d2923] bg-[#161411] px-2 py-1.5 text-xs text-[#f4f1ec]"
          >
            <option value="">All node types</option>
            {(exploreData?.available_node_types || []).map((nt) => (
              <option key={nt} value={nt}>
                {nt}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className="block text-[10px] uppercase tracking-wide text-[#847d73]">Louvain Cluster</label>
          <select
            value={expComm}
            onChange={(e) => setExpComm(e.target.value)}
            aria-label="Filter graph by Louvain community"
            className="mt-1 w-full rounded-lg border border-[#2d2923] bg-[#161411] px-2 py-1.5 text-xs text-[#f4f1ec]"
          >
            <option value="">All communities</option>
            {(exploreData?.communities || []).map((c) => (
              <option key={c.community_id} value={String(c.community_id)}>
                #{c.community_id} · {c.hub_label} ({c.node_count})
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className="block text-[10px] uppercase tracking-wide text-[#847d73]">Min Confidence</label>
          <select
            value={expMinConf}
            onChange={(e) => setExpMinConf(e.target.value)}
            aria-label="Minimum edge confidence"
            className="mt-1 w-full rounded-lg border border-[#2d2923] bg-[#161411] px-2 py-1.5 text-xs text-[#f4f1ec]"
          >
            <option value="0">Any (≥ 0.00)</option>
            <option value="0.5">Medium (≥ 0.50)</option>
            <option value="0.75">High (≥ 0.75)</option>
            <option value="0.9">Strict (≥ 0.90)</option>
          </select>
        </div>
        <div className="flex items-end pb-1">
          <label className="flex items-center gap-2 text-xs text-[#b9b2a7]">
            <input
              type="checkbox"
              checked={expIncludeRej}
              onChange={(e) => setExpIncludeRej(e.target.checked)}
            />
            Include rejected
          </label>
        </div>
      </div>

      {/* Main Split: Interactive ForceAtlas2 SVG + Node Inspector & Multi-Mode Pathfinder */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        {/* ForceAtlas2 Canvas */}
        <div className="rounded-xl border border-[#2d2923] bg-[#1d1b18] p-4 lg:col-span-8">
          <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 text-xs">
            <div className="flex items-center gap-2 font-semibold text-[#f4f1ec]">
              <Compass className="h-4 w-4 text-[#e87a3d]" />
              <span>
                ForceAtlas2 Interactive Canvas ({nodes.length} nodes · {edges.length} edges)
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                aria-label="Zoom out graph"
                onClick={() => setZoom((z) => Math.max(0.5, Number((z - 0.2).toFixed(2))))}
                className="rounded border border-[#2d2923] bg-[#161411] p-1 text-[#b9b2a7] hover:text-[#f4f1ec]"
              >
                <ZoomOut className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => {
                  setZoom(1);
                  setPan({ x: 0, y: 0 });
                }}
                className="rounded border border-[#2d2923] bg-[#161411] px-2 py-1 font-mono text-[10px] text-[#b9b2a7] hover:text-[#f4f1ec]"
              >
                {(zoom * 100).toFixed(0)}%
              </button>
              <button
                type="button"
                aria-label="Zoom in graph"
                onClick={() => setZoom((z) => Math.min(3.5, Number((z + 0.2).toFixed(2))))}
                className="rounded border border-[#2d2923] bg-[#161411] p-1 text-[#b9b2a7] hover:text-[#f4f1ec]"
              >
                <ZoomIn className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          <div className="overflow-hidden rounded-lg border border-[#2d2923] bg-[#12110f]">
            <svg
              viewBox="0 0 1000 600"
              className="h-[440px] w-full cursor-grab select-none active:cursor-grabbing"
              role="img"
              aria-label="Interactive ForceAtlas2 knowledge graph explorer"
              onMouseDown={(e) =>
                setDragging({ startX: e.clientX, startY: e.clientY, origX: pan.x, origY: pan.y })
              }
              onMouseMove={(e) => {
                if (!dragging) return;
                setPan({
                  x: dragging.origX + (e.clientX - dragging.startX) / zoom,
                  y: dragging.origY + (e.clientY - dragging.startY) / zoom,
                });
              }}
              onMouseUp={() => setDragging(null)}
              onMouseLeave={() => setDragging(null)}
            >
              <g
                transform={`translate(500 300) scale(${zoom}) translate(${-500 + pan.x} ${-300 + pan.y})`}
              >
                {edges.map((e) => {
                  const u = nodePosMap.get(e.source);
                  const v = nodePosMap.get(e.target);
                  if (!u || !v) return null;
                  const onPath = pathHighlightSet.edgePairs.has(`${e.source}||${e.target}`);
                  const touchesFocus = focusKey && (e.source === focusKey || e.target === focusKey);
                  return (
                    <line
                      key={e.id}
                      x1={u.x}
                      y1={u.y}
                      x2={v.x}
                      y2={v.y}
                      stroke={onPath ? '#e87a3d' : touchesFocus ? '#f4f1ec' : e.scope === '4g' ? '#4ea876' : '#6f685f'}
                      strokeOpacity={onPath ? 0.95 : touchesFocus ? 0.72 : 0.25}
                      strokeWidth={onPath ? 2.8 : touchesFocus ? 1.8 : 1}
                    />
                  );
                })}

                {nodes.map((n) => {
                  const isFocus = n.key === focusKey;
                  const onPath = pathHighlightSet.nodeKeys.has(n.key);
                  const r = isFocus ? 11 : Math.min(10, Math.max(4.5, 4 + Math.sqrt(n.degree)));
                  const col = clusterColor(n.community);
                  const showLabel = isFocus || onPath || n.degree >= 6 || nodes.length <= 35;
                  return (
                    <g
                      key={n.key}
                      onClick={(ev) => {
                        ev.stopPropagation();
                        setFocusKey(n.key);
                      }}
                      className="cursor-pointer"
                    >
                      {(isFocus || onPath) && (
                        <circle
                          cx={n.x}
                          cy={n.y}
                          r={r + 4}
                          fill="none"
                          stroke={isFocus ? '#f4f1ec' : '#e87a3d'}
                          strokeWidth={1.6}
                          strokeOpacity={0.85}
                        />
                      )}
                      <circle
                        cx={n.x}
                        cy={n.y}
                        r={r}
                        fill={col}
                        stroke="#12110f"
                        strokeWidth={1.2}
                      />
                      {showLabel && (
                        <text
                          x={n.x}
                          y={n.y - r - 4}
                          textAnchor="middle"
                          fill="#e7e0d6"
                          fontSize={isFocus ? '11' : '9.5'}
                          fontWeight={isFocus ? '600' : '400'}
                          fontFamily="ui-sans-serif, system-ui, sans-serif"
                        >
                          {n.label.length > 22 ? `${n.label.slice(0, 21)}…` : n.label}
                        </text>
                      )}
                    </g>
                  );
                })}
              </g>
            </svg>
          </div>
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#847d73]">
            <span>Drag canvas to pan · Click any node to focus inspector · Colors show Louvain communities</span>
            {expRelType && (
              <button
                type="button"
                onClick={() => setExpRelType('')}
                className="font-mono text-[#e87a3d] hover:underline"
              >
                Clear type filter: {expRelType}
              </button>
            )}
          </div>
        </div>

        {/* Right Column: Path Analysis + Focus Node Inspector */}
        <div className="space-y-4 lg:col-span-4">
          {/* Multi-Mode Path Analysis */}
          <div className="rounded-xl border border-[#2d2923] bg-[#1d1b18] p-4 space-y-2.5 text-xs">
            <div className="flex items-center gap-2 font-semibold text-[#f4f1ec]">
              <GitBranch className="h-3.5 w-3.5 text-[#e87a3d]" />
              Multi-Mode Path Analysis
            </div>
            <div className="grid grid-cols-1 gap-2">
              <select
                value={pathFrom}
                onChange={(e) => setPathFrom(e.target.value)}
                aria-label="Path source node"
                className="w-full rounded-lg border border-[#2d2923] bg-[#161411] px-2.5 py-1.5 text-xs text-[#f4f1ec]"
              >
                <option value="">From node...</option>
                {nodes.slice(0, 120).map((n) => (
                  <option key={n.key} value={n.key}>
                    [{n.node_type}] {n.label}
                  </option>
                ))}
              </select>
              <select
                value={pathTo}
                onChange={(e) => setPathTo(e.target.value)}
                aria-label="Path target node"
                className="w-full rounded-lg border border-[#2d2923] bg-[#161411] px-2.5 py-1.5 text-xs text-[#f4f1ec]"
              >
                <option value="">To node...</option>
                {nodes.slice(0, 120).map((n) => (
                  <option key={n.key} value={n.key}>
                    [{n.node_type}] {n.label}
                  </option>
                ))}
              </select>
              <select
                value={pathMode}
                onChange={(e) => setPathMode(e.target.value as 'undirected' | 'directed' | 'all_paths')}
                aria-label="Path traversal mode"
                className="w-full rounded-lg border border-[#2d2923] bg-[#161411] px-2.5 py-1.5 text-xs text-[#f4f1ec]"
              >
                <option value="undirected">Undirected Shortest Path</option>
                <option value="directed">Directed Arrow-Respecting Path</option>
                <option value="all_paths">All Short Paths (up to 4 hops)</option>
              </select>
            </div>

            {exploreData?.path_analysis && (
              <div className="border-t border-[#2d2923] pt-2.5">
                <div className="font-mono text-[11px] text-[#b9b2a7]">
                  {exploreData.path_analysis.hops !== null
                    ? `Found path in ${exploreData.path_analysis.hops} hop(s) [${exploreData.path_analysis.mode}]`
                    : `No ${exploreData.path_analysis.mode} path between selected nodes`}
                </div>
                {exploreData.path_analysis.steps.length > 0 && (
                  <div className="mt-2 space-y-1">
                    {exploreData.path_analysis.steps.map((s, idx) => (
                      <div key={`${s.key}-${idx}`} className="text-[11px]">
                        {idx > 0 && (
                          <div className="ml-2 font-mono text-[10px] text-[#e87a3d]">
                            ↓ {s.edge_via} ({s.edge_direction}, {s.edge_scope?.toUpperCase()})
                          </div>
                        )}
                        <button
                          type="button"
                          onClick={() => setFocusKey(s.key)}
                          className="rounded border border-[#2d2923] bg-[#161411] px-2 py-0.5 text-left text-[#f4f1ec] hover:border-[#e87a3d]"
                        >
                          {s.label}
                        </button>
                      </div>
                    ))}
                  </div>
                )}
                {(exploreData.path_analysis.alternative_paths || []).length > 1 && (
                  <div className="mt-2 border-t border-[#2d2923] pt-2 text-[10px] text-[#847d73]">
                    Alternative routes found: {exploreData.path_analysis.alternative_paths.length}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Focused Node Inspector */}
          <div className="rounded-xl border border-[#2d2923] bg-[#1d1b18] p-4 text-xs">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 font-semibold text-[#f4f1ec]">
                <Layers className="h-3.5 w-3.5 text-[#5c9ce6]" />
                Node Focus Inspector
              </div>
              {exploreData?.focus_detail?.node && (
                <div className="flex gap-1">
                  <button
                    type="button"
                    onClick={() => setPathFrom(exploreData.focus_detail!.node!.key)}
                    className="rounded border border-[#2d2923] bg-[#161411] px-1.5 py-0.5 font-mono text-[10px] text-[#b9b2a7] hover:text-[#e87a3d]"
                  >
                    Set From
                  </button>
                  <button
                    type="button"
                    onClick={() => setPathTo(exploreData.focus_detail!.node!.key)}
                    className="rounded border border-[#2d2923] bg-[#161411] px-1.5 py-0.5 font-mono text-[10px] text-[#b9b2a7] hover:text-[#e87a3d]"
                  >
                    Set To
                  </button>
                </div>
              )}
            </div>

            {!exploreData?.focus_detail?.node ? (
              <p className="mt-3 text-[11px] text-[#847d73]">
                Click any node in the graph canvas to inspect its community, direct edges, and 4D semantic neighbors.
              </p>
            ) : (
              <div className="mt-3 space-y-3">
                <div>
                  <div className="text-sm font-semibold text-[#f4f1ec]">{exploreData.focus_detail.node.label}</div>
                  <div className="mt-0.5 font-mono text-[10px] tabular-nums text-[#847d73]">
                    {exploreData.focus_detail.node.key} · cluster #{exploreData.focus_detail.node.community} · deg{' '}
                    {exploreData.focus_detail.node.degree}
                  </div>
                </div>

                <div>
                  <div className="text-[11px] font-medium text-[#b9b2a7]">
                    Direct Edges ({exploreData.focus_detail.direct_edges.length})
                  </div>
                  <div className="mt-1 max-h-[120px] overflow-y-auto space-y-1">
                    {exploreData.focus_detail.direct_edges.slice(0, 12).map((de) => (
                      <div key={de.id} className="truncate font-mono text-[10px] text-[#9d9589]">
                        <span className="text-[#e87a3d]">[{de.scope.toUpperCase()}]</span> {de.relationship_type} →{' '}
                        {de.source === exploreData.focus_detail!.node!.key ? de.target_label : de.source_label}
                      </div>
                    ))}
                  </div>
                </div>

                {exploreData.focus_detail.semantic_neighbors.length > 0 && (
                  <div className="border-t border-[#2d2923] pt-2">
                    <div className="text-[11px] font-medium text-[#b9b2a7]">Top 4D Semantic Neighbors</div>
                    <div className="mt-1 space-y-1">
                      {exploreData.focus_detail.semantic_neighbors.slice(0, 5).map((sn) => (
                        <button
                          key={sn.entity_key}
                          type="button"
                          onClick={() => setFocusKey(sn.entity_key)}
                          className="flex w-full items-center justify-between gap-2 text-left text-[11px] text-[#cfc7bc] hover:text-[#e87a3d]"
                        >
                          <span className="truncate">{sn.label}</span>
                          <span className="shrink-0 font-mono text-[10px] tabular-nums text-[#4ea876]">
                            {sn.similarity.toFixed(3)}
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
