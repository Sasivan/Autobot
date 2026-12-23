import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  Loader2,
  RefreshCw,
  RotateCcw,
  Scale,
  Search,
  ShieldCheck,
  XCircle,
} from 'lucide-react';

export interface TrustFactorRow {
  factor: string;
  points: number;
  max_points: number;
  detail: string;
}

export interface TrustAssessmentRow {
  id: number;
  source_key: string;
  registry_id: number | null;
  canonical_name: string;
  source_kind: string;
  domain: string | null;
  source_url: string | null;
  trust_score: number;
  trust_tier: 'high_authority' | 'corroborated' | 'moderate' | 'low_confidence' | 'disputed_or_stale';
  factors: TrustFactorRow[];
  corroboration_stats: {
    supported_claims?: number;
    contradicted_claims?: number;
    mixed_claims?: number;
    insufficient_claims?: number;
    unresolved_conflicts?: number;
    resolved_conflicts?: number;
  };
  citation_count: number;
  last_verified_at: number | null;
  uncertainty_notes: string[];
  assessed_at: number;
}

export interface EvidenceCitationRow {
  id: number;
  citation_key: string;
  registry_id: number | null;
  source_key: string;
  claim_id: number | null;
  evidence_table: string;
  evidence_record_id: string;
  title: string;
  authors: string[];
  publisher: string | null;
  source_type: string;
  published_date: string | null;
  accessed_at: number;
  source_url: string | null;
  doi: string | null;
  license: string | null;
  version_tag: string | null;
  verbatim_excerpt: string;
  location_context: string | null;
  csl: Record<string, unknown>;
  bibtex: string;
  ris: string;
  apa_formatted: string;
}

export interface ContradictionResolutionRow {
  id: number;
  conflict_key: string;
  target_type: string;
  target_id: number;
  subject_name: string;
  summary: string;
  left_position: string;
  right_position: string;
  resolution_status: 'unresolved' | 'keep_left' | 'keep_right' | 'mark_disputed' | 'dismissed';
  preferred_source: string | null;
  rationale: string | null;
  previous_state: Record<string, unknown> | null;
  resolved_at: number | null;
  updated_at: number;
}

export interface TrustOverviewPayload {
  ok: boolean;
  assessments: TrustAssessmentRow[];
  citations: EvidenceCitationRow[];
  conflicts: ContradictionResolutionRow[];
  counts: {
    assessments_total: number;
    avg_trust_score: number;
    by_tier: Record<string, number>;
    citations_total: number;
    conflicts_total: number;
    conflicts_unresolved: number;
    conflicts_resolved: number;
  };
}

interface VerifyCheckResult {
  substage: string;
  status: 'passed' | 'partial' | 'failed';
  passed: number;
  total: number;
  checks: { name: string; ok: boolean; detail: string }[];
}

interface ResearchLab3FPanelProps {
  verifying: boolean;
  verifyResult: VerifyCheckResult | null;
  onVerify: () => void;
  onReloadOverview: () => Promise<void>;
  showToast: (kind: 'ok' | 'warn' | 'err', text: string) => void;
}

function safeHref(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const u = new URL(raw);
    if (u.protocol === 'http:' || u.protocol === 'https:') return u.toString();
  } catch {
    return null;
  }
  return null;
}

