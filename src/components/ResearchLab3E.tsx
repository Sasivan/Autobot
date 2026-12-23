import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  ExternalLink,
  Filter,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  Scale,
  ShieldCheck,
  Sparkles,
  Trash2,
  XCircle,
} from 'lucide-react';

export interface StructuredSlot {
  slot_kind: string;
  key: string;
  value: string;
  normalized: string;
}

export interface EvidenceMatchItem {
  evidence_id: string;
  source_kind: string;
  source_table: string;
  source_record_id: string;
  source_url: string | null;
  subject_name: string;
  location_context: string;
  independence_group: string;
  stance: 'supporting' | 'contradicting' | 'same_origin_echo' | 'duplicate_copy' | 'weak_overlap';
  lexical_score: number;
  edit_similarity: number;
  excerpt: string;
  slot_comparison: string | null;
  reason: string;
}

export interface ClaimVerificationEntry {
  id: number;
  claim_id: number;
  verdict: 'supported' | 'contradicted' | 'mixed' | 'insufficient_evidence' | 'unverified';
  confidence: number;
  supporting_groups: number;
  contradicting_groups: number;
  same_origin_count: number;
  duplicate_count: number;
  insufficient_count: number;
  evidence_matches: EvidenceMatchItem[];
  reasoning_steps: string[];
  uncertainty_notes: string[];
  cache_key: string | null;
  cache_expires_at: number | null;
  verified_at: number;
  processing_ms: number;
  is_offline_only: boolean;
}

export interface ClaimItem {
  id: number;
  claim_key: string;
  registry_id: number | null;
  subject_name: string;
  claim_text: string;
  exact_source_text: string;
  claim_type: string;
  polarity: 'affirmative' | 'negative' | 'qualified';
  source_kind: string;
  source_table: string;
  source_record_id: string | null;
  source_url: string | null;
  independence_group: string;
  location_context: string | null;
  extraction_method: string;
  extraction_confidence: number;
  structured_slot: StructuredSlot | null;
  provenance: Record<string, unknown>;
  verification_status: 'supported' | 'contradicted' | 'mixed' | 'insufficient_evidence' | 'unverified';
  verification_confidence: number | null;
  verification_explanation: string | null;
  supporting_groups: number;
  contradicting_groups: number;
  duplicate_evidence_count: number;
  same_origin_count: number;
  is_synthetic: boolean;
  extracted_at: number;
  last_verified_at: number | null;
  latest_verification?: ClaimVerificationEntry | null;
}

export interface ClaimsOverviewData {
  ok: boolean;
  claims: ClaimItem[];
  counts: {
    total: number;
    real: number;
    synthetic: number;
    verifications_total: number;
    by_status: Record<string, number>;
    by_type: Record<string, number>;
    by_source: Record<string, number>;
  };
  source_inventory: Record<string, number>;
}

interface VerifyCheckResult {
  substage: string;
  status: 'passed' | 'partial' | 'failed';
  passed: number;
  total: number;
  checks: { name: string; ok: boolean; detail: string }[];
}

