import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  ExternalLink,
  FileText,
  Globe,
  Layers,
  Loader2,
  Lock,
  Play,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  Trash2,
  FolderGit2,
  BookOpen,
  History,
  Scale,
  XCircle,
} from 'lucide-react';
import {
  ResearchLab3CPanel,
  ResearchLab3DPanel,
  type RepoIntelligenceItem,
  type ResourceResearchItem,
} from './ResearchLab3C3D';
import { ResearchLab3EPanel } from './ResearchLab3E';
import { ResearchLab3FPanel } from './ResearchLab3F';
import { ResearchLab3GPanel } from './ResearchLab3G';

interface RedirectHop {
  url: string;
  status: number;
  location: string;
  elapsed_ms: number;
}

interface EnrichmentConflict {
  field: string;
  current: string | null;
  enriched: string;
  source: string;
}

interface EnrichmentRecord {
  id: number;
  registry_id: number;
  status: 'enriched' | 'partial' | 'failed' | 'unavailable';
  enrichment_source: string;
  final_url: string | null;
  canonical_url: string | null;
  http_status: number | null;
  official_title: string | null;
  site_name: string | null;
  description: string | null;
  author: string | null;
  language: string | null;
  license: string | null;
  published_at: string | null;
  preview_image: string | null;
  favicon_url: string | null;
  tags: string[];
  provider_meta: Record<string, unknown>;
  provenance: Record<string, string>;
  conflicts: EnrichmentConflict[];
  redirect_chain: RedirectHop[];
  applied_fields: string[];
  cache_expires_at: number | null;
  last_checked_at: number;
  last_success_at: number | null;
  last_error: string | null;
  error_kind: string | null;
  preserved_previous: boolean;
  attempt_count: number;
  response_time_ms: number | null;
  content_bytes: number | null;
}

interface ResearchResourceRow {
  id: number;
  canonical_name: string;
  canonical_url: string | null;
  domain: string | null;
  resource_type: string;
  category: string;
  subcategory: string;
  origin_scope: string;
  curation_status: string;
  curator_notes: string | null;
  user_tags: string[];
  enrichment: EnrichmentRecord | null;
}

interface WebsiteInspectionRow {
  id: number;
  registry_id: number | null;
  resource_name: string | null;
  input_url: string;
  normalized_url: string;
  final_url: string | null;
  domain: string | null;
  status: 'inspected' | 'partial' | 'blocked' | 'failed' | 'unavailable';
  http_status: number | null;
  content_type: string | null;
  content_bytes: number | null;
  response_time_ms: number | null;
  redirect_chain: RedirectHop[];
  security_headers: {
    https?: boolean;
    strict_transport_security?: string | null;
    content_security_policy?: string | null;
    x_content_type_options?: string | null;
    x_frame_options?: string | null;
    referrer_policy?: string | null;
    permissions_policy?: string | null;
  };
  robots: {
    checked?: boolean;
    robots_url?: string | null;
    status?: number | null;
    allowed?: boolean | null;
    crawl_delay?: number | null;
    sitemaps?: string[];
    error?: string | null;
  };
  metadata: {
    title?: string | null;
    og_title?: string | null;
    twitter_title?: string | null;
    description?: string | null;
    site_name?: string | null;
    canonical_url?: string | null;
    author?: string | null;
    published_at?: string | null;
    language?: string | null;
    charset?: string | null;
    viewport?: string | null;
    generator?: string | null;
    robots_meta?: string | null;
    theme_color?: string | null;
    preview_image?: string | null;
    favicon_url?: string | null;
    manifest_url?: string | null;
    feeds?: { title: string | null; type: string; url: string }[];
    og_tag_count?: number;
    twitter_tag_count?: number;
  };
  structured_data: {
    json_ld_count?: number;
    json_ld_types?: string[];
    json_ld_errors?: number;
    json_ld_samples?: Record<string, unknown>[];
    microdata_item_count?: number;
    has_opengraph?: boolean;
    has_twitter_card?: boolean;
  };
  content: {
    readability_used?: boolean;
    article_title?: string | null;
    byline?: string | null;
    excerpt?: string | null;
    word_count?: number;
    reading_time_min?: number;
    headings?: { level: number; text: string }[];
    paragraph_count?: number;
    list_item_count?: number;
    code_block_count?: number;
    table_count?: number;
    link_counts?: { total: number; internal: number; external: number; social: number; repo: number };
    sample_links?: { text: string; url: string; kind: string }[];
  };
  accessibility: {
    checks_passed?: number;
    checks_total?: number;
    has_lang?: boolean;
    has_title?: boolean;
    viewport_allows_zoom?: boolean;
    h1_count?: number;
    heading_level_skips?: number;
    images_total?: number;
    images_missing_alt?: number;
    inputs_total?: number;
    inputs_missing_label?: number;
    empty_links?: number;
    empty_buttons?: number;
    landmark_count?: number;
    has_skip_link?: boolean;
    issues?: { severity: 'high' | 'medium' | 'low'; rule: string; detail: string }[];
  };
  performance: {
    html_bytes?: number;
    inline_script_count?: number;
    inline_script_bytes?: number;
    external_script_count?: number;
    render_blocking_scripts?: number;
    inline_style_bytes?: number;
    stylesheet_count?: number;
    image_count?: number;
    lazy_image_count?: number;
    preload_or_preconnect_count?: number;
    content_encoding?: string | null;
    response_time_ms?: number;
    truncated?: boolean;
  };
  provenance: Record<string, string>;
  error_message: string | null;
  error_kind: string | null;
  cache_expires_at: number | null;
  inspected_at: number | null;
  last_checked_at: number;
  preserved_previous: boolean;
  attempt_count: number;
}

interface ResearchDependency {
  name: string;
  version: string;
  license: string;
  repository: string;
  offline_capable: boolean;
  stage: string;
  purpose: string;
}

interface ResearchRunRow {
  id: number;
  stage: string;
  target_label: string;
  status: string;
  summary: string;
  duration_ms: number;
  created_at: number;
}

interface ResearchOverviewResponse {
  ok: boolean;
  counts_3a: {
    total: number;
    with_url: number;
    without_url: number;
    enriched: number;
    partial: number;
    failed: number;
    unavailable: number;
    pending: number;
  };
  counts_3b: {
    total: number;
    inspected: number;
    partial: number;
    blocked: number;
    failed: number;
    unavailable: number;
  };
  counts_3c?: {
    total: number;
    analyzed: number;
    partial: number;
    failed: number;
    unavailable: number;
    with_readme: number;
    with_manifests: number;
    with_releases: number;
  } | null;
  counts_3d?: {
    total: number;
    researched: number;
    partial: number;
    failed: number;
    unavailable: number;
    non_repo: number;
    repo: number;
  } | null;
  counts_3e?: {
    total: number;
    real: number;
    synthetic: number;
    verifications_total: number;
    by_status: Record<string, number>;
  } | null;
  counts_3f?: {
    assessments_total: number;
    avg_trust_score: number;
    by_tier: Record<string, number>;
    citations_total: number;
    conflicts_total: number;
    conflicts_unresolved: number;
    conflicts_resolved: number;
  } | null;
  counts_3g?: {
    targets_tracked: number;
    total_versions: number;
    changed_versions: number;
    preserved_runs: number;
    schedules_total: number;
    schedules_enabled: number;
    schedules_due: number;
  } | null;
  resources: ResearchResourceRow[];
  inspections: WebsiteInspectionRow[];
  repos?: RepoIntelligenceItem[];
  research?: ResourceResearchItem[];
  runs: ResearchRunRow[];
  dependencies: ResearchDependency[];
  safeguards: string[];
}

interface VerificationResult {
  substage: '3A' | '3B' | '3C' | '3D' | '3E' | '3F' | '3G';
  status: 'passed' | 'partial' | 'failed';
  passed: number;
  total: number;
  checks: { name: string; ok: boolean; detail: string }[];
}

type MainTab = '3a' | '3b' | '3c' | '3d' | '3e' | '3f' | '3g' | 'deps';
type InspectDetailTab = 'overview' | 'metadata' | 'content' | 'a11y' | 'perf' | 'robots';