function fmtTime(sec: number | null | undefined): string {
  if (!sec) return '—';
  return new Date(sec * 1000).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function tierColor(tier: TrustAssessmentRow['trust_tier']): { label: string; color: string; bar: string } {
  switch (tier) {
    case 'high_authority':
      return { label: 'High authority', color: 'text-[#4ea876]', bar: 'bg-[#4ea876]' };
    case 'corroborated':
      return { label: 'Corroborated', color: 'text-[#73ba92]', bar: 'bg-[#73ba92]' };
    case 'moderate':
      return { label: 'Moderate', color: 'text-[#e2ae52]', bar: 'bg-[#d9a043]' };
    case 'disputed_or_stale':
      return { label: 'Disputed / stale', color: 'text-[#e06a5f]', bar: 'bg-[#d45a4f]' };
    default:
      return { label: 'Low confidence', color: 'text-[#c9b28a]', bar: 'bg-[#8a7657]' };
  }
}

function resolutionLabel(st: ContradictionResolutionRow['resolution_status']): { text: string; color: string } {
  switch (st) {
    case 'keep_left':
      return { text: 'Kept left / canonical', color: 'text-[#4ea876]' };
    case 'keep_right':
      return { text: 'Kept right / alternate', color: 'text-[#73ba92]' };
    case 'mark_disputed':
      return { text: 'Marked disputed', color: 'text-[#e2ae52]' };
    case 'dismissed':
      return { text: 'Dismissed', color: 'text-[#847d73]' };
    default:
      return { text: 'Unresolved', color: 'text-[#e06a5f]' };
  }
}

export const ResearchLab3FPanel: React.FC<ResearchLab3FPanelProps> = ({
  verifying,
  verifyResult,
  onVerify,
  onReloadOverview,
  showToast,
}) => {
  const showToastRef = useRef(showToast);
  showToastRef.current = showToast;
  const onReloadRef = useRef(onReloadOverview);
  onReloadRef.current = onReloadOverview;

  const [data, setData] = useState<TrustOverviewPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [reassessing, setReassessing] = useState(false);
  const [subTab, setSubTab] = useState<'trust' | 'citations' | 'conflicts'>('trust');

  // Trust filters & selection
  const [searchTrust, setSearchTrust] = useState('');
  const [tierFilter, setTierFilter] = useState<'all' | TrustAssessmentRow['trust_tier']>('all');
  const [selectedSourceKey, setSelectedSourceKey] = useState<string | null>(null);

  // Citations filters & format preview
  const [searchCit, setSearchCit] = useState('');
  const [selectedCitationKey, setSelectedCitationKey] = useState<string | null>(null);
  const [citeFormat, setCiteFormat] = useState<'apa' | 'bibtex' | 'csl' | 'ris'>('bibtex');

  // Conflicts queue
  const [conflictFilter, setConflictFilter] = useState<'all' | 'unresolved' | 'resolved'>('all');
  const [busyConflictId, setBusyConflictId] = useState<number | null>(null);
  const [rationaleDrafts, setRationaleDrafts] = useState<Record<number, string>>({});

  const loadData = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const res = await fetch('/api/research-lab/3f');
      if (!res.ok) {
        showToastRef.current('err', `Could not load Stage 3F trust overview (HTTP ${res.status}).`);
        return;
      }
      const json = (await res.json()) as TrustOverviewPayload;
      setData(json);
      setSelectedSourceKey((prev) => {
        if (prev && json.assessments.some((a) => a.source_key === prev)) return prev;
        return json.assessments[0]?.source_key ?? null;
      });
      setSelectedCitationKey((prev) => {
        if (prev && json.citations.some((c) => c.citation_key === prev)) return prev;
        return json.citations[0]?.citation_key ?? null;
      });
    } catch (err) {
      showToastRef.current('err', err instanceof Error ? err.message : 'Failed to load 3F data.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleReassess = async () => {
    setReassessing(true);
    try {
      const res = await fetch('/api/research-lab/3f/reassess', { method: 'POST' });
      const json = (await res.json()) as TrustOverviewPayload & {
        error?: string;
        saved?: { assessments?: number; citations?: number; conflicts?: number };
      };
      if (!res.ok) {
        showToastRef.current('err', json.error || `Trust assessment failed (HTTP ${res.status}).`);
        return;
      }
      setData(json);
      if (json.assessments?.length && !selectedSourceKey) {
        setSelectedSourceKey(json.assessments[0].source_key);
      }
      if (json.citations?.length && !selectedCitationKey) {
        setSelectedCitationKey(json.citations[0].citation_key);
      }
      showToastRef.current(
        'ok',
        `Assessed ${json.saved?.assessments ?? json.counts?.assessments_total ?? 0} source(s), compiled ${json.saved?.citations ?? json.counts?.citations_total ?? 0} citation(s).`,
      );
      await onReloadRef.current();
    } catch (err) {
      showToastRef.current('err', err instanceof Error ? err.message : 'Trust assessment error.');
    } finally {
      setReassessing(false);
    }
  };

  const handleResolveConflict = async (
    cf: ContradictionResolutionRow,
    resolution_status: ContradictionResolutionRow['resolution_status'],
    preferred_source?: string | null,
  ) => {
    setBusyConflictId(cf.id);
    try {
      const res = await fetch('/api/research-lab/3f/resolve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: cf.id,
          resolution_status,
          preferred_source: preferred_source ?? null,
          rationale: (rationaleDrafts[cf.id] ?? cf.rationale ?? '').trim() || null,
        }),
      });
      const json = (await res.json()) as TrustOverviewPayload & { error?: string };
      if (!res.ok) {
        showToastRef.current('err', json.error || `Failed to save decision (HTTP ${res.status}).`);
        return;
      }
      setData(json);
      showToastRef.current(
        'ok',
        resolution_status === 'unresolved'
          ? `Reverted "${cf.subject_name}" to unresolved.`
          : `Recorded decision (${resolution_status}) for "${cf.subject_name}" and updated trust scores.`,
      );
      await onReloadRef.current();
    } catch (err) {
      showToastRef.current('err', err instanceof Error ? err.message : 'Conflict resolution failed.');
    } finally {
      setBusyConflictId(null);
    }
  };

  const copyText = async (label: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      showToastRef.current('ok', `Copied ${label} citation to clipboard.`);
    } catch {
      showToastRef.current('warn', 'Clipboard write unavailable in this browser context.');
    }
  };

  const filteredAssessments = useMemo(() => {
    const list = data?.assessments || [];
    const q = searchTrust.trim().toLowerCase();
    return list.filter((a) => {
      if (tierFilter !== 'all' && a.trust_tier !== tierFilter) return false;
      if (q) {
        const hay = `${a.canonical_name} ${a.source_key} ${a.domain || ''} ${a.source_kind}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [data, searchTrust, tierFilter]);

  const selectedAssessment = useMemo(
    () => filteredAssessments.find((a) => a.source_key === selectedSourceKey) ?? filteredAssessments[0] ?? null,
    [filteredAssessments, selectedSourceKey],
  );

  const filteredCitations = useMemo(() => {
    const list = data?.citations || [];
    const q = searchCit.trim().toLowerCase();
    return list.filter((c) => {
      if (!q) return true;
      const hay = `${c.citation_key} ${c.title} ${c.source_key} ${c.evidence_table} ${c.publisher || ''}`.toLowerCase();
      return hay.includes(q);
    });
  }, [data, searchCit]);

  const selectedCitation = useMemo(
    () => filteredCitations.find((c) => c.citation_key === selectedCitationKey) ?? filteredCitations[0] ?? null,
    [filteredCitations, selectedCitationKey],
  );

  const filteredConflicts = useMemo(() => {
    const list = data?.conflicts || [];
    if (conflictFilter === 'unresolved') return list.filter((c) => c.resolution_status === 'unresolved');
    if (conflictFilter === 'resolved') return list.filter((c) => c.resolution_status !== 'unresolved');
    return list;
  }, [data, conflictFilter]);

  if (loading && !data) {
    return (
      <div className="flex items-center gap-2 rounded-xl border border-[#2d2923] bg-[#1d1b18] p-8 text-xs text-[#9d9589]">
        <Loader2 className="h-4 w-4 animate-spin text-[#e87a3d]" />
        Loading Stage 3F trust assessments, citations, and contradiction queue...
      </div>
    );
  }

  const counts = data?.counts;

  return (
    <div className="space-y-4">
      {/* Header & Controls */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#2d2923] bg-[#1d1b18] p-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <Scale className="h-4 w-4 text-[#e87a3d]" />
            <h2 className="text-sm font-semibold text-[#f4f1ec]">
              Stage 3F · Source Trust, Traceable Citations &amp; Contradiction Queue
            </h2>
          </div>
          <p className="mt-0.5 text-xs text-[#9d9589]">
            Deterministic 6-factor source scoring, open citation exports (BibTeX, CSL-JSON, RIS, APA), and reversible conflict resolution without losing provenance.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void handleReassess()}
            disabled={reassessing}
            className="inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 rounded-lg bg-[#e87a3d] px-3 py-1.5 text-xs font-medium text-[#161412] hover:bg-[#f08b53] disabled:opacity-50"
          >
            {reassessing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
            Assess Trust &amp; Citations
          </button>
          <button
            type="button"
            onClick={onVerify}
            disabled={verifying}
            className="inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 rounded-lg border border-[#3a352e] bg-[#24211c] px-3 py-1.5 text-xs font-medium text-[#f4f1ec] hover:border-[#534b41] disabled:opacity-50"
          >
            {verifying ? <Loader2 className="h-3.5 w-3.5 animate-spin text-[#e87a3d]" /> : <ShieldCheck className="h-3.5 w-3.5 text-[#4ea876]" />}
            Verify 3F
          </button>
        </div>
      </div>

      {/* Stage 3F Dedicated Verification Result */}
      {verifyResult && (
        <section
          aria-label="Stage 3F verification results"
          className="rounded-xl border border-[#2d2923] bg-[#191714] p-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#26221d] pb-2.5">
            <div className="flex items-center gap-2 text-xs font-semibold text-[#f4f1ec]">
              {verifyResult.status === 'passed' ? (
                <CheckCircle2 className="h-4 w-4 text-[#4ea876]" />
              ) : (
                <AlertTriangle className="h-4 w-4 text-[#e2ae52]" />
              )}
              <span>
                Stage 3F Verification: {verifyResult.passed}/{verifyResult.total} checks passed ({verifyResult.status})
              </span>
            </div>
            <span className="font-mono text-[11px] text-[#847d73]">offline rubric &amp; SQLite checks</span>
          </div>
          <ul className="mt-2.5 divide-y divide-[#24211c] text-xs">
            {verifyResult.checks.map((ck) => (
              <li key={ck.name} className="flex flex-wrap items-center justify-between gap-2 py-1.5">
                <span className="flex items-center gap-2 text-[#e6e0d6]">
                  {ck.ok ? (
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[#4ea876]" />
                  ) : (
                    <XCircle className="h-3.5 w-3.5 shrink-0 text-[#d45a4f]" />
                  )}
                  {ck.name}
                </span>
                <span className="font-mono text-[11px] text-[#9d9589]">{ck.detail}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* Metrics Strip */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div className="rounded-xl border border-[#2d2923] bg-[#1d1b18] p-3">
          <div className="text-[11px] text-[#847d73]">Sources Assessed</div>
          <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-[#f4f1ec]">
            {counts?.assessments_total ?? 0}
          </div>
          <div className="text-[11px] text-[#9d9589]">
            Avg score{' '}
            <span className="font-mono tabular-nums text-[#e87a3d]">{counts?.avg_trust_score ?? 0}</span>/100
          </div>
        </div>
        <div className="rounded-xl border border-[#2d2923] bg-[#1d1b18] p-3">
          <div className="text-[11px] text-[#847d73]">High Authority / Corroborated</div>
          <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-[#4ea876]">
            {(counts?.by_tier?.high_authority ?? 0) + (counts?.by_tier?.corroborated ?? 0)}
          </div>
          <div className="text-[11px] text-[#9d9589]">
            Moderate {counts?.by_tier?.moderate ?? 0} · Low/Disputed{' '}
            {(counts?.by_tier?.low_confidence ?? 0) + (counts?.by_tier?.disputed_or_stale ?? 0)}
          </div>
        </div>
        <div className="rounded-xl border border-[#2d2923] bg-[#1d1b18] p-3">
          <div className="text-[11px] text-[#847d73]">Traceable Citations</div>
          <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-[#f4f1ec]">
            {counts?.citations_total ?? 0}
          </div>
          <div className="text-[11px] text-[#9d9589]">BibTeX · CSL-JSON · RIS · APA</div>
        </div>
        <div className="rounded-xl border border-[#2d2923] bg-[#1d1b18] p-3">
          <div className="text-[11px] text-[#847d73]">Contradiction Queue</div>
          <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-[#e2ae52]">
            {counts?.conflicts_unresolved ?? 0}
            <span className="text-xs font-normal text-[#847d73]"> open</span>
          </div>
          <div className="text-[11px] text-[#9d9589]">
            {counts?.conflicts_resolved ?? 0} resolved · {counts?.conflicts_total ?? 0} total
          </div>
        </div>
      </div>

      {/* Sub-navigation + Export Strip */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#2d2923] pb-2">
        <div className="flex flex-wrap gap-1" role="tablist" aria-label="Stage 3F sections">
          {[
            { id: 'trust' as const, label: `Trust Leaderboard (${data?.assessments.length ?? 0})` },
            { id: 'citations' as const, label: `Traceable Citations (${data?.citations.length ?? 0})` },
            { id: 'conflicts' as const, label: `Contradiction Queue (${data?.conflicts.length ?? 0})` },
          ].map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={subTab === t.id}
              onClick={() => setSubTab(t.id)}
              className={`whitespace-nowrap shrink-0 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
                subTab === t.id
                  ? 'bg-[#e87a3d] text-[#161412]'
                  : 'text-[#b9b2a7] hover:bg-[#24211c] hover:text-[#f4f1ec]'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
          <span className="mr-1 text-[#847d73]">Export all:</span>
          {(['bibtex', 'csl', 'ris', 'apa'] as const).map((fmt) => (
            <a
              key={fmt}
              href={`/api/research-lab/3f/export?format=${fmt}&download=1`}
              className="inline-flex items-center gap-1 whitespace-nowrap shrink-0 rounded border border-[#3a352e] bg-[#24211c] px-2 py-1 font-mono text-[#d8d1c7] hover:border-[#e87a3d] hover:text-[#f4f1ec]"
            >
              <Download className="h-3 w-3 text-[#e87a3d]" />
              {fmt.toUpperCase()}
            </a>
          ))}
        </div>
      </div>

      {/* SUBTAB 1: TRUST ASSESSMENT & EXPLAINABLE FACTORS */}
      {subTab === 'trust' && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.25fr)]">
          <div className="rounded-xl border border-[#2d2923] bg-[#1d1b18] p-4">
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative min-w-[160px] flex-1">
                <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-[#736c63]" />
                <input
                  type="text"
                  value={searchTrust}
                  onChange={(e) => setSearchTrust(e.target.value)}
                  placeholder="Filter sources or domains..."
                  aria-label="Filter trust assessments"
                  className="w-full rounded-lg border border-[#332e27] bg-[#141210] py-1.5 pl-8 pr-3 text-xs text-[#f4f1ec] placeholder-[#6f685f] focus:border-[#e87a3d] focus:outline-none"
                />
              </div>
              <select
                value={tierFilter}
                onChange={(e) => setTierFilter(e.target.value as typeof tierFilter)}
                aria-label="Filter by trust tier"
                className="rounded-lg border border-[#332e27] bg-[#141210] px-2.5 py-1.5 text-xs text-[#d8d1c7]"
              >
                <option value="all">All tiers</option>
                <option value="high_authority">High authority</option>
                <option value="corroborated">Corroborated</option>
                <option value="moderate">Moderate</option>
                <option value="low_confidence">Low confidence</option>
                <option value="disputed_or_stale">Disputed / stale</option>
              </select>
            </div>

            {filteredAssessments.length === 0 ? (
              <div className="py-10 text-center text-xs text-[#847d73]">
                No trust assessments yet. Click <span className="text-[#f4f1ec]">Assess Trust &amp; Citations</span> above to evaluate all vault sources.
              </div>
            ) : (
              <ul className="mt-3 max-h-[540px] divide-y divide-[#26221d] overflow-y-auto pr-1">
                {filteredAssessments.map((a) => {
                  const tc = tierColor(a.trust_tier);
                  const active = selectedAssessment?.source_key === a.source_key;
                  return (
                    <li key={a.source_key}>
                      <button
                        type="button"
                        onClick={() => setSelectedSourceKey(a.source_key)}
                        className={`flex w-full items-center justify-between gap-3 px-2.5 py-2.5 text-left transition-colors ${
                          active ? 'bg-[#28231d]' : 'hover:bg-[#221f1a]'
                        }`}
                      >
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-xs font-medium text-[#f4f1ec]">{a.canonical_name}</div>
                          <div className="mt-0.5 truncate text-[11px] text-[#847d73]">
                            {a.source_kind} · {a.domain || a.source_key} · {a.citation_count} cite(s)
                          </div>
                        </div>
                        <div className="shrink-0 text-right">
                          <div className={`font-mono text-xs font-semibold tabular-nums ${tc.color}`}>
                            {a.trust_score.toFixed(1)}
                          </div>
                          <div className="text-[10px] text-[#9d9589]">{tc.label}</div>
                        </div>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          <div className="rounded-xl border border-[#2d2923] bg-[#1d1b18] p-4 sm:p-5">
            {selectedAssessment ? (
              <div className="space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[#26221d] pb-3">
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-[#f4f1ec]">{selectedAssessment.canonical_name}</div>
                    <div className="mt-0.5 break-all font-mono text-[11px] text-[#847d73]">
                      {selectedAssessment.source_key} · {selectedAssessment.source_kind}
                    </div>
                    {safeHref(selectedAssessment.source_url) && (
                      <a
                        href={safeHref(selectedAssessment.source_url)!}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="mt-1 inline-flex items-center gap-1 text-[11px] text-[#e87a3d] hover:underline"
                      >
                        {selectedAssessment.source_url}
                        <ExternalLink className="h-3 w-3" />
                      </a>
                    )}
                  </div>
                  <div className="shrink-0 text-right">
                    <div className={`font-mono text-2xl font-bold tabular-nums ${tierColor(selectedAssessment.trust_tier).color}`}>
                      {selectedAssessment.trust_score.toFixed(1)}
                      <span className="text-xs font-normal text-[#847d73]">/100</span>
                    </div>
                    <div className={`text-[11px] font-medium ${tierColor(selectedAssessment.trust_tier).color}`}>
                      {tierColor(selectedAssessment.trust_tier).label}
                    </div>
                  </div>
                </div>

                <div>
                  <h3 className="mb-2 text-xs font-semibold text-[#f4f1ec]">
                    Explainable Factor Breakdown (6 factors)
                  </h3>
                  <div className="space-y-2.5">
                    {selectedAssessment.factors.map((f) => {
                      const pct = f.max_points > 0 ? Math.min(100, Math.round((f.points / f.max_points) * 100)) : 0;
                      return (
                        <div key={f.factor} className="rounded-lg border border-[#28241e] bg-[#171512] p-2.5">
                          <div className="flex items-center justify-between gap-2 text-xs">
                            <span className="font-medium text-[#e6e0d6]">{f.factor}</span>
                            <span className="font-mono tabular-nums text-[#f4f1ec]">
                              {f.points}/{f.max_points}
                            </span>
                          </div>
                          <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-[#2a2620]">
                            <div
                              className={`h-full ${pct >= 70 ? 'bg-[#4ea876]' : pct >= 45 ? 'bg-[#d9a043]' : 'bg-[#d45a4f]'}`}
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                          <div className="mt-1 text-[11px] text-[#9d9589]">{f.detail}</div>
                        </div>
                      );
                    })}
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2 border-t border-[#26221d] pt-3 text-[11px] sm:grid-cols-3">
                  <div>
                    <span className="text-[#847d73]">Supported claims:</span>{' '}
                    <span className="font-mono text-[#4ea876]">
                      {selectedAssessment.corroboration_stats.supported_claims ?? 0}
                    </span>
                  </div>
                  <div>
                    <span className="text-[#847d73]">Contradicted/Mixed:</span>{' '}
                    <span className="font-mono text-[#e06a5f]">
                      {(selectedAssessment.corroboration_stats.contradicted_claims ?? 0) +
                        (selectedAssessment.corroboration_stats.mixed_claims ?? 0)}
                    </span>
                  </div>
                  <div>
                    <span className="text-[#847d73]">Assessed:</span>{' '}
                    <span className="font-mono text-[#d8d1c7]">{fmtTime(selectedAssessment.assessed_at)}</span>
                  </div>
                </div>

                {selectedAssessment.uncertainty_notes.length > 0 && (
                  <div className="rounded-lg border border-[#3a3022] bg-[#1c1813] p-3 text-[11px] text-[#c9b28a]">
                    <div className="mb-1 font-semibold text-[#e2ae52]">Uncertainty &amp; Caveats</div>
                    <ul className="list-disc space-y-0.5 pl-4">
                      {selectedAssessment.uncertainty_notes.map((n, idx) => (
                        <li key={idx}>{n}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            ) : (
              <div className="py-12 text-center text-xs text-[#847d73]">Select a source to inspect factor breakdown.</div>
            )}
          </div>
        </div>
      )}

      {/* SUBTAB 2: TRACEABLE CITATIONS EXPLORER */}
      {subTab === 'citations' && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.25fr)]">
          <div className="rounded-xl border border-[#2d2923] bg-[#1d1b18] p-4">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-[#736c63]" />
              <input
                type="text"
                value={searchCit}
                onChange={(e) => setSearchCit(e.target.value)}
                placeholder="Search citations by key, title, table..."
                aria-label="Search citations"
                className="w-full rounded-lg border border-[#332e27] bg-[#141210] py-1.5 pl-8 pr-3 text-xs text-[#f4f1ec] placeholder-[#6f685f] focus:border-[#e87a3d] focus:outline-none"
              />
            </div>

            {filteredCitations.length === 0 ? (
              <div className="py-10 text-center text-xs text-[#847d73]">
                No citations compiled yet. Click <span className="text-[#f4f1ec]">Assess Trust &amp; Citations</span> to build citations from Stage 1–3E evidence.
              </div>
            ) : (
              <ul className="mt-3 max-h-[520px] divide-y divide-[#26221d] overflow-y-auto pr-1">
                {filteredCitations.map((c) => {
                  const active = selectedCitation?.citation_key === c.citation_key;
                  return (
                    <li key={c.citation_key}>
                      <button
                        type="button"
                        onClick={() => setSelectedCitationKey(c.citation_key)}
                        className={`w-full px-2.5 py-2.5 text-left transition-colors ${
                          active ? 'bg-[#28231d]' : 'hover:bg-[#221f1a]'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate text-xs font-medium text-[#f4f1ec]">{c.title}</span>
                          <span className="shrink-0 font-mono text-[10px] text-[#e87a3d]">{c.source_type}</span>
                        </div>
                        <div className="mt-0.5 truncate font-mono text-[11px] text-[#847d73]">
                          @{c.citation_key} · {c.evidence_table}:{c.evidence_record_id}
                        </div>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          <div className="rounded-xl border border-[#2d2923] bg-[#1d1b18] p-4 sm:p-5">
            {selectedCitation ? (
              <div className="space-y-4">
                <div className="border-b border-[#26221d] pb-3">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <div className="text-sm font-semibold text-[#f4f1ec]">{selectedCitation.title}</div>
                      <div className="mt-0.5 font-mono text-[11px] text-[#847d73]">
                        Key: {selectedCitation.citation_key} · Source: {selectedCitation.evidence_table}#{selectedCitation.evidence_record_id}
                        {selectedCitation.location_context ? ` · ${selectedCitation.location_context}` : ''}
                      </div>
                    </div>
                    {safeHref(selectedCitation.source_url) && (
                      <a
                        href={safeHref(selectedCitation.source_url)!}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 whitespace-nowrap shrink-0 text-xs text-[#e87a3d] hover:underline"
                      >
                        Source URL <ExternalLink className="h-3 w-3" />
                      </a>
                    )}
                  </div>
                  <blockquote className="mt-2.5 rounded border border-[#2a2620] bg-[#151310] p-2.5 text-xs italic text-[#c8c0b4]">
                    “{selectedCitation.verbatim_excerpt}”
                  </blockquote>
                </div>

                <div>
                  <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap gap-1">
                      {(['bibtex', 'csl', 'ris', 'apa'] as const).map((fmt) => (
                        <button
                          key={fmt}
                          type="button"
                          onClick={() => setCiteFormat(fmt)}
                          className={`rounded px-2.5 py-1 font-mono text-[11px] ${
                            citeFormat === fmt
                              ? 'bg-[#e87a3d] font-medium text-[#161412]'
                              : 'border border-[#332e27] bg-[#141210] text-[#b9b2a7] hover:text-[#f4f1ec]'
                          }`}
                        >
                          {fmt === 'csl' ? 'CSL-JSON' : fmt.toUpperCase()}
                        </button>
                      ))}
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        const txt =
                          citeFormat === 'bibtex'
                            ? selectedCitation.bibtex
                            : citeFormat === 'ris'
                              ? selectedCitation.ris
                              : citeFormat === 'csl'
                                ? JSON.stringify(selectedCitation.csl, null, 2)
                                : selectedCitation.apa_formatted;
                        void copyText(citeFormat.toUpperCase(), txt);
                      }}
                      className="inline-flex items-center gap-1 whitespace-nowrap shrink-0 rounded border border-[#3a352e] bg-[#24211c] px-2.5 py-1 text-[11px] text-[#f4f1ec] hover:border-[#e87a3d]"
                    >
                      <Copy className="h-3 w-3 text-[#e87a3d]" /> Copy
                    </button>
                  </div>

                  <pre className="max-h-[260px] overflow-auto rounded-lg border border-[#2a2620] bg-[#141210] p-3 font-mono text-[11px] leading-relaxed text-[#e6e0d6]">
                    {citeFormat === 'bibtex'
                      ? selectedCitation.bibtex
                      : citeFormat === 'ris'
                        ? selectedCitation.ris
                        : citeFormat === 'csl'
                          ? JSON.stringify(selectedCitation.csl, null, 2)
                          : selectedCitation.apa_formatted}
                  </pre>
                </div>
              </div>
            ) : (
              <div className="py-12 text-center text-xs text-[#847d73]">
                <BookOpen className="mx-auto mb-2 h-5 w-5 text-[#6f685f]" />
                Select a citation to inspect BibTeX, CSL-JSON, RIS, and APA formatting.
              </div>
            )}
          </div>
        </div>
      )}

      {/* SUBTAB 3: REVERSIBLE CONTRADICTION QUEUE */}
      {subTab === 'conflicts' && (
        <div className="space-y-3 rounded-xl border border-[#2d2923] bg-[#1d1b18] p-4 sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#26221d] pb-3">
            <div>
              <h3 className="text-xs font-semibold text-[#f4f1ec]">Contradiction &amp; Discrepancy Resolution Queue</h3>
              <p className="text-[11px] text-[#9d9589]">
                Compare competing evidence positions side by side. Decisions never delete underlying evidence and can be reverted anytime.
              </p>
            </div>
            <div className="flex gap-1">
              {(['all', 'unresolved', 'resolved'] as const).map((f) => (
                <button
                  key={f}
                  type="button"
                  onClick={() => setConflictFilter(f)}
                  className={`rounded-lg px-2.5 py-1 text-xs capitalize ${
                    conflictFilter === f ? 'bg-[#e87a3d] font-medium text-[#161412]' : 'border border-[#332e27] bg-[#141210] text-[#b9b2a7]'
                  }`}
                >
                  {f}
                </button>
              ))}
            </div>
          </div>

          {filteredConflicts.length === 0 ? (
            <div className="py-10 text-center text-xs text-[#847d73]">
              No contradictions match this filter.
            </div>
          ) : (
            <div className="space-y-3">
              {filteredConflicts.map((cf) => {
                const stMeta = resolutionLabel(cf.resolution_status);
                const busy = busyConflictId === cf.id;
                return (
                  <div key={cf.id} className="rounded-lg border border-[#2b2722] bg-[#161411] p-3.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <span className="text-xs font-semibold text-[#f4f1ec]">{cf.subject_name}</span>
                        <span className="mx-1.5 text-[#6f685f]">·</span>
                        <span className="font-mono text-[11px] text-[#847d73]">{cf.conflict_key}</span>
                      </div>
                      <span className={`font-mono text-[11px] font-medium ${stMeta.color}`}>{stMeta.text}</span>
                    </div>
                    <p className="mt-1 text-xs text-[#b9b2a7]">{cf.summary}</p>

                    <div className="mt-2.5 grid grid-cols-1 gap-2 sm:grid-cols-2">
                      <div className="rounded border border-[#2b2722] bg-[#1b1915] p-2.5 text-xs">
                        <div className="mb-0.5 text-[10px] font-medium uppercase tracking-wider text-[#847d73]">
                          Left Position
                        </div>
                        <div className="text-[#e6e0d6]">{cf.left_position}</div>
                      </div>
                      <div className="rounded border border-[#2b2722] bg-[#1b1915] p-2.5 text-xs">
                        <div className="mb-0.5 text-[10px] font-medium uppercase tracking-wider text-[#847d73]">
                          Right Position
                        </div>
                        <div className="text-[#e6e0d6]">{cf.right_position}</div>
                      </div>
                    </div>

                    <div className="mt-2.5 flex flex-wrap items-center gap-2">
                      <input
                        type="text"
                        value={rationaleDrafts[cf.id] ?? cf.rationale ?? ''}
                        onChange={(e) => setRationaleDrafts((prev) => ({ ...prev, [cf.id]: e.target.value }))}
                        placeholder="Optional curator rationale (saved with audit trail)..."
                        aria-label={`Rationale for ${cf.subject_name}`}
                        className="min-w-[200px] flex-1 rounded border border-[#332e27] bg-[#12100e] px-2.5 py-1 text-xs text-[#f4f1ec] placeholder-[#6f685f]"
                      />
                      <div className="flex flex-wrap gap-1.5">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleResolveConflict(cf, 'keep_left', cf.left_position.slice(0, 100))}
                          className="whitespace-nowrap shrink-0 rounded border border-[#4ea876]/40 bg-[#4ea876]/10 px-2.5 py-1 text-[11px] font-medium text-[#4ea876] hover:bg-[#4ea876]/20 disabled:opacity-50"
                        >
                          Keep Left
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleResolveConflict(cf, 'keep_right', cf.right_position.slice(0, 100))}
                          className="whitespace-nowrap shrink-0 rounded border border-[#73ba92]/40 bg-[#73ba92]/10 px-2.5 py-1 text-[11px] font-medium text-[#73ba92] hover:bg-[#73ba92]/20 disabled:opacity-50"
                        >
                          Keep Right
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleResolveConflict(cf, 'mark_disputed', null)}
                          className="whitespace-nowrap shrink-0 rounded border border-[#d9a043]/40 bg-[#d9a043]/10 px-2.5 py-1 text-[11px] font-medium text-[#e2ae52] hover:bg-[#d9a043]/20 disabled:opacity-50"
                        >
                          Mark Disputed
                        </button>
                        {cf.resolution_status !== 'unresolved' && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleResolveConflict(cf, 'unresolved', null)}
                            className="inline-flex items-center gap-1 whitespace-nowrap shrink-0 rounded border border-[#3a352e] bg-[#24211c] px-2.5 py-1 text-[11px] text-[#d8d1c7] hover:border-[#e87a3d] disabled:opacity-50"
                          >
                            <RotateCcw className="h-3 w-3" />
                            Revert
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