interface ResearchLab3EPanelProps {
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

function verdictMeta(status: string): { label: string; text: string; border: string; bg: string } {
  switch (status) {
    case 'supported':
      return { label: 'Supported', text: 'text-[#4ea876]', border: 'border-[#4ea876]/40', bg: 'bg-[#4ea876]/10' };
    case 'contradicted':
      return { label: 'Contradicted', text: 'text-[#e06a5f]', border: 'border-[#d45a4f]/40', bg: 'bg-[#d45a4f]/10' };
    case 'mixed':
      return { label: 'Mixed', text: 'text-[#e2ae52]', border: 'border-[#d9a043]/40', bg: 'bg-[#d9a043]/10' };
    case 'insufficient_evidence':
      return { label: 'Insufficient evidence', text: 'text-[#c9b28a]', border: 'border-[#8a7657]/40', bg: 'bg-[#8a7657]/10' };
    default:
      return { label: 'Unverified', text: 'text-[#9d9589]', border: 'border-[#3a352e]', bg: 'bg-[#26221d]' };
  }
}

function stanceLabel(stance: EvidenceMatchItem['stance']): { label: string; color: string } {
  switch (stance) {
    case 'supporting':
      return { label: 'Supporting (independent)', color: 'text-[#4ea876]' };
    case 'contradicting':
      return { label: 'Contradicting (independent)', color: 'text-[#e06a5f]' };
    case 'same_origin_echo':
      return { label: 'Same-origin echo (excluded)', color: 'text-[#c9b28a]' };
    case 'duplicate_copy':
      return { label: 'Duplicate copy (excluded)', color: 'text-[#a59d91]' };
    default:
      return { label: 'Weak overlap', color: 'text-[#847d73]' };
  }
}

export const ResearchLab3EPanel: React.FC<ResearchLab3EPanelProps> = ({
  verifying,
  verifyResult,
  onVerify,
  onReloadOverview,
  showToast,
}) => {
  const [data, setData] = useState<ClaimsOverviewData | null>(null);
  const [loading, setLoading] = useState(true);
  const [extracting, setExtracting] = useState(false);
  const [verifyingAll, setVerifyingAll] = useState(false);
  const [verifyingId, setVerifyingId] = useState<number | null>(null);
  const [deletingId, setDeletingId] = useState<number | null>(null);
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [includeSynthetic, setIncludeSynthetic] = useState(true);
  const [includeEvidenceMap, setIncludeEvidenceMap] = useState(false);
  const [search, setSearch] = useState('');
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [history, setHistory] = useState<ClaimVerificationEntry[]>([]);
  const [showCustomForm, setShowCustomForm] = useState(false);

  // Custom / synthetic test claim form
  const [cSubject, setCSubject] = useState('');
  const [cText, setCText] = useState('');
  const [cSourceText, setCSourceText] = useState('');
  const [cUrl, setCUrl] = useState('');
  const [cType, setCType] = useState('');
  const [cSynth, setCSynth] = useState(true);
  const [creating, setCreating] = useState(false);

  const showToastRef = React.useRef(showToast);
  useEffect(() => {
    showToastRef.current = showToast;
  }, [showToast]);

  const loadClaims = useCallback(async (silent = false) => {
    if (!silent) setLoading((prev) => prev || data === null);
    try {
      const res = await fetch(`/api/research-lab/3e?include_synthetic=${includeSynthetic}`);
      if (!res.ok) return;
      const json = (await res.json()) as ClaimsOverviewData;
      setData(json);
      setSelectedId((prev) => {
        if (prev && json.claims.some((c) => c.id === prev)) return prev;
        return json.claims[0]?.id ?? null;
      });
    } catch (err) {
      showToastRef.current('err', err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [includeSynthetic]);

  useEffect(() => {
    void loadClaims(false);
  }, [loadClaims]);

  const filteredClaims = useMemo(() => {
    if (!data) return [];
    const q = search.trim().toLowerCase();
    return data.claims.filter((c) => {
      if (statusFilter !== 'all' && c.verification_status !== statusFilter) return false;
      if (!includeSynthetic && c.is_synthetic) return false;
      if (q) {
        const hay = `${c.subject_name} ${c.claim_text} ${c.source_kind} ${c.claim_type} ${c.independence_group}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [data, statusFilter, includeSynthetic, search]);

  const activeClaim = useMemo(
    () => filteredClaims.find((c) => c.id === selectedId) ?? filteredClaims[0] ?? null,
    [filteredClaims, selectedId],
  );

  const activeClaimId = activeClaim?.id ?? null;
  const activeClaimVerifiedAt = activeClaim?.last_verified_at ?? null;

  useEffect(() => {
    if (!activeClaimId) {
      setHistory([]);
      return;
    }
    let active = true;
    fetch(`/api/research-lab/3e/claims/${activeClaimId}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        if (active && j?.history) setHistory(j.history);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [activeClaimId, activeClaimVerifiedAt]);

  const handleExtract = async () => {
    setExtracting(true);
    try {
      const res = await fetch('/api/research-lab/3e/extract', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ include_evidence_map: includeEvidenceMap, max_claims: 90 }),
      });
      const json = await res.json();
      if (!res.ok || !json.ok) {
        showToast('err', json.error || 'Claim extraction failed.');
        return;
      }
      showToast('ok', `Extracted ${json.extracted} claim(s) (+${json.inserted} new, ${json.updated} updated).`);
      await Promise.all([loadClaims(true), onReloadOverview()]);
    } catch (err) {
      showToast('err', err instanceof Error ? err.message : String(err));
    } finally {
      setExtracting(false);
    }
  };

  const handleVerifyAll = async (force = false) => {
    setVerifyingAll(true);
    try {
      const res = await fetch('/api/research-lab/3e/verify-all', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ force }),
      });
      const json = await res.json();
      if (!res.ok || !json.ok) {
        showToast('err', json.error || 'Batch verification failed.');
        return;
      }
      showToast(
        'ok',
        `Verified ${json.verified_count} claim(s) (${json.cached_count} cached) across ${json.corpus_size} local evidence records.`,
      );
      await Promise.all([loadClaims(true), onReloadOverview()]);
    } catch (err) {
      showToast('err', err instanceof Error ? err.message : String(err));
    } finally {
      setVerifyingAll(false);
    }
  };

  const handleVerifyOne = async (id: number, force = false) => {
    setVerifyingId(id);
    try {
      const res = await fetch(`/api/research-lab/3e/claims/${id}/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ force }),
      });
      const json = await res.json();
      if (!res.ok || !json.ok) {
        showToast('err', json.error || 'Verification failed.');
        return;
      }
      showToast(
        'ok',
        json.cached
          ? `Cache hit: ${json.verification?.verdict} (unchanged local corpus).`
          : `Verified: ${json.verification?.verdict} (+${json.verification?.supporting_groups}/-${json.verification?.contradicting_groups}).`,
      );
      await Promise.all([loadClaims(true), onReloadOverview()]);
    } catch (err) {
      showToast('err', err instanceof Error ? err.message : String(err));
    } finally {
      setVerifyingId(null);
    }
  };

  const handleCreateCustom = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!cSubject.trim() || !cText.trim()) return;
    setCreating(true);
    try {
      const res = await fetch('/api/research-lab/3e/claims', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          subject_name: cSubject.trim(),
          claim_text: cText.trim(),
          exact_source_text: cSourceText.trim() || cText.trim(),
          source_url: cUrl.trim() || null,
          claim_type: cType || undefined,
          is_synthetic: cSynth,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.ok) {
        showToast('err', json.error || 'Could not add claim.');
        return;
      }
      const newId = json.id;
      setCSubject('');
      setCText('');
      setCSourceText('');
      setCUrl('');
      setCType('');
      setShowCustomForm(false);
      await loadClaims(true);
      if (newId) {
        setSelectedId(newId);
        await handleVerifyOne(newId, true);
      }
    } catch (err) {
      showToast('err', err instanceof Error ? err.message : String(err));
    } finally {
      setCreating(false);
    }
  };

  const handleDelete = async (id: number) => {
    setDeletingId(id);
    try {
      const res = await fetch(`/api/research-lab/3e/claims/${id}`, { method: 'DELETE' });
      if (!res.ok) {
        showToast('err', 'Could not delete claim.');
        return;
      }
      if (selectedId === id) setSelectedId(null);
      showToast('ok', 'Claim removed.');
      await Promise.all([loadClaims(true), onReloadOverview()]);
    } catch (err) {
      showToast('err', err instanceof Error ? err.message : String(err));
    } finally {
      setDeletingId(null);
    }
  };

  const handleClearSynthetic = async () => {
    try {
      const res = await fetch('/api/research-lab/3e/synthetic', { method: 'DELETE' });
      const json = await res.json();
      if (res.ok && json.ok) {
        showToast('ok', `Cleared ${json.deleted ?? 0} synthetic test fixture claim(s).`);
        await Promise.all([loadClaims(true), onReloadOverview()]);
      }
    } catch (err) {
      showToast('err', err instanceof Error ? err.message : String(err));
    }
  };

  const latest = activeClaim?.latest_verification ?? null;
  const counts = data?.counts;

  const groupedMatches = useMemo(() => {
    const groups: Record<EvidenceMatchItem['stance'], EvidenceMatchItem[]> = {
      supporting: [],
      contradicting: [],
      same_origin_echo: [],
      duplicate_copy: [],
      weak_overlap: [],
    };
    for (const m of latest?.evidence_matches || []) {
      groups[m.stance]?.push(m);
    }
    return groups;
  }, [latest]);

  return (
    <div className="space-y-5">
      {/* Toolbar & Actions */}
      <section className="rounded-xl border border-[#2d2923] bg-[#1d1b18] p-4">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div className="min-w-0">
            <h2 className="flex items-center gap-2 text-sm font-semibold text-[#f4f1ec]">
              <Scale className="h-4 w-4 text-[#e87a3d]" />
              Claim Extraction &amp; Offline Verification
            </h2>
            <p className="mt-1 text-xs text-[#9d9589]">
              Extracts atomic claims with verbatim provenance across captures, repos, inspections, and research dossiers, then verifies offline using MiniSearch, compromise, and fastest-levenshtein. Repetition and same-origin echoes never count as independent proof.
            </p>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={extracting}
              onClick={() => void handleExtract()}
              className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg bg-[#e87a3d] px-3 py-2 text-xs font-medium text-[#12110f] transition hover:bg-[#f08b53] disabled:opacity-60 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#e87a3d]"
            >
              {extracting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
              Extract from Vault
            </button>
            <button
              type="button"
              disabled={verifyingAll || !counts?.total}
              onClick={() => void handleVerifyAll(false)}
              className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#3a352e] bg-[#12110f] px-3 py-2 text-xs font-medium text-[#f4f1ec] transition hover:border-[#e87a3d]/60 disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#e87a3d]"
            >
              {verifyingAll ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5 text-[#e87a3d]" />}
              Verify All
            </button>
            <button
              type="button"
              disabled={verifying}
              onClick={onVerify}
              className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#3a352e] bg-[#12110f] px-3 py-2 text-xs font-medium text-[#d8d1c7] transition hover:border-[#e87a3d]/60 disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#e87a3d]"
            >
              {verifying ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ShieldCheck className="h-3.5 w-3.5 text-[#e87a3d]" />}
              Verify 3E
            </button>
          </div>
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-[#26221d] pt-3 text-xs text-[#9d9589]">
          <label className="inline-flex cursor-pointer items-center gap-1.5">
            <input
              type="checkbox"
              checked={includeEvidenceMap}
              onChange={(e) => setIncludeEvidenceMap(e.target.checked)}
              className="accent-[#e87a3d]"
            />
            Include Stage 2F evidence snippets on extract
          </label>
          <label className="inline-flex cursor-pointer items-center gap-1.5">
            <input
              type="checkbox"
              checked={includeSynthetic}
              onChange={(e) => setIncludeSynthetic(e.target.checked)}
              className="accent-[#e87a3d]"
            />
            Show synthetic test claims ({counts?.synthetic ?? 0})
          </label>
          <button
            type="button"
            onClick={() => setShowCustomForm((v) => !v)}
            className="inline-flex items-center gap-1 text-[#e87a3d] hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-[#e87a3d]"
          >
            <Plus className="h-3.5 w-3.5" />
            Add / Test Custom Claim
            {showCustomForm ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
          </button>
          {(counts?.synthetic ?? 0) > 0 && (
            <button
              type="button"
              onClick={() => void handleClearSynthetic()}
              className="inline-flex items-center gap-1 text-[#9d9589] hover:text-[#e06a5f]"
            >
              <Trash2 className="h-3 w-3" />
              Clear synthetic
            </button>
          )}
        </div>

        {/* Custom Claim Test Form */}
        {showCustomForm && (
          <form onSubmit={(e) => void handleCreateCustom(e)} className="mt-3 grid gap-3 rounded-lg border border-[#2d2923] bg-[#12110f] p-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-[11px] text-[#9d9589]">Subject / Resource</label>
              <input
                required
                value={cSubject}
                onChange={(e) => setCSubject(e.target.value)}
                placeholder="e.g. SYSTRAN/faster-whisper"
                className="w-full rounded-lg border border-[#332f29] bg-[#1d1b18] px-3 py-1.5 text-xs text-[#f4f1ec] placeholder-[#6f685f] focus:border-[#e87a3d] focus:outline-none"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] text-[#9d9589]">Claim Type (optional auto-detect)</label>
              <select
                value={cType}
                onChange={(e) => setCType(e.target.value)}
                className="w-full rounded-lg border border-[#332f29] bg-[#1d1b18] px-3 py-1.5 text-xs text-[#f4f1ec] focus:border-[#e87a3d] focus:outline-none"
              >
                <option value="">Auto-detect</option>
                <option value="license">license</option>
                <option value="version">version</option>
                <option value="capability">capability</option>
                <option value="pricing">pricing</option>
                <option value="activity">activity</option>
                <option value="requirement">requirement</option>
                <option value="statistic">statistic</option>
                <option value="general">general</option>
              </select>
            </div>
            <div className="sm:col-span-2">
              <label className="mb-1 block text-[11px] text-[#9d9589]">Claim Statement</label>
              <input
                required
                value={cText}
                onChange={(e) => setCText(e.target.value)}
                placeholder="e.g. SYSTRAN/faster-whisper latest release is version 1.2.1."
                className="w-full rounded-lg border border-[#332f29] bg-[#1d1b18] px-3 py-1.5 text-xs text-[#f4f1ec] placeholder-[#6f685f] focus:border-[#e87a3d] focus:outline-none"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] text-[#9d9589]">Exact Source Text (optional)</label>
              <input
                value={cSourceText}
                onChange={(e) => setCSourceText(e.target.value)}
                placeholder="Defaults to claim statement"
                className="w-full rounded-lg border border-[#332f29] bg-[#1d1b18] px-3 py-1.5 text-xs text-[#f4f1ec] placeholder-[#6f685f] focus:border-[#e87a3d] focus:outline-none"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] text-[#9d9589]">Source URL (public http/https, optional)</label>
              <input
                value={cUrl}
                onChange={(e) => setCUrl(e.target.value)}
                placeholder="https://example.org/source"
                className="w-full rounded-lg border border-[#332f29] bg-[#1d1b18] px-3 py-1.5 text-xs text-[#f4f1ec] placeholder-[#6f685f] focus:border-[#e87a3d] focus:outline-none"
              />
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3 sm:col-span-2">
              <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-[#9d9589]">
                <input type="checkbox" checked={cSynth} onChange={(e) => setCSynth(e.target.checked)} className="accent-[#e87a3d]" />
                Mark as synthetic test fixture
              </label>
              <button
                type="submit"
                disabled={creating}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#e87a3d] px-3.5 py-1.5 text-xs font-medium text-[#12110f] disabled:opacity-60"
              >
                {creating ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
                Save &amp; Verify
              </button>
            </div>
          </form>
        )}
      </section>

      {/* Stage 3E Verification Results */}
      {verifyResult && (
        <section className="rounded-xl border border-[#2d2923] bg-[#1d1b18] p-4">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#26221d] pb-2.5">
            <h3 className="text-xs font-semibold text-[#f4f1ec]">Stage 3E Verification</h3>
            <span className={`font-mono text-xs ${verifyResult.status === 'passed' ? 'text-[#4ea876]' : 'text-[#d9a043]'}`}>
              {verifyResult.passed}/{verifyResult.total} passed · {verifyResult.status}
            </span>
          </div>
          <ul className="mt-2.5 divide-y divide-[#26221d] text-xs">
            {verifyResult.checks.map((ck) => (
              <li key={ck.name} className="flex flex-col gap-1 py-2 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
                <span className="flex min-w-0 items-center gap-2 text-[#f4f1ec]">
                  {ck.ok ? (
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[#4ea876]" />
                  ) : (
                    <XCircle className="h-3.5 w-3.5 shrink-0 text-[#d45a4f]" />
                  )}
                  <span className="break-words">{ck.name}</span>
                </span>
                <span className="break-all font-mono text-[11px] text-[#847d73] sm:text-right">{ck.detail}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* Verdict Summary Counts */}
      {counts && (
        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-6">
          {[
            { key: 'all', label: 'All Claims', val: counts.total, color: 'text-[#f4f1ec]' },
            { key: 'supported', label: 'Supported', val: counts.by_status.supported ?? 0, color: 'text-[#4ea876]' },
            { key: 'contradicted', label: 'Contradicted', val: counts.by_status.contradicted ?? 0, color: 'text-[#e06a5f]' },
            { key: 'mixed', label: 'Mixed', val: counts.by_status.mixed ?? 0, color: 'text-[#e2ae52]' },
            { key: 'insufficient_evidence', label: 'Insufficient', val: counts.by_status.insufficient_evidence ?? 0, color: 'text-[#c9b28a]' },
            { key: 'unverified', label: 'Unverified', val: counts.by_status.unverified ?? 0, color: 'text-[#9d9589]' },
          ].map((b) => (
            <button
              key={b.key}
              type="button"
              onClick={() => setStatusFilter(b.key)}
              className={`rounded-xl border px-3 py-2.5 text-left transition focus:outline-none focus-visible:ring-2 focus-visible:ring-[#e87a3d] ${
                statusFilter === b.key
                  ? 'border-[#e87a3d]/70 bg-[#e87a3d]/10'
                  : 'border-[#2d2923] bg-[#1d1b18] hover:border-[#3d372f]'
              }`}
            >
              <div className="text-[11px] text-[#847d73]">{b.label}</div>
              <div className={`mt-0.5 font-mono text-base font-semibold tabular-nums ${b.color}`}>{b.val}</div>
            </button>
          ))}
        </div>
      )}

      {/* Split Ledger & Provenance Detail */}
      <div className="grid gap-4 lg:grid-cols-12">
        {/* Left: Claim List */}
        <div className="min-w-0 rounded-xl border border-[#2d2923] bg-[#1d1b18] lg:col-span-5">
          <div className="flex items-center gap-2 border-b border-[#26221d] p-3">
            <Filter className="h-3.5 w-3.5 shrink-0 text-[#736c63]" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter claims by subject, source, type..."
              aria-label="Filter claims"
              className="w-full min-w-0 bg-transparent text-xs text-[#f4f1ec] placeholder-[#6f685f] focus:outline-none"
            />
            <span className="shrink-0 font-mono text-[11px] text-[#847d73]">{filteredClaims.length}</span>
          </div>

          {loading ? (
            <div className="flex items-center justify-center py-12 text-xs text-[#847d73]">
              <Loader2 className="mr-2 h-4 w-4 animate-spin text-[#e87a3d]" />
              Loading claims...
            </div>
          ) : filteredClaims.length === 0 ? (
            <div className="p-6 text-center text-xs text-[#847d73]">
              {counts?.total === 0
                ? 'No claims extracted yet. Click "Extract from Vault" to extract claims from captures, repos, inspections, and research.'
                : 'No claims match the current filter.'}
            </div>
          ) : (
            <ul className="max-h-[680px] divide-y divide-[#26221d] overflow-y-auto">
              {filteredClaims.map((c) => {
                const vm = verdictMeta(c.verification_status);
                const selected = activeClaim?.id === c.id;
                return (
                  <li key={c.id}>
                    <button
                      type="button"
                      onClick={() => setSelectedId(c.id)}
                      className={`w-full px-3.5 py-3 text-left transition focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#e87a3d] ${
                        selected ? 'bg-[#e87a3d]/10' : 'hover:bg-[#24211d]'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <span className="min-w-0 truncate text-xs font-medium text-[#f4f1ec]">
                          {c.subject_name}
                        </span>
                        <span className={`shrink-0 text-[10px] font-medium ${vm.text}`}>{vm.label}</span>
                      </div>
                      <p className="mt-1 line-clamp-2 text-[11px] leading-relaxed text-[#b9b2a7]">
                        {c.claim_text}
                      </p>
                      <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 font-mono text-[10px] text-[#736c63]">
                        <span>{c.claim_type}</span>
                        <span>· {c.source_kind}</span>
                        {c.is_synthetic && <span className="text-[#d9a043]">· synthetic</span>}
                        {c.last_verified_at && (
                          <span className="tabular-nums">
                            · +{c.supporting_groups}/-{c.contradicting_groups} echo:{c.same_origin_count} dup:{c.duplicate_evidence_count}
                          </span>
                        )}
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        {/* Right: Detailed Claim & Evidence Breakdown */}
        <div className="min-w-0 rounded-xl border border-[#2d2923] bg-[#1d1b18] p-4 lg:col-span-7">
          {!activeClaim ? (
            <div className="flex h-full min-h-[240px] items-center justify-center text-xs text-[#847d73]">
              Select a claim to inspect its verbatim provenance, decision steps, and evidence comparison.
            </div>
          ) : (
            <div className="space-y-4">
              {/* Header */}
              <div className="border-b border-[#26221d] pb-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2 text-[11px]">
                    <span className={`font-semibold ${verdictMeta(activeClaim.verification_status).text}`}>
                      {verdictMeta(activeClaim.verification_status).label}
                    </span>
                    {activeClaim.verification_confidence != null && (
                      <span className="font-mono tabular-nums text-[#9d9589]">
                        conf {Math.round(activeClaim.verification_confidence * 100)}%
                      </span>
                    )}
                    <span className="font-mono text-[#736c63]">· {activeClaim.claim_type}</span>
                    <span className="font-mono text-[#736c63]">· {activeClaim.polarity}</span>
                    {activeClaim.is_synthetic && (
                      <span className="font-mono text-[#d9a043]">· synthetic test fixture</span>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={verifyingId === activeClaim.id}
                      onClick={() => void handleVerifyOne(activeClaim.id, false)}
                      className="inline-flex items-center gap-1 rounded-lg border border-[#3a352e] bg-[#12110f] px-2.5 py-1 text-[11px] font-medium text-[#d8d1c7] hover:border-[#e87a3d]/60 disabled:opacity-50"
                    >
                      {verifyingId === activeClaim.id ? <Loader2 className="h-3 w-3 animate-spin" /> : <Play className="h-3 w-3 text-[#e87a3d]" />}
                      Verify
                    </button>
                    <button
                      type="button"
                      disabled={verifyingId === activeClaim.id}
                      onClick={() => void handleVerifyOne(activeClaim.id, true)}
                      className="inline-flex items-center gap-1 rounded-lg border border-[#3a352e] bg-[#12110f] px-2.5 py-1 text-[11px] font-medium text-[#d8d1c7] hover:border-[#e87a3d]/60 disabled:opacity-50"
                    >
                      <RefreshCw className="h-3 w-3" />
                      Re-verify
                    </button>
                    <button
                      type="button"
                      disabled={deletingId === activeClaim.id}
                      onClick={() => void handleDelete(activeClaim.id)}
                      aria-label="Delete claim"
                      className="inline-flex items-center gap-1 rounded-lg border border-[#d45a4f]/40 bg-[#d45a4f]/10 px-2.5 py-1 text-[11px] text-[#e06a5f] hover:bg-[#d45a4f]/20 disabled:opacity-50"
                    >
                      <Trash2 className="h-3 w-3" />
                      Remove
                    </button>
                  </div>
                </div>
                <h3 className="mt-2 text-sm font-semibold text-[#f4f1ec]">{activeClaim.subject_name}</h3>
                <p className="mt-1 text-xs leading-relaxed text-[#d8d1c7]">{activeClaim.claim_text}</p>
              </div>

              {/* Verbatim Source Text & Provenance */}
              <div className="rounded-lg border border-[#2b2722] bg-[#12110f] p-3">
                <div className="text-[11px] font-medium text-[#847d73]">Exact Source Text (verbatim)</div>
                <blockquote className="mt-1 border-l-2 border-[#e87a3d]/60 pl-2.5 text-xs italic leading-relaxed text-[#d8d1c7]">
                  {activeClaim.exact_source_text}
                </blockquote>
                <dl className="mt-3 grid grid-cols-1 gap-x-4 gap-y-1.5 text-[11px] sm:grid-cols-2">
                  <div className="min-w-0">
                    <dt className="text-[#736c63]">Source record</dt>
                    <dd className="break-all font-mono text-[#b9b2a7]">
                      {activeClaim.source_table}#{activeClaim.source_record_id ?? '—'}
                    </dd>
                  </div>
                  <div className="min-w-0">
                    <dt className="text-[#736c63]">Location / context</dt>
                    <dd className="break-all font-mono text-[#b9b2a7]">{activeClaim.location_context || '—'}</dd>
                  </div>
                  <div className="min-w-0">
                    <dt className="text-[#736c63]">Independence group</dt>
                    <dd className="break-all font-mono text-[#b9b2a7]">{activeClaim.independence_group}</dd>
                  </div>
                  <div className="min-w-0">
                    <dt className="text-[#736c63]">Extraction method</dt>
                    <dd className="font-mono text-[#b9b2a7]">
                      {activeClaim.extraction_method} ({Math.round(activeClaim.extraction_confidence * 100)}%)
                    </dd>
                  </div>
                  <div className="min-w-0">
                    <dt className="text-[#736c63]">Extracted / verified</dt>
                    <dd className="font-mono tabular-nums text-[#b9b2a7]">
                      {fmtTime(activeClaim.extracted_at)} / {fmtTime(activeClaim.last_verified_at)}
                    </dd>
                  </div>
                  {activeClaim.structured_slot && (
                    <div className="min-w-0">
                      <dt className="text-[#736c63]">Structured slot</dt>
                      <dd className="font-mono text-[#b9b2a7]">
                        {activeClaim.structured_slot.slot_kind}:{activeClaim.structured_slot.key}={activeClaim.structured_slot.normalized}
                      </dd>
                    </div>
                  )}
                </dl>
                {safeHref(activeClaim.source_url) && (
                  <a
                    href={safeHref(activeClaim.source_url)!}
                    target="_blank"
                    rel="noopener noreferrer"
                    title={activeClaim.source_url!}
                    className="mt-2 inline-flex max-w-full min-w-0 items-center gap-1 font-mono text-[11px] text-[#e87a3d] hover:underline"
                  >
                    <span className="truncate">{activeClaim.source_url}</span>
                    <ExternalLink className="h-3 w-3 shrink-0" />
                  </a>
                )}
              </div>

              {/* Decision Explanation & Uncertainty */}
              {activeClaim.verification_explanation && (
                <div className={`rounded-lg border p-3 ${verdictMeta(activeClaim.verification_status).border} ${verdictMeta(activeClaim.verification_status).bg}`}>
                  <div className="text-[11px] font-semibold text-[#f4f1ec]">Decision Explanation</div>
                  <p className="mt-1 text-xs leading-relaxed text-[#d8d1c7]">{activeClaim.verification_explanation}</p>
                  {latest?.reasoning_steps && latest.reasoning_steps.length > 0 && (
                    <ul className="mt-2 space-y-1 text-[11px] text-[#b9b2a7]">
                      {latest.reasoning_steps.map((s, i) => (
                        <li key={i}>• {s}</li>
                      ))}
                    </ul>
                  )}
                  {latest?.uncertainty_notes && latest.uncertainty_notes.length > 0 && (
                    <div className="mt-2.5 border-t border-white/10 pt-2">
                      <div className="flex items-center gap-1 text-[11px] font-medium text-[#e2ae52]">
                        <AlertTriangle className="h-3 w-3 shrink-0" />
                        Preserved Uncertainty &amp; Caveats
                      </div>
                      <ul className="mt-1 space-y-1 text-[11px] text-[#d9c7a3]">
                        {latest.uncertainty_notes.map((u, i) => (
                          <li key={i}>– {u}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              )}

              {/* Evidence Matches Grouped by Stance */}
              {latest && (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#847d73]">
                    <span className="font-semibold text-[#f4f1ec]">
                      Evidence Comparison ({latest.evidence_matches.length} matched)
                    </span>
                    <span className="font-mono tabular-nums">
                      offline · {latest.processing_ms} ms
                    </span>
                  </div>

                  {(['supporting', 'contradicting', 'same_origin_echo', 'duplicate_copy', 'weak_overlap'] as const).map((st) => {
                    const list = groupedMatches[st];
                    if (!list || list.length === 0) return null;
                    const meta = stanceLabel(st);
                    return (
                      <div key={st} className="rounded-lg border border-[#2b2722] bg-[#12110f] p-3">
                        <div className={`mb-2 text-[11px] font-semibold ${meta.color}`}>
                          {meta.label} ({list.length})
                        </div>
                        <ul className="divide-y divide-[#24201b]">
                          {list.map((m) => (
                            <li key={`${st}-${m.evidence_id}`} className="py-2 first:pt-0 last:pb-0">
                              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                                <span className="font-medium text-[#f4f1ec]">{m.subject_name}</span>
                                <span className="font-mono text-[10px] text-[#736c63]">
                                  {m.source_table}#{m.source_record_id} · lex {m.lexical_score.toFixed(1)} · sim {Math.round(m.edit_similarity * 100)}%
                                </span>
                              </div>
                              <p className="mt-1 text-[11px] leading-relaxed text-[#b9b2a7]">{m.excerpt}</p>
                              <div className="mt-1 flex flex-wrap items-center justify-between gap-2 text-[10px] text-[#847d73]">
                                <span>{m.reason}</span>
                                <span className="break-all font-mono">{m.independence_group}</span>
                              </div>
                              {safeHref(m.source_url) && (
                                <a
                                  href={safeHref(m.source_url)!}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  title={m.source_url!}
                                  className="mt-1 inline-flex max-w-full min-w-0 items-center gap-1 font-mono text-[10px] text-[#e87a3d] hover:underline"
                                >
                                  <span className="truncate">{m.source_url}</span>
                                  <ExternalLink className="h-2.5 w-2.5 shrink-0" />
                                </a>
                              )}
                            </li>
                          ))}
                        </ul>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Verification Audit History */}
              {history.length > 0 && (
                <div className="border-t border-[#26221d] pt-3">
                  <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-medium text-[#847d73]">
                    <Clock className="h-3 w-3" />
                    Verification History ({history.length})
                  </div>
                  <ul className="space-y-1 font-mono text-[10px] text-[#9d9589]">
                    {history.slice(0, 6).map((h) => (
                      <li key={h.id} className="flex flex-wrap items-center justify-between gap-2">
                        <span className={verdictMeta(h.verdict).text}>
                          {h.verdict} ({Math.round(h.confidence * 100)}%) · +{h.supporting_groups}/-{h.contradicting_groups} echo:{h.same_origin_count} dup:{h.duplicate_count}
                        </span>
                        <span className="tabular-nums text-[#736c63]">{fmtTime(h.verified_at)}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