function formatDateTime(unixSec: number | null | undefined): string {
  if (!unixSec) return '—';
  return new Date(unixSec * 1000).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatBytes(bytes: number | null | undefined): string {
  if (bytes == null || bytes < 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function safeExternalUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const u = new URL(raw);
    if (u.protocol === 'http:' || u.protocol === 'https:') return u.toString();
  } catch {
    return null;
  }
  return null;
}

function statusTextColor(status: string): string {
  if (status === 'enriched' || status === 'inspected' || status === 'passed') return 'text-[#4ea876]';
  if (status === 'partial' || status === 'unavailable') return 'text-[#d9a043]';
  if (status === 'failed' || status === 'blocked') return 'text-[#d45a4f]';
  return 'text-[#847d73]';
}

interface ResearchLabViewProps {
  initialTab?: string;
}

export const ResearchLabView: React.FC<ResearchLabViewProps> = ({ initialTab }) => {
  const [data, setData] = useState<ResearchOverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [toast, setToast] = useState<{ kind: 'ok' | 'warn' | 'err'; text: string } | null>(null);

  const resolvedInitialTab: MainTab =
    initialTab === '3b'
      ? '3b'
      : initialTab === '3c'
        ? '3c'
        : initialTab === '3d'
          ? '3d'
          : initialTab === '3e'
            ? '3e'
            : initialTab === '3f'
              ? '3f'
              : initialTab === '3g'
                ? '3g'
                : initialTab === 'deps'
                  ? 'deps'
                  : '3a';
  const [tab, setTab] = useState<MainTab>(resolvedInitialTab);

  // Sync tab when sidebar links toggle ?tab=3a..3g
  useEffect(() => {
    if (
      initialTab === '3b' ||
      initialTab === '3c' ||
      initialTab === '3d' ||
      initialTab === '3e' ||
      initialTab === '3f' ||
      initialTab === '3g' ||
      initialTab === 'deps' ||
      initialTab === '3a'
    ) {
      setTab(initialTab);
    }
  }, [initialTab]);

  // Stage 3A state
  const [search3A, setSearch3A] = useState('');
  const [filter3A, setFilter3A] = useState<'all' | 'with_url' | 'enriched' | 'pending' | 'failed'>('all');
  const [selectedResourceId, setSelectedResourceId] = useState<number | null>(null);
  const [busyEnrichId, setBusyEnrichId] = useState<number | null>(null);
  const [batchBusy3A, setBatchBusy3A] = useState(false);
  const [applySelection, setApplySelection] = useState<Record<string, boolean>>({});
  const [applyingId, setApplyingId] = useState<number | null>(null);

  // Stage 3B state
  const [inspectUrl, setInspectUrl] = useState('');
  const [inspectRegistryId, setInspectRegistryId] = useState<string>('');
  const [checkRobots, setCheckRobots] = useState(true);
  const [forceInspect, setForceInspect] = useState(false);
  const [inspecting, setInspecting] = useState(false);
  const [selectedInspectionId, setSelectedInspectionId] = useState<number | null>(null);
  const [inspDetailTab, setInspDetailTab] = useState<InspectDetailTab>('overview');
  const [deletingInspId, setDeletingInspId] = useState<number | null>(null);

  // Verification state (separate 3A..3G)
  const [verifying, setVerifying] = useState<'3A' | '3B' | '3C' | '3D' | '3E' | '3F' | '3G' | null>(null);
  const [verify3A, setVerify3A] = useState<VerificationResult | null>(null);
  const [verify3B, setVerify3B] = useState<VerificationResult | null>(null);
  const [verify3C, setVerify3C] = useState<VerificationResult | null>(null);
  const [verify3D, setVerify3D] = useState<VerificationResult | null>(null);
  const [verify3E, setVerify3E] = useState<VerificationResult | null>(null);
  const [verify3F, setVerify3F] = useState<VerificationResult | null>(null);
  const [verify3G, setVerify3G] = useState<VerificationResult | null>(null);

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    setError('');
    try {
      const res = await fetch('/api/research-lab');
      if (!res.ok || !(res.headers.get('content-type') || '').includes('application/json')) {
        setError(`Could not load Research Lab data (HTTP ${res.status}).`);
        return;
      }
      const json = (await res.json()) as ResearchOverviewResponse;
      setData(json);
      setSelectedResourceId((prev) => {
        if (prev && json.resources.some((r) => r.id === prev)) return prev;
        return json.resources[0]?.id ?? null;
      });
      setSelectedInspectionId((prev) => {
        if (prev && json.inspections.some((i) => i.id === prev)) return prev;
        return json.inspections[0]?.id ?? null;
      });
    } catch (err) {
      setError(`Backend request failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const showToast = useCallback((kind: 'ok' | 'warn' | 'err', text: string) => {
    setToast({ kind, text });
    window.setTimeout(() => {
      setToast((prev) => (prev?.text === text ? null : prev));
    }, 5000);
  }, []);

  // Filtered 3A resources
  const filteredResources = useMemo(() => {
    if (!data) return [];
    const q = search3A.trim().toLowerCase();
    return data.resources.filter((r) => {
      if (filter3A === 'with_url' && !r.canonical_url) return false;
      if (filter3A === 'enriched' && !(r.enrichment?.status === 'enriched' || r.enrichment?.status === 'partial')) return false;
      if (filter3A === 'pending' && r.enrichment) return false;
      if (filter3A === 'failed' && !(r.enrichment?.status === 'failed' || r.enrichment?.status === 'unavailable')) return false;
      if (q) {
        const hay = `${r.canonical_name} ${r.canonical_url || ''} ${r.domain || ''} ${r.resource_type} ${r.category}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [data, search3A, filter3A]);

  const selectedResource = useMemo(
    () => data?.resources.find((r) => r.id === selectedResourceId) ?? null,
    [data, selectedResourceId]
  );

  const selectedInspection = useMemo(
    () => data?.inspections.find((i) => i.id === selectedInspectionId) ?? null,
    [data, selectedInspectionId]
  );

  const urlBearingResources = useMemo(
    () => (data?.resources || []).filter((r) => Boolean(r.canonical_url)),
    [data]
  );

  const runEnrichOne = async (id: number, force = false) => {
    setBusyEnrichId(id);
    setToast(null);
    try {
      const res = await fetch(`/api/research-lab/3a/enrich/${id}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ force }),
      });
      const json = (await res.json()) as { ok?: boolean; cached?: boolean; enrichment?: EnrichmentRecord; error?: string };
      if (!res.ok) {
        showToast('err', json.error || `Enrichment failed (HTTP ${res.status}).`);
        return;
      }
      const st = json.enrichment?.status || 'done';
      if (json.cached) {
        showToast('ok', `Returned cached enrichment (${st}). Use Force Refresh to re-fetch.`);
      } else if (st === 'failed' || st === 'unavailable') {
        showToast('warn', `Enrichment ${st}: ${json.enrichment?.last_error || 'No metadata returned.'}`);
      } else {
        showToast('ok', `Enriched via ${json.enrichment?.enrichment_source} (${st}).`);
      }
      setSelectedResourceId(id);
      setApplySelection({});
      await load(true);
    } catch (err) {
      showToast('err', err instanceof Error ? err.message : String(err));
    } finally {
      setBusyEnrichId(null);
    }
  };

  const runEnrichBatch = async (limit = 5) => {
    setBatchBusy3A(true);
    setToast(null);
    try {
      const res = await fetch('/api/research-lab/3a/enrich-batch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ only_pending: true, limit }),
      });
      const json = (await res.json()) as { ok?: boolean; summary?: string; error?: string };
      if (!res.ok) {
        showToast('err', json.error || `Batch enrichment failed (HTTP ${res.status}).`);
        return;
      }
      showToast('ok', json.summary || 'Batch enrichment completed.');
      await load(true);
    } catch (err) {
      showToast('err', err instanceof Error ? err.message : String(err));
    } finally {
      setBatchBusy3A(false);
    }
  };

  const applyEnrichedFields = async (resourceId: number) => {
    const fields = Object.entries(applySelection)
      .filter(([, checked]) => checked)
      .map(([field]) => field);
    if (fields.length === 0) {
      showToast('warn', 'Select at least one enriched field checkbox before applying.');
      return;
    }
    setApplyingId(resourceId);
    try {
      const res = await fetch(`/api/research-lab/3a/apply/${resourceId}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ apply_fields: fields }),
      });
      const json = (await res.json()) as { ok?: boolean; applied_fields?: string[]; audit_id?: number; error?: string };
      if (!res.ok) {
        showToast('err', json.error || `Could not apply enrichment fields (HTTP ${res.status}).`);
        return;
      }
      showToast('ok', `Applied ${fields.join(', ')} (audited as change #${json.audit_id ?? '—'}).`);
      setApplySelection({});
      await load(true);
    } catch (err) {
      showToast('err', err instanceof Error ? err.message : String(err));
    } finally {
      setApplyingId(null);
    }
  };

  const runInspect = async (e?: React.FormEvent, override?: { url?: string; registry_id?: number | null; force?: boolean }) => {
    if (e) e.preventDefault();
    const urlToUse = override?.url ?? inspectUrl.trim();
    const regIdNum = override?.registry_id !== undefined
      ? override.registry_id
      : inspectRegistryId ? Number(inspectRegistryId) : null;

    if (!urlToUse && !regIdNum) {
      showToast('warn', 'Enter a public http(s) URL or choose a canonical resource.');
      return;
    }
    setInspecting(true);
    setToast(null);
    try {
      const res = await fetch('/api/research-lab/3b/inspect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          url: urlToUse || null,
          registry_id: regIdNum,
          check_robots: checkRobots,
          force: override?.force ?? forceInspect,
        }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        cached?: boolean;
        inspection?: WebsiteInspectionRow;
        error?: string;
      };
      if (!res.ok) {
        showToast('err', json.error || `Website inspection failed (HTTP ${res.status}).`);
        return;
      }
      const insp = json.inspection;
      if (insp) {
        await load(true);
        setSelectedInspectionId(insp.id);
        setInspDetailTab('overview');
        if (json.cached) {
          showToast('ok', `Loaded cached inspection for ${insp.domain || insp.normalized_url}.`);
        } else if (insp.status === 'blocked' || insp.status === 'failed' || insp.status === 'unavailable') {
          showToast('warn', `Inspection ${insp.status}: ${insp.error_message || 'Request could not complete.'}`);
        } else {
          showToast('ok', `Inspected ${insp.domain || insp.normalized_url} (HTTP ${insp.http_status ?? '—'}).`);
        }
      }
    } catch (err) {
      showToast('err', err instanceof Error ? err.message : String(err));
    } finally {
      setInspecting(false);
    }
  };

  const deleteInspection = async (id: number) => {
    setDeletingInspId(id);
    try {
      const res = await fetch(`/api/research-lab/3b/inspections/${id}`, { method: 'DELETE' });
      if (!res.ok) {
        showToast('err', `Could not delete inspection (HTTP ${res.status}).`);
        return;
      }
      if (selectedInspectionId === id) setSelectedInspectionId(null);
      await load(true);
      showToast('ok', 'Removed cached website inspection.');
    } catch (err) {
      showToast('err', err instanceof Error ? err.message : String(err));
    } finally {
      setDeletingInspId(null);
    }
  };

  const runVerification = async (substage: '3A' | '3B' | '3C' | '3D' | '3E' | '3F' | '3G') => {
    setVerifying(substage);
    try {
      const res = await fetch(`/api/research-lab/verify/${substage}`, { method: 'POST' });
      const json = (await res.json()) as VerificationResult & { ok?: boolean; error?: string };
      if (!res.ok || !json.ok) {
        showToast('err', json.error || `Stage ${substage} verification failed.`);
        return;
      }
      if (substage === '3A') setVerify3A(json);
      else if (substage === '3B') setVerify3B(json);
      else if (substage === '3C') setVerify3C(json);
      else if (substage === '3D') setVerify3D(json);
      else if (substage === '3E') setVerify3E(json);
      else if (substage === '3F') setVerify3F(json);
      else setVerify3G(json);
      showToast(
        json.status === 'passed' ? 'ok' : 'warn',
        `Stage ${substage} verification: ${json.passed}/${json.total} checks passed.`
      );
      await load(true);
    } catch (err) {
      showToast('err', err instanceof Error ? err.message : String(err));
    } finally {
      setVerifying(null);
    }
  };

  if (loading) {
    return (
      <div className="mx-auto flex max-w-6xl items-center justify-center py-24 text-sm text-[#847d73]">
        <Loader2 className="mr-2 h-4 w-4 animate-spin text-[#e87a3d]" />
        Loading Research Lab...
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-6xl min-w-0 px-3 py-5 sm:px-5 sm:py-6">
      {/* Header */}
      <div className="mb-5 flex flex-wrap items-start justify-between gap-4 border-b border-[#2b2722] pb-5">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2 text-xs text-[#847d73]">
            <span>Stage 3A–3G</span>
            <span aria-hidden="true">·</span>
            <span>Local-first &amp; zero-cost</span>
            <span aria-hidden="true">·</span>
            <span>Stage 3 Complete</span>
          </div>
          <h1 className="mt-1 text-xl font-semibold tracking-tight text-[#f4f1ec] text-balance">
            Research Lab
          </h1>
          <p className="mt-1 max-w-2xl text-xs leading-relaxed text-[#9d9589]">
            Enrich canonical resources, inspect websites, analyze repositories, verify claims offline, score source trust with open citations,
            and track RFC 6902 versioned research history with croner schedules.
          </p>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void load()}
            className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#332f29] bg-[#1d1b18] px-3 py-2 text-xs font-medium text-[#d8d1c7] transition hover:border-[#e87a3d]/60 hover:text-[#f4f1ec] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#e87a3d]/70"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Refresh
          </button>
        </div>
      </div>

      {/* Inline Toast / Error */}
      {error && (
        <div className="mb-4 flex items-center justify-between gap-3 rounded-xl border border-[#d45a4f]/40 bg-[#d45a4f]/10 px-4 py-3 text-xs text-[#f4f1ec]">
          <span>{error}</span>
          <button
            type="button"
            onClick={() => void load()}
            className="shrink-0 whitespace-nowrap rounded-lg border border-[#d45a4f]/50 px-2.5 py-1 text-xs font-medium text-[#f4f1ec]"
          >
            Retry
          </button>
        </div>
      )}

      {toast && (
        <div
          role="status"
          className={`mb-4 rounded-xl border px-4 py-2.5 text-xs ${
            toast.kind === 'ok'
              ? 'border-[#4ea876]/40 bg-[#4ea876]/10 text-[#b7e4ca]'
              : toast.kind === 'warn'
                ? 'border-[#d9a043]/40 bg-[#d9a043]/10 text-[#f3d49b]'
                : 'border-[#d45a4f]/40 bg-[#d45a4f]/10 text-[#f2b5af]'
          }`}
        >
          {toast.text}
        </div>
      )}

      {/* Summary Strip */}
      {data && (
        <div className="mb-5 grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-8">
          {[
            { label: 'Canonical URLs', value: `${data.counts_3a.with_url}/${data.counts_3a.total}` },
            { label: '3A Enriched', value: String(data.counts_3a.enriched + data.counts_3a.partial) },
            { label: '3B Inspected', value: String(data.counts_3b.inspected + data.counts_3b.partial) },
            { label: '3C Repos', value: String((data.counts_3c?.analyzed ?? 0) + (data.counts_3c?.partial ?? 0)) },
            { label: '3D Researched', value: String((data.counts_3d?.researched ?? 0) + (data.counts_3d?.partial ?? 0)) },
            { label: '3E Claims', value: String(data.counts_3e?.total ?? 0) },
            { label: '3F Assessed', value: String(data.counts_3f?.assessments_total ?? 0) },
            { label: '3G Snapshots', value: String(data.counts_3g?.total_versions ?? 0) },
          ].map((stat) => (
            <div key={stat.label} className="rounded-xl border border-[#2d2923] bg-[#1d1b18] px-3 py-2.5">
              <div className="text-[11px] text-[#847d73]">{stat.label}</div>
              <div className="mt-1 font-mono text-base font-semibold tabular-nums text-[#f4f1ec]">{stat.value}</div>
            </div>
          ))}
        </div>
      )}

      {/* Primary Section Tabs */}
      <div
        role="tablist"
        aria-label="Research Lab sections"
        className="mb-5 flex flex-wrap items-center gap-1 rounded-xl border border-[#2d2923] bg-[#12110f] p-1"
      >
        <button
          role="tab"
          type="button"
          aria-selected={tab === '3a'}
          onClick={() => setTab('3a')}
          className={`inline-flex items-center gap-2 whitespace-nowrap rounded-lg px-3.5 py-2 text-xs font-medium transition focus:outline-none focus-visible:ring-2 focus-visible:ring-[#e87a3d]/70 ${
            tab === '3a' ? 'bg-[#e87a3d]/15 text-[#f4f1ec]' : 'text-[#9d9589] hover:text-[#f4f1ec]'
          }`}
        >
          <Sparkles className={`h-3.5 w-3.5 ${tab === '3a' ? 'text-[#e87a3d]' : 'text-[#736c63]'}`} />
          3A · Resource Enrichment
        </button>
        <button
          role="tab"
          type="button"
          aria-selected={tab === '3b'}
          onClick={() => setTab('3b')}
          className={`inline-flex items-center gap-2 whitespace-nowrap rounded-lg px-3.5 py-2 text-xs font-medium transition focus:outline-none focus-visible:ring-2 focus-visible:ring-[#e87a3d]/70 ${
            tab === '3b' ? 'bg-[#e87a3d]/15 text-[#f4f1ec]' : 'text-[#9d9589] hover:text-[#f4f1ec]'
          }`}
        >
          <Globe className={`h-3.5 w-3.5 ${tab === '3b' ? 'text-[#e87a3d]' : 'text-[#736c63]'}`} />
          3B · Website Inspection
        </button>
        <button
          role="tab"
          type="button"
          aria-selected={tab === '3c'}
          onClick={() => setTab('3c')}
          className={`inline-flex items-center gap-2 whitespace-nowrap rounded-lg px-3.5 py-2 text-xs font-medium transition focus:outline-none focus-visible:ring-2 focus-visible:ring-[#e87a3d]/70 ${
            tab === '3c' ? 'bg-[#e87a3d]/15 text-[#f4f1ec]' : 'text-[#9d9589] hover:text-[#f4f1ec]'
          }`}
        >
          <FolderGit2 className={`h-3.5 w-3.5 ${tab === '3c' ? 'text-[#e87a3d]' : 'text-[#736c63]'}`} />
          3C · Repository Intelligence
        </button>
        <button
          role="tab"
          type="button"
          aria-selected={tab === '3d'}
          onClick={() => setTab('3d')}
          className={`inline-flex items-center gap-2 whitespace-nowrap rounded-lg px-3.5 py-2 text-xs font-medium transition focus:outline-none focus-visible:ring-2 focus-visible:ring-[#e87a3d]/70 ${
            tab === '3d' ? 'bg-[#e87a3d]/15 text-[#f4f1ec]' : 'text-[#9d9589] hover:text-[#f4f1ec]'
          }`}
        >
          <BookOpen className={`h-3.5 w-3.5 ${tab === '3d' ? 'text-[#e87a3d]' : 'text-[#736c63]'}`} />
          3D · Resource Research
        </button>
        <button
          role="tab"
          type="button"
          aria-selected={tab === '3e'}
          onClick={() => setTab('3e')}
          className={`inline-flex items-center gap-2 whitespace-nowrap rounded-lg px-3.5 py-2 text-xs font-medium transition focus:outline-none focus-visible:ring-2 focus-visible:ring-[#e87a3d]/70 ${
            tab === '3e' ? 'bg-[#e87a3d]/15 text-[#f4f1ec]' : 'text-[#9d9589] hover:text-[#f4f1ec]'
          }`}
        >
          <Scale className={`h-3.5 w-3.5 ${tab === '3e' ? 'text-[#e87a3d]' : 'text-[#736c63]'}`} />
          3E · Claim Verification
        </button>
        <button
          role="tab"
          type="button"
          aria-selected={tab === '3f'}
          onClick={() => setTab('3f')}
          className={`inline-flex items-center gap-2 whitespace-nowrap rounded-lg px-3.5 py-2 text-xs font-medium transition focus:outline-none focus-visible:ring-2 focus-visible:ring-[#e87a3d]/70 ${
            tab === '3f' ? 'bg-[#e87a3d]/15 text-[#f4f1ec]' : 'text-[#9d9589] hover:text-[#f4f1ec]'
          }`}
        >
          <ShieldCheck className={`h-3.5 w-3.5 ${tab === '3f' ? 'text-[#e87a3d]' : 'text-[#736c63]'}`} />
          3F · Trust &amp; Citations
        </button>
        <button
          role="tab"
          type="button"
          aria-selected={tab === '3g'}
          onClick={() => setTab('3g')}
          className={`inline-flex items-center gap-2 whitespace-nowrap rounded-lg px-3.5 py-2 text-xs font-medium transition focus:outline-none focus-visible:ring-2 focus-visible:ring-[#e87a3d]/70 ${
            tab === '3g' ? 'bg-[#e87a3d]/15 text-[#f4f1ec]' : 'text-[#9d9589] hover:text-[#f4f1ec]'
          }`}
        >
          <History className={`h-3.5 w-3.5 ${tab === '3g' ? 'text-[#e87a3d]' : 'text-[#736c63]'}`} />
          3G · History &amp; Refresh
        </button>
        <button
          role="tab"
          type="button"
          aria-selected={tab === 'deps'}
          onClick={() => setTab('deps')}
          className={`inline-flex items-center gap-2 whitespace-nowrap rounded-lg px-3.5 py-2 text-xs font-medium transition focus:outline-none focus-visible:ring-2 focus-visible:ring-[#e87a3d]/70 ${
            tab === 'deps' ? 'bg-[#e87a3d]/15 text-[#f4f1ec]' : 'text-[#9d9589] hover:text-[#f4f1ec]'
          }`}
        >
          <ShieldCheck className={`h-3.5 w-3.5 ${tab === 'deps' ? 'text-[#e87a3d]' : 'text-[#736c63]'}`} />
          Dependencies &amp; Safety
        </button>
      </div>

      {/* ───────── STAGE 3A: RESOURCE ENRICHMENT ───────── */}
      {tab === '3a' && data && (
        <div className="space-y-5">
          {/* 3A Toolbar & Verification */}
          <div className="flex flex-col gap-3 rounded-xl border border-[#2d2923] bg-[#1d1b18] p-4 md:flex-row md:items-center md:justify-between">
            <div className="flex w-full min-w-0 flex-col gap-2 sm:flex-row sm:items-center md:flex-1">
              <div className="relative w-full min-w-0 sm:max-w-xs sm:flex-1">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#736c63]" />
                <input
                  type="search"
                  value={search3A}
                  onChange={(e) => setSearch3A(e.target.value)}
                  placeholder="Filter canonical resources..."
                  aria-label="Filter canonical resources"
                  className="w-full rounded-lg border border-[#332f29] bg-[#151412] py-1.5 pl-8 pr-3 text-xs text-[#f4f1ec] placeholder-[#6f685f] focus:border-[#e87a3d]/70 focus:outline-none"
                />
              </div>
              <select
                value={filter3A}
                onChange={(e) => setFilter3A(e.target.value as typeof filter3A)}
                aria-label="Filter enrichment status"
                className="w-full shrink-0 rounded-lg border border-[#332f29] bg-[#151412] px-2.5 py-1.5 text-xs text-[#d8d1c7] focus:border-[#e87a3d]/70 focus:outline-none sm:w-auto"
              >
                <option value="all">All ({data.counts_3a.total})</option>
                <option value="with_url">Has URL ({data.counts_3a.with_url})</option>
                <option value="enriched">Enriched / Partial ({data.counts_3a.enriched + data.counts_3a.partial})</option>
                <option value="pending">Pending ({data.counts_3a.pending})</option>
                <option value="failed">Failed / Unavailable ({data.counts_3a.failed + data.counts_3a.unavailable})</option>
              </select>
            </div>
            <div className="flex flex-wrap items-center gap-2 md:shrink-0">
              <button
                type="button"
                disabled={batchBusy3A}
                onClick={() => void runEnrichBatch(5)}
                className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg bg-[#e87a3d] px-3 py-1.5 text-xs font-semibold text-[#151412] transition hover:bg-[#f08b53] disabled:opacity-60 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#e87a3d]/70"
              >
                {batchBusy3A ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
                Enrich Next 5 Pending
              </button>
              <button
                type="button"
                disabled={verifying !== null}
                onClick={() => void runVerification('3A')}
                className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#332f29] bg-[#151412] px-3 py-1.5 text-xs font-medium text-[#f4f1ec] transition hover:border-[#e87a3d]/60 disabled:opacity-60 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#e87a3d]/70"
              >
                {verifying === '3A' ? <Loader2 className="h-3.5 w-3.5 animate-spin text-[#e87a3d]" /> : <ShieldCheck className="h-3.5 w-3.5 text-[#e87a3d]" />}
                Verify 3A
              </button>
            </div>
          </div>

          {/* 3A Verification Output */}
          {verify3A && (
            <section className="rounded-xl border border-[#2d2923] bg-[#1d1b18] p-4" aria-label="Stage 3A Verification Results">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-xs font-semibold text-[#f4f1ec]">Stage 3A Verification</h2>
                <span className={`font-mono text-xs tabular-nums ${statusTextColor(verify3A.status)}`}>
                  {verify3A.passed}/{verify3A.total} passed · {verify3A.status}
                </span>
              </div>
              <ul className="divide-y divide-[#2a2621] text-xs">
                {verify3A.checks.map((c) => (
                  <li key={c.name} className="flex flex-wrap items-start justify-between gap-2 py-2">
                    <div className="flex min-w-0 items-start gap-2">
                      {c.ok ? (
                        <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#4ea876]" />
                      ) : (
                        <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#d45a4f]" />
                      )}
                      <span className="font-medium text-[#f4f1ec]">{c.name}</span>
                    </div>
                    <span className="break-words font-mono text-[11px] text-[#9d9589]">{c.detail}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {/* Split Resource List + Enrichment Detail */}
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)]">
            <div className="min-w-0 overflow-hidden rounded-xl border border-[#2d2923] bg-[#1d1b18]">
              <div className="border-b border-[#2b2722] px-4 py-2.5 text-xs font-medium text-[#9d9589]">
                Showing {filteredResources.length} of {data.counts_3a.total} canonical resources
              </div>
              <ul className="max-h-[540px] divide-y divide-[#26221d] overflow-y-auto">
                {filteredResources.map((r) => {
                  const isSel = r.id === selectedResourceId;
                  const enr = r.enrichment;
                  return (
                    <li key={r.id}>
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedResourceId(r.id);
                          setApplySelection({});
                        }}
                        className={`flex w-full items-start justify-between gap-3 px-4 py-3 text-left transition focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#e87a3d]/70 ${
                          isSel ? 'bg-[#e87a3d]/10' : 'hover:bg-[#23201c]'
                        }`}
                      >
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-xs font-semibold text-[#f4f1ec]">{r.canonical_name}</div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-[11px] text-[#847d73]">
                            <span>{r.resource_type}</span>
                            {r.domain && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="truncate font-mono">{r.domain}</span>
                              </>
                            )}
                            {!r.canonical_url && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="text-[#a6834e]">no URL</span>
                              </>
                            )}
                          </div>
                        </div>
                        <div className="shrink-0 text-right">
                          <div className={`text-[11px] font-medium capitalize ${enr ? statusTextColor(enr.status) : 'text-[#736c63]'}`}>
                            {enr ? enr.status : 'pending'}
                          </div>
                          {enr && (
                            <div className="mt-0.5 font-mono text-[10px] text-[#6f685f]">
                              {enr.enrichment_source !== 'none' ? enr.enrichment_source : enr.error_kind || ''}
                            </div>
                          )}
                        </div>
                      </button>
                    </li>
                  );
                })}
                {filteredResources.length === 0 && (
                  <li className="px-4 py-10 text-center text-xs text-[#847d73]">
                    No canonical resources match the current filter.
                  </li>
                )}
              </ul>
            </div>

            {/* Selected Resource 3A Inspector */}
            <div className="min-w-0 rounded-xl border border-[#2d2923] bg-[#1d1b18] p-4 sm:p-5">
              {selectedResource ? (
                <div className="space-y-4">
                  <div className="space-y-3 border-b border-[#2b2722] pb-3.5">
                    <div className="min-w-0">
                      <h2 className="break-words text-sm font-semibold text-[#f4f1ec]">{selectedResource.canonical_name}</h2>
                      <div className="mt-1 flex flex-wrap items-center gap-x-2 text-xs text-[#847d73]">
                        <span>{selectedResource.category}</span>
                        <span aria-hidden="true">·</span>
                        <span>{selectedResource.resource_type}</span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono">#{selectedResource.id}</span>
                      </div>
                      {safeExternalUrl(selectedResource.canonical_url) && (
                        <a
                          href={safeExternalUrl(selectedResource.canonical_url)!}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="mt-1.5 inline-flex max-w-full items-center gap-1 break-all font-mono text-[11px] text-[#e87a3d] hover:underline"
                        >
                          {selectedResource.canonical_url}
                          <ExternalLink className="h-3 w-3 shrink-0" />
                        </a>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={busyEnrichId === selectedResource.id}
                        onClick={() => void runEnrichOne(selectedResource.id, false)}
                        className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg bg-[#e87a3d] px-3 py-1.5 text-xs font-semibold text-[#151412] transition hover:bg-[#f08b53] disabled:opacity-60"
                      >
                        {busyEnrichId === selectedResource.id ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Sparkles className="h-3.5 w-3.5" />
                        )}
                        Enrich
                      </button>
                      {selectedResource.enrichment && (
                        <button
                          type="button"
                          disabled={busyEnrichId === selectedResource.id}
                          onClick={() => void runEnrichOne(selectedResource.id, true)}
                          className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#332f29] bg-[#151412] px-2.5 py-1.5 text-xs font-medium text-[#d8d1c7] hover:border-[#e87a3d]/60 disabled:opacity-60"
                        >
                          <RefreshCw className="h-3 w-3" />
                          Force Refresh
                        </button>
                      )}
                      {selectedResource.canonical_url && (
                        <button
                          type="button"
                          onClick={() => {
                            setInspectUrl(selectedResource.canonical_url || '');
                            setInspectRegistryId(String(selectedResource.id));
                            setTab('3b');
                          }}
                          className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#332f29] bg-[#151412] px-2.5 py-1.5 text-xs font-medium text-[#d8d1c7] hover:border-[#e87a3d]/60"
                        >
                          <Globe className="h-3 w-3" />
                          Inspect in 3B
                        </button>
                      )}
                    </div>
                  </div>

                  {!selectedResource.enrichment ? (
                    <div className="py-10 text-center text-xs text-[#847d73]">
                      <Clock className="mx-auto mb-2 h-5 w-5 text-[#6f685f]" />
                      Not enriched yet. Click <span className="font-medium text-[#f4f1ec]">Enrich</span> to fetch zero-auth public metadata with provenance and caching.
                    </div>
                  ) : (
                    <div className="space-y-4 text-xs">
                      {/* Status Summary Line */}
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-[#9d9589]">
                        <span className={`font-semibold capitalize ${statusTextColor(selectedResource.enrichment.status)}`}>
                          {selectedResource.enrichment.status}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono">{selectedResource.enrichment.enrichment_source}</span>
                        {selectedResource.enrichment.http_status && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono tabular-nums">HTTP {selectedResource.enrichment.http_status}</span>
                          </>
                        )}
                        {selectedResource.enrichment.response_time_ms != null && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono tabular-nums">{selectedResource.enrichment.response_time_ms} ms</span>
                          </>
                        )}
                        <span aria-hidden="true">·</span>
                        <span className="tabular-nums">Attempts: {selectedResource.enrichment.attempt_count}</span>
                        <span aria-hidden="true">·</span>
                        <span>Checked {formatDateTime(selectedResource.enrichment.last_checked_at)}</span>
                      </div>

                      {selectedResource.enrichment.last_error && (
                        <div className="flex items-start gap-2 rounded-lg border border-[#d9a043]/40 bg-[#d9a043]/10 p-3 text-xs text-[#f3d49b]">
                          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#d9a043]" />
                          <div className="min-w-0">
                            <div className="font-medium">
                              {selectedResource.enrichment.error_kind || 'error'}
                              {selectedResource.enrichment.preserved_previous && ' · Previous valid metadata preserved'}
                            </div>
                            <p className="mt-0.5 break-words text-[11px] text-[#e6c98e]">{selectedResource.enrichment.last_error}</p>
                          </div>
                        </div>
                      )}

                      {/* Extracted Fields & Provenance */}
                      <dl className="divide-y divide-[#26221d] border-y border-[#26221d]">
                        {[
                          { label: 'Official Title', value: selectedResource.enrichment.official_title, prov: selectedResource.enrichment.provenance.official_title || selectedResource.enrichment.provenance.title },
                          { label: 'Site / Repo', value: selectedResource.enrichment.site_name, prov: selectedResource.enrichment.enrichment_source },
                          { label: 'Description', value: selectedResource.enrichment.description, prov: selectedResource.enrichment.provenance.description },
                          { label: 'Author / Owner', value: selectedResource.enrichment.author, prov: selectedResource.enrichment.provenance.author },
                          { label: 'License', value: selectedResource.enrichment.license, prov: selectedResource.enrichment.provenance.license },
                          { label: 'Language', value: selectedResource.enrichment.language, prov: selectedResource.enrichment.provenance.language },
                          { label: 'Canonical URL', value: selectedResource.enrichment.canonical_url, prov: 'normalized' },
                          { label: 'Tags / Topics', value: selectedResource.enrichment.tags.join(', ') || null, prov: selectedResource.enrichment.provenance.tags },
                        ]
                          .filter((row) => Boolean(row.value))
                          .map((row) => (
                            <div key={row.label} className="grid grid-cols-1 gap-1 py-2.5 sm:grid-cols-[120px_minmax(0,1fr)] sm:gap-3">
                              <dt className="text-[11px] text-[#847d73]">{row.label}</dt>
                              <dd className="min-w-0 break-words text-xs text-[#f4f1ec]">
                                <div>{row.value}</div>
                                {row.prov && <div className="mt-0.5 font-mono text-[10px] text-[#6f685f]">Source: {row.prov}</div>}
                              </dd>
                            </div>
                          ))}
                      </dl>

                      {/* Opt-In Apply Fields Back to Central Resource */}
                      {selectedResource.enrichment.conflicts.length > 0 && (
                        <div className="space-y-2.5 pt-1">
                          <div className="flex items-center justify-between gap-2">
                            <h3 className="text-xs font-semibold text-[#f4f1ec]">Apply selected updates to registry</h3>
                            <span className="text-[11px] text-[#847d73]">Audited &amp; reversible</span>
                          </div>
                          <ul className="divide-y divide-[#26221d] border-y border-[#26221d]">
                            {selectedResource.enrichment.conflicts.map((c) => (
                              <li key={c.field} className="py-2">
                                <label className="flex cursor-pointer items-start gap-2.5">
                                  <input
                                    type="checkbox"
                                    checked={Boolean(applySelection[c.field])}
                                    onChange={(e) =>
                                      setApplySelection((prev) => ({ ...prev, [c.field]: e.target.checked }))
                                    }
                                    className="mt-0.5 h-3.5 w-3.5 rounded border-[#4a433b] bg-[#151412] accent-[#e87a3d]"
                                  />
                                  <div className="min-w-0 flex-1 text-[11px]">
                                    <div className="font-mono text-[#d8d1c7]">{c.field}</div>
                                    <div className="mt-0.5 break-words text-[#736c63]">
                                      Current: {c.current || '(empty)'}
                                    </div>
                                    <div className="break-words text-[#4ea876]">
                                      Enriched: {c.enriched}
                                    </div>
                                  </div>
                                </label>
                              </li>
                            ))}
                          </ul>
                          <button
                            type="button"
                            disabled={applyingId === selectedResource.id}
                            onClick={() => void applyEnrichedFields(selectedResource.id)}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-[#e87a3d]/60 bg-[#e87a3d]/15 px-3 py-1.5 text-xs font-medium text-[#f4f1ec] hover:bg-[#e87a3d]/25 disabled:opacity-60"
                          >
                            {applyingId === selectedResource.id && <Loader2 className="h-3 w-3 animate-spin" />}
                            Apply Selected Fields
                          </button>
                        </div>
                      )}

                      {selectedResource.enrichment.applied_fields.length > 0 && (
                        <div className="text-[11px] text-[#847d73]">
                          Previously applied: <span className="font-mono text-[#b9b2a7]">{selectedResource.enrichment.applied_fields.join(', ')}</span>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              ) : (
                <div className="py-12 text-center text-xs text-[#847d73]">Select a resource to inspect enrichment details.</div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ───────── STAGE 3B: WEBSITE INSPECTION ───────── */}
      {tab === '3b' && data && (
        <div className="space-y-5">
          {/* Inspector Form */}
          <form
            onSubmit={(e) => void runInspect(e)}
            className="space-y-3 rounded-xl border border-[#2d2923] bg-[#1d1b18] p-4"
          >
            <div className="grid grid-cols-1 gap-3 md:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_auto]">
              <div>
                <label htmlFor="inspect-url-input" className="mb-1 block text-[11px] font-medium text-[#9d9589]">
                  Public website URL
                </label>
                <input
                  id="inspect-url-input"
                  type="text"
                  inputMode="url"
                  value={inspectUrl}
                  onChange={(e) => {
                    setInspectUrl(e.target.value);
                    if (e.target.value.trim()) setInspectRegistryId('');
                  }}
                  placeholder="https://example.org/docs"
                  className="w-full rounded-lg border border-[#332f29] bg-[#151412] px-3 py-2 font-mono text-xs text-[#f4f1ec] placeholder-[#6f685f] focus:border-[#e87a3d]/70 focus:outline-none"
                />
              </div>
              <div>
                <label htmlFor="inspect-resource-select" className="mb-1 block text-[11px] font-medium text-[#9d9589]">
                  Or pick canonical resource ({urlBearingResources.length})
                </label>
                <select
                  id="inspect-resource-select"
                  value={inspectRegistryId}
                  onChange={(e) => {
                    const val = e.target.value;
                    setInspectRegistryId(val);
                    const picked = urlBearingResources.find((r) => String(r.id) === val);
                    if (picked?.canonical_url) setInspectUrl(picked.canonical_url);
                  }}
                  className="w-full rounded-lg border border-[#332f29] bg-[#151412] px-2.5 py-2 text-xs text-[#d8d1c7] focus:border-[#e87a3d]/70 focus:outline-none"
                >
                  <option value="">Choose resource...</option>
                  {urlBearingResources.map((r) => (
                    <option key={r.id} value={String(r.id)}>
                      {r.canonical_name} ({r.domain || 'url'})
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex items-end gap-2">
                <button
                  type="submit"
                  disabled={inspecting}
                  className="inline-flex h-[34px] items-center gap-1.5 whitespace-nowrap rounded-lg bg-[#e87a3d] px-4 text-xs font-semibold text-[#151412] transition hover:bg-[#f08b53] disabled:opacity-60 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#e87a3d]/70"
                >
                  {inspecting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Globe className="h-3.5 w-3.5" />}
                  Inspect Website
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1 text-xs text-[#9d9589]">
              <div className="flex flex-wrap items-center gap-4">
                <label className="inline-flex cursor-pointer items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={checkRobots}
                    onChange={(e) => setCheckRobots(e.target.checked)}
                    className="h-3.5 w-3.5 accent-[#e87a3d]"
                  />
                  Check robots.txt
                </label>
                <label className="inline-flex cursor-pointer items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={forceInspect}
                    onChange={(e) => setForceInspect(e.target.checked)}
                    className="h-3.5 w-3.5 accent-[#e87a3d]"
                  />
                  Force refresh (bypass 24h cache)
                </label>
              </div>
              <button
                type="button"
                disabled={verifying !== null}
                onClick={() => void runVerification('3B')}
                className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#332f29] bg-[#151412] px-3 py-1.5 text-xs font-medium text-[#f4f1ec] hover:border-[#e87a3d]/60 disabled:opacity-60"
              >
                {verifying === '3B' ? <Loader2 className="h-3.5 w-3.5 animate-spin text-[#e87a3d]" /> : <ShieldCheck className="h-3.5 w-3.5 text-[#e87a3d]" />}
                Verify 3B
              </button>
            </div>
          </form>

          {/* 3B Verification Results */}
          {verify3B && (
            <section className="rounded-xl border border-[#2d2923] bg-[#1d1b18] p-4" aria-label="Stage 3B Verification Results">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-xs font-semibold text-[#f4f1ec]">Stage 3B Verification</h2>
                <span className={`font-mono text-xs tabular-nums ${statusTextColor(verify3B.status)}`}>
                  {verify3B.passed}/{verify3B.total} passed · {verify3B.status}
                </span>
              </div>
              <ul className="divide-y divide-[#2a2621] text-xs">
                {verify3B.checks.map((c) => (
                  <li key={c.name} className="flex flex-wrap items-start justify-between gap-2 py-2">
                    <div className="flex min-w-0 items-start gap-2">
                      {c.ok ? (
                        <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#4ea876]" />
                      ) : (
                        <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#d45a4f]" />
                      )}
                      <span className="font-medium text-[#f4f1ec]">{c.name}</span>
                    </div>
                    <span className="break-words font-mono text-[11px] text-[#9d9589]">{c.detail}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {/* Saved Inspections + Structured Detail */}
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-[320px_minmax(0,1fr)]">
            <div className="min-w-0 overflow-hidden rounded-xl border border-[#2d2923] bg-[#1d1b18]">
              <div className="border-b border-[#2b2722] px-4 py-2.5 text-xs font-medium text-[#9d9589]">
                Saved inspections ({data.inspections.length})
              </div>
              <ul className="max-h-[540px] divide-y divide-[#26221d] overflow-y-auto">
                {data.inspections.map((insp) => {
                  const isSel = insp.id === selectedInspectionId;
                  return (
                    <li key={insp.id} className={isSel ? 'bg-[#e87a3d]/10' : 'hover:bg-[#23201c]'}>
                      <button
                        type="button"
                        onClick={() => setSelectedInspectionId(insp.id)}
                        className="w-full px-4 py-3 text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#e87a3d]/70"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <span className="truncate text-xs font-semibold text-[#f4f1ec]">
                            {insp.resource_name || insp.domain || insp.normalized_url}
                          </span>
                          <span className={`shrink-0 text-[11px] font-medium capitalize ${statusTextColor(insp.status)}`}>
                            {insp.status}
                          </span>
                        </div>
                        <div className="mt-1 truncate font-mono text-[10px] text-[#847d73]">{insp.normalized_url}</div>
                        <div className="mt-1 flex flex-wrap items-center gap-x-1.5 text-[10px] text-[#6f685f]">
                          <span className="font-mono tabular-nums">HTTP {insp.http_status ?? '—'}</span>
                          <span aria-hidden="true">·</span>
                          <span className="tabular-nums">{insp.response_time_ms ?? 0} ms</span>
                          <span aria-hidden="true">·</span>
                          <span>{formatDateTime(insp.last_checked_at)}</span>
                        </div>
                      </button>
                    </li>
                  );
                })}
                {data.inspections.length === 0 && (
                  <li className="px-4 py-10 text-center text-xs text-[#847d73]">
                    No website inspections saved yet. Inspect any public URL above to analyze metadata, JSON-LD, Readability content, accessibility, and performance.
                  </li>
                )}
              </ul>
            </div>

            {/* Selected Inspection Output */}
            <div className="min-w-0 rounded-xl border border-[#2d2923] bg-[#1d1b18] p-4 sm:p-5">
              {selectedInspection ? (
                <div className="space-y-4">
                  <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[#2b2722] pb-3.5">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-x-2 text-xs text-[#9d9589]">
                        <span className={`font-semibold capitalize ${statusTextColor(selectedInspection.status)}`}>
                          {selectedInspection.status}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums">HTTP {selectedInspection.http_status ?? '—'}</span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums">{formatBytes(selectedInspection.content_bytes)}</span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums">{selectedInspection.response_time_ms ?? 0} ms</span>
                      </div>
                      <h2 className="mt-1 break-words text-sm font-semibold text-[#f4f1ec]">
                        {selectedInspection.metadata?.title || selectedInspection.domain || selectedInspection.normalized_url}
                      </h2>
                      {safeExternalUrl(selectedInspection.final_url || selectedInspection.normalized_url) && (
                        <a
                          href={safeExternalUrl(selectedInspection.final_url || selectedInspection.normalized_url)!}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="mt-1 inline-flex max-w-full items-center gap-1 break-all font-mono text-[11px] text-[#e87a3d] hover:underline"
                        >
                          {selectedInspection.final_url || selectedInspection.normalized_url}
                          <ExternalLink className="h-3 w-3 shrink-0" />
                        </a>
                      )}
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <button
                        type="button"
                        disabled={inspecting}
                        onClick={() => void runInspect(undefined, { url: selectedInspection.input_url, registry_id: selectedInspection.registry_id, force: true })}
                        className="inline-flex items-center gap-1 rounded-lg border border-[#332f29] bg-[#151412] px-2.5 py-1.5 text-xs text-[#d8d1c7] hover:border-[#e87a3d]/60 disabled:opacity-60"
                      >
                        <RefreshCw className="h-3 w-3" />
                        Re-inspect
                      </button>
                      <button
                        type="button"
                        disabled={deletingInspId === selectedInspection.id}
                        onClick={() => void deleteInspection(selectedInspection.id)}
                        aria-label="Delete inspection"
                        className="rounded-lg border border-[#332f29] bg-[#151412] p-1.5 text-[#847d73] hover:border-[#d45a4f]/60 hover:text-[#d45a4f] disabled:opacity-60"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>

                  {selectedInspection.error_message && (
                    <div className="flex items-start gap-2 rounded-lg border border-[#d9a043]/40 bg-[#d9a043]/10 p-3 text-xs text-[#f3d49b]">
                      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#d9a043]" />
                      <div className="min-w-0">
                        <div className="font-medium">
                          {selectedInspection.error_kind || 'notice'}
                          {selectedInspection.preserved_previous && ' · Previous valid inspection preserved'}
                        </div>
                        <p className="mt-0.5 break-words text-[11px]">{selectedInspection.error_message}</p>
                      </div>
                    </div>
                  )}

                  {/* Inspection Sub-Tabs */}
                  <div className="flex flex-wrap gap-1 border-b border-[#2b2722] pb-2">
                    {(
                      [
                        { id: 'overview', label: 'Overview & Headers', icon: Lock },
                        { id: 'metadata', label: 'Metadata & JSON-LD', icon: Layers },
                        { id: 'content', label: 'Content', icon: FileText },
                        { id: 'a11y', label: 'Accessibility', icon: ShieldCheck },
                        { id: 'perf', label: 'Performance', icon: Sparkles },
                        { id: 'robots', label: 'Robots & Provenance', icon: Globe },
                      ] as const
                    ).map((st) => {
                      const Icon = st.icon;
                      return (
                        <button
                          key={st.id}
                          type="button"
                          onClick={() => setInspDetailTab(st.id)}
                          className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-xs font-medium transition ${
                            inspDetailTab === st.id
                              ? 'bg-[#e87a3d]/15 text-[#f4f1ec]'
                              : 'text-[#847d73] hover:bg-[#23201c] hover:text-[#f4f1ec]'
                          }`}
                        >
                          <Icon className="h-3 w-3" />
                          {st.label}
                        </button>
                      );
                    })}
                  </div>

                  {inspDetailTab === 'overview' && (
                    <div className="space-y-4 text-xs">
                      <dl className="divide-y divide-[#26221d]">
                        {[
                          { k: 'HTTPS', v: selectedInspection.security_headers?.https ? 'Enabled' : 'No' },
                          { k: 'Strict-Transport-Security', v: selectedInspection.security_headers?.strict_transport_security || 'Not sent' },
                          { k: 'Content-Security-Policy', v: selectedInspection.security_headers?.content_security_policy || 'Not sent' },
                          { k: 'X-Content-Type-Options', v: selectedInspection.security_headers?.x_content_type_options || 'Not sent' },
                          { k: 'X-Frame-Options', v: selectedInspection.security_headers?.x_frame_options || 'Not sent' },
                          { k: 'Referrer-Policy', v: selectedInspection.security_headers?.referrer_policy || 'Not sent' },
                          { k: 'Content-Type', v: selectedInspection.content_type || '—' },
                        ].map((r) => (
                          <div key={r.k} className="grid grid-cols-1 gap-1 py-2 sm:grid-cols-[190px_minmax(0,1fr)]">
                            <dt className="text-[#847d73]">{r.k}</dt>
                            <dd className="break-words font-mono text-[11px] text-[#f4f1ec]">{r.v}</dd>
                          </div>
                        ))}
                      </dl>
                      {selectedInspection.redirect_chain.length > 0 && (
                        <div>
                          <h3 className="mb-1.5 text-xs font-semibold text-[#f4f1ec]">Redirect Chain ({selectedInspection.redirect_chain.length})</h3>
                          <ol className="space-y-1 font-mono text-[11px] text-[#9d9589]">
                            {selectedInspection.redirect_chain.map((hop, idx) => (
                              <li key={idx} className="break-all">
                                {idx + 1}. HTTP {hop.status} · {hop.url} → {hop.location} ({hop.elapsed_ms} ms)
                              </li>
                            ))}
                          </ol>
                        </div>
                      )}
                    </div>
                  )}

                  {inspDetailTab === 'metadata' && (
                    <div className="space-y-4 text-xs">
                      <dl className="divide-y divide-[#26221d]">
                        {[
                          { k: 'Title', v: selectedInspection.metadata?.title },
                          { k: 'Description', v: selectedInspection.metadata?.description },
                          { k: 'Canonical URL', v: selectedInspection.metadata?.canonical_url },
                          { k: 'Site Name', v: selectedInspection.metadata?.site_name },
                          { k: 'Author', v: selectedInspection.metadata?.author },
                          { k: 'Language / Charset', v: [selectedInspection.metadata?.language, selectedInspection.metadata?.charset].filter(Boolean).join(' · ') || null },
                          { k: 'Viewport', v: selectedInspection.metadata?.viewport },
                          { k: 'Robots Meta', v: selectedInspection.metadata?.robots_meta },
                          { k: 'Generator', v: selectedInspection.metadata?.generator },
                          { k: 'OpenGraph / Twitter Tags', v: `${selectedInspection.metadata?.og_tag_count ?? 0} OG · ${selectedInspection.metadata?.twitter_tag_count ?? 0} Twitter` },
                          { k: 'JSON-LD Blocks', v: `${selectedInspection.structured_data?.json_ld_count ?? 0} blocks · ${selectedInspection.structured_data?.json_ld_errors ?? 0} parse errors` },
                          { k: 'JSON-LD @types', v: (selectedInspection.structured_data?.json_ld_types || []).join(', ') || 'None' },
                        ].map((r) => (
                          <div key={r.k} className="grid grid-cols-1 gap-1 py-2 sm:grid-cols-[175px_minmax(0,1fr)]">
                            <dt className="text-[#847d73]">{r.k}</dt>
                            <dd className="break-words text-[#f4f1ec]">{r.v || '—'}</dd>
                          </div>
                        ))}
                      </dl>
                      {(selectedInspection.metadata?.feeds || []).length > 0 && (
                        <div>
                          <h3 className="mb-1 text-xs font-semibold text-[#f4f1ec]">Discovered Feeds</h3>
                          <ul className="space-y-1 font-mono text-[11px] text-[#9d9589]">
                            {(selectedInspection.metadata.feeds || []).map((f) => (
                              <li key={f.url} className="break-all">
                                {f.title || f.type} · {f.url}
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                    </div>
                  )}

                  {inspDetailTab === 'content' && (
                    <div className="space-y-4 text-xs">
                      <div className="flex flex-wrap items-center gap-x-2 text-[11px] text-[#9d9589]">
                        <span>{selectedInspection.content?.readability_used ? 'Readability extracted' : 'Fallback textContent'}</span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums">{selectedInspection.content?.word_count ?? 0} words</span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums">{selectedInspection.content?.reading_time_min ?? 0} min read</span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums">{selectedInspection.content?.paragraph_count ?? 0} paragraphs</span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums">{selectedInspection.content?.code_block_count ?? 0} code blocks</span>
                      </div>
                      {selectedInspection.content?.excerpt && (
                        <p className="rounded-lg border border-[#26221d] bg-[#151412] p-3 leading-relaxed text-[#d8d1c7]">
                          {selectedInspection.content.excerpt}
                        </p>
                      )}
                      {selectedInspection.content?.link_counts && (
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px] text-[#9d9589]">
                          <span>Links: {selectedInspection.content.link_counts.total}</span>
                          <span>Internal: {selectedInspection.content.link_counts.internal}</span>
                          <span>External: {selectedInspection.content.link_counts.external}</span>
                          <span>Social: {selectedInspection.content.link_counts.social}</span>
                          <span>Repos: {selectedInspection.content.link_counts.repo}</span>
                        </div>
                      )}
                      {(selectedInspection.content?.headings || []).length > 0 && (
                        <div>
                          <h3 className="mb-1.5 text-xs font-semibold text-[#f4f1ec]">Heading Outline</h3>
                          <ul className="space-y-1 text-[11px] text-[#d8d1c7]">
                            {(selectedInspection.content.headings || []).slice(0, 18).map((h, i) => (
                              <li key={i} className="truncate" style={{ paddingLeft: `${Math.max(0, (h.level - 1) * 12)}px` }}>
                                <span className="mr-1.5 font-mono text-[#736c63]">H{h.level}</span>
                                {h.text}
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                    </div>
                  )}

                  {inspDetailTab === 'a11y' && (
                    <div className="space-y-3 text-xs">
                      <div className="flex flex-wrap items-center gap-x-2 text-[11px] text-[#9d9589]">
                        <span className="font-mono font-semibold tabular-nums text-[#f4f1ec]">
                          {selectedInspection.accessibility?.checks_passed ?? 0}/{selectedInspection.accessibility?.checks_total ?? 0} structural checks passed
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>Images missing alt: {selectedInspection.accessibility?.images_missing_alt ?? 0}/{selectedInspection.accessibility?.images_total ?? 0}</span>
                        <span aria-hidden="true">·</span>
                        <span>Landmarks: {selectedInspection.accessibility?.landmark_count ?? 0}</span>
                      </div>
                      {(selectedInspection.accessibility?.issues || []).length === 0 ? (
                        <div className="flex items-center gap-2 text-[#4ea876]">
                          <CheckCircle2 className="h-4 w-4" />
                          No deterministic structural accessibility issues flagged on this HTML snapshot.
                        </div>
                      ) : (
                        <ul className="divide-y divide-[#26221d] border-y border-[#26221d]">
                          {(selectedInspection.accessibility.issues || []).map((issue, i) => (
                            <li key={i} className="flex flex-wrap items-start justify-between gap-2 py-2">
                              <div>
                                <span className={`mr-2 font-mono text-[10px] uppercase ${issue.severity === 'high' ? 'text-[#d45a4f]' : issue.severity === 'medium' ? 'text-[#d9a043]' : 'text-[#9d9589]'}`}>
                                  {issue.severity}
                                </span>
                                <span className="font-mono text-[11px] text-[#f4f1ec]">{issue.rule}</span>
                              </div>
                              <span className="text-[11px] text-[#b9b2a7]">{issue.detail}</span>
                            </li>
                          ))}
                        </ul>
                      )}
                      <p className="text-[11px] text-[#736c63]">
                        Static HTML checks only; does not evaluate rendered color contrast or dynamic keyboard focus order.
                      </p>
                    </div>
                  )}

                  {inspDetailTab === 'perf' && (
                    <dl className="divide-y divide-[#26221d] text-xs">
                      {[
                        { k: 'HTML document size', v: `${formatBytes(selectedInspection.performance?.html_bytes)}${selectedInspection.performance?.truncated ? ' (capped at 1.2 MB)' : ''}` },
                        { k: 'Response time (TTFB + read)', v: `${selectedInspection.performance?.response_time_ms ?? 0} ms` },
                        { k: 'Content encoding', v: selectedInspection.performance?.content_encoding || 'None reported' },
                        { k: 'External scripts', v: String(selectedInspection.performance?.external_script_count ?? 0) },
                        { k: 'Render-blocking head scripts', v: String(selectedInspection.performance?.render_blocking_scripts ?? 0) },
                        { k: 'Inline scripts / bytes', v: `${selectedInspection.performance?.inline_script_count ?? 0} · ${formatBytes(selectedInspection.performance?.inline_script_bytes)}` },
                        { k: 'Stylesheets / inline CSS', v: `${selectedInspection.performance?.stylesheet_count ?? 0} · ${formatBytes(selectedInspection.performance?.inline_style_bytes)}` },
                        { k: 'Images / lazy-loaded', v: `${selectedInspection.performance?.image_count ?? 0} · ${selectedInspection.performance?.lazy_image_count ?? 0} lazy` },
                        { k: 'Preload / preconnect hints', v: String(selectedInspection.performance?.preload_or_preconnect_count ?? 0) },
                      ].map((r) => (
                        <div key={r.k} className="grid grid-cols-1 gap-1 py-2 sm:grid-cols-[200px_minmax(0,1fr)]">
                          <dt className="text-[#847d73]">{r.k}</dt>
                          <dd className="font-mono tabular-nums text-[#f4f1ec]">{r.v}</dd>
                        </div>
                      ))}
                    </dl>
                  )}

                  {inspDetailTab === 'robots' && (
                    <div className="space-y-4 text-xs">
                      <dl className="divide-y divide-[#26221d]">
                        <div className="grid grid-cols-1 gap-1 py-2 sm:grid-cols-[150px_minmax(0,1fr)]">
                          <dt className="text-[#847d73]">Robots Checked</dt>
                          <dd className="text-[#f4f1ec]">{selectedInspection.robots?.checked ? 'Yes' : 'Skipped'}</dd>
                        </div>
                        <div className="grid grid-cols-1 gap-1 py-2 sm:grid-cols-[150px_minmax(0,1fr)]">
                          <dt className="text-[#847d73]">Allowed for bot</dt>
                          <dd className="text-[#f4f1ec]">
                            {selectedInspection.robots?.allowed === true ? 'Allowed' : selectedInspection.robots?.allowed === false ? 'Disallowed' : 'Unknown'}
                          </dd>
                        </div>
                        <div className="grid grid-cols-1 gap-1 py-2 sm:grid-cols-[150px_minmax(0,1fr)]">
                          <dt className="text-[#847d73]">Crawl-delay</dt>
                          <dd className="font-mono tabular-nums text-[#f4f1ec]">
                            {selectedInspection.robots?.crawl_delay != null ? `${selectedInspection.robots.crawl_delay}s` : 'None declared'}
                          </dd>
                        </div>
                        <div className="grid grid-cols-1 gap-1 py-2 sm:grid-cols-[150px_minmax(0,1fr)]">
                          <dt className="text-[#847d73]">Sitemaps</dt>
                          <dd className="break-all font-mono text-[11px] text-[#b9b2a7]">
                            {(selectedInspection.robots?.sitemaps || []).join(', ') || 'None declared'}
                          </dd>
                        </div>
                      </dl>

                      <div>
                        <h3 className="mb-1.5 text-xs font-semibold text-[#f4f1ec]">Section Provenance</h3>
                        <dl className="divide-y divide-[#26221d] border-y border-[#26221d]">
                          {Object.entries(selectedInspection.provenance || {}).map(([k, v]) => (
                            <div key={k} className="grid grid-cols-1 gap-1 py-1.5 sm:grid-cols-[150px_minmax(0,1fr)]">
                              <dt className="font-mono text-[11px] text-[#847d73]">{k}</dt>
                              <dd className="break-words font-mono text-[11px] text-[#d8d1c7]">{v}</dd>
                            </div>
                          ))}
                        </dl>
                      </div>
                    </div>
                  )}
                </div>
              ) : (
                <div className="py-12 text-center text-xs text-[#847d73]">
                  Inspect a public website above or select a saved inspection on the left.
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ───────── STAGE 3C: REPOSITORY INTELLIGENCE ───────── */}
      {tab === '3c' && data && (
        <ResearchLab3CPanel
          repos={data.repos || []}
          resources={data.resources}
          verifying={verifying === '3C'}
          verifyResult={verify3C}
          onVerify={() => void runVerification('3C')}
          onReload={() => load(true)}
          showToast={showToast}
        />
      )}

      {/* ───────── STAGE 3D: RESOURCE RESEARCH ───────── */}
      {tab === '3d' && data && (
        <ResearchLab3DPanel
          items={data.research || []}
          resources={data.resources}
          verifying={verifying === '3D'}
          verifyResult={verify3D}
          onVerify={() => void runVerification('3D')}
          onReload={() => load(true)}
          showToast={showToast}
        />
      )}

      {/* ───────── STAGE 3E: CLAIM EXTRACTION & VERIFICATION ───────── */}
      {tab === '3e' && data && (
        <ResearchLab3EPanel
          verifying={verifying === '3E'}
          verifyResult={verify3E}
          onVerify={() => void runVerification('3E')}
          onReloadOverview={() => load(true)}
          showToast={showToast}
        />
      )}

      {/* ───────── STAGE 3F: SOURCE TRUST, CITATIONS & CONTRADICTIONS ───────── */}
      {tab === '3f' && data && (
        <ResearchLab3FPanel
          verifying={verifying === '3F'}
          verifyResult={verify3F}
          onVerify={() => void runVerification('3F')}
          onReloadOverview={() => load(true)}
          showToast={showToast}
        />
      )}

      {/* ───────── STAGE 3G: RESEARCH HISTORY, DIFFS & REFRESH SCHEDULES ───────── */}
      {tab === '3g' && data && (
        <ResearchLab3GPanel
          verifying={verifying === '3G'}
          verifyResult={verify3G}
          onVerify={() => void runVerification('3G')}
          onReloadOverview={() => load(true)}
          showToast={showToast}
        />
      )}

      {/* ───────── DEPENDENCIES, SAFEGUARDS & RUN HISTORY ───────── */}
      {tab === 'deps' && data && (
        <div className="space-y-5">
          <section className="rounded-xl border border-[#2d2923] bg-[#1d1b18] p-4 sm:p-5">
            <h2 className="text-sm font-semibold text-[#f4f1ec]">Adopted Open-Source Dependencies</h2>
            <p className="mt-1 text-xs text-[#9d9589]">
              Every package runs locally with permissive open-source licensing and zero paid APIs or cloud inference.
            </p>
            <div className="mt-4 overflow-x-auto">
              <table className="w-full min-w-[600px] text-left text-xs">
                <thead className="border-b border-[#2b2722] text-[11px] text-[#847d73]">
                  <tr>
                    <th className="pb-2 pr-4 font-medium">Package</th>
                    <th className="pb-2 pr-4 font-medium">Version</th>
                    <th className="pb-2 pr-4 font-medium">License</th>
                    <th className="pb-2 pr-4 font-medium">Stage</th>
                    <th className="pb-2 font-medium">Role</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#26221d]">
                  {data.dependencies.map((d) => (
                    <tr key={d.name}>
                      <td className="py-2.5 pr-4 font-mono text-[#e87a3d]">
                        <a href={d.repository} target="_blank" rel="noopener noreferrer" className="hover:underline">
                          {d.name}
                        </a>
                      </td>
                      <td className="py-2.5 pr-4 font-mono tabular-nums text-[#d8d1c7]">{d.version}</td>
                      <td className="py-2.5 pr-4 text-[#d8d1c7]">{d.license}</td>
                      <td className="py-2.5 pr-4 font-mono text-[#9d9589]">{d.stage}</td>
                      <td className="py-2.5 text-[#b9b2a7]">{d.purpose}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section className="rounded-xl border border-[#2d2923] bg-[#1d1b18] p-4 sm:p-5">
            <h2 className="text-sm font-semibold text-[#f4f1ec]">URL &amp; Data Safeguards</h2>
            <ul className="mt-3 space-y-2 text-xs text-[#b9b2a7]">
              {data.safeguards.map((s) => (
                <li key={s} className="flex items-start gap-2">
                  <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#4ea876]" />
                  <span>{s}</span>
                </li>
              ))}
            </ul>
          </section>

          <section className="rounded-xl border border-[#2d2923] bg-[#1d1b18] p-4 sm:p-5">
            <h2 className="text-sm font-semibold text-[#f4f1ec]">Recent Research Lab Runs</h2>
            {data.runs.length === 0 ? (
              <p className="mt-2 text-xs text-[#847d73]">No enrichment or inspection runs recorded yet.</p>
            ) : (
              <ul className="mt-3 divide-y divide-[#26221d] text-xs">
                {data.runs.map((run) => (
                  <li key={run.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                    <div className="min-w-0">
                      <span className="mr-2 font-mono text-[11px] text-[#e87a3d]">{run.stage}</span>
                      <span className="font-medium text-[#f4f1ec]">{run.target_label}</span>
                      <span className="mx-1.5 text-[#6f685f]">·</span>
                      <span className="text-[#9d9589]">{run.summary}</span>
                    </div>
                    <div className="shrink-0 font-mono text-[11px] tabular-nums text-[#847d73]">
                      <span className={statusTextColor(run.status)}>{run.status}</span> · {run.duration_ms} ms · {formatDateTime(run.created_at)}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      )}
    </div>
  );
};
