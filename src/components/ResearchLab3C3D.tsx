import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  ExternalLink,
  FolderGit2,
  GitFork,
  Globe,
  Loader2,
  Package,
  RefreshCw,
  ShieldCheck,
  Star,
  Trash2,
  XCircle,
} from 'lucide-react';

export interface RepoReadme {
  present?: boolean;
  path?: string | null;
  source_url?: string | null;
  title?: string | null;
  summary?: string | null;
  word_count?: number;
  heading_count?: number;
  headings?: Array<{ depth: number; text: string }>;
  code_block_count?: number;
  code_languages?: string[];
  install_commands?: string[];
  badges_count?: number;
  links_count?: number;
  docs_links?: string[];
  related_links?: string[];
  truncated?: boolean;
}

export interface RepoManifest {
  file: string;
  ecosystem: string;
  source_url: string;
  name?: string | null;
  version?: string | null;
  license?: string | null;
  description?: string | null;
  dependency_count: number;
  dependencies: Array<{ name: string; spec: string; scope: string }>;
  parse_error?: string | null;
}

export interface RepoRelease {
  tag: string;
  name: string | null;
  published_at: string | null;
  prerelease: boolean;
  draft: boolean;
  url: string | null;
  notes_excerpt: string | null;
}

export interface RelatedResource {
  url: string;
  label: string;
  kind: string;
  source: string;
  dedupe_key: string;
}

export interface RepoIntelligenceItem {
  id: number;
  registry_id: number | null;
  resource_name?: string | null;
  repo_host: string;
  owner: string;
  repo: string;
  canonical_key: string;
  input_url: string;
  final_url: string | null;
  status: 'analyzed' | 'partial' | 'blocked' | 'failed' | 'unavailable';
  default_branch: string | null;
  description: string | null;
  homepage_url: string | null;
  license_spdx: string | null;
  license_name: string | null;
  stars: number | null;
  forks: number | null;
  open_issues: number | null;
  watchers: number | null;
  archived: boolean;
  fork: boolean;
  pushed_at: string | null;
  languages: Record<string, number>;
  topics: string[];
  readme: RepoReadme;
  manifests: RepoManifest[];
  releases: RepoRelease[];
  activity: {
    days_since_push?: number | null;
    repo_age_days?: number | null;
    release_count_sampled?: number;
    latest_release_tag?: string | null;
    latest_release_at?: string | null;
    activity_tier?: string;
    community_files?: string[];
  };
  related_resources: RelatedResource[];
  provenance: Record<string, { source: string; url: string | null; fetched_at: number }>;
  error_message: string | null;
  error_kind: string | null;
  rate_limit_remaining: number | null;
  last_checked_at: number;
  preserved_previous: boolean;
  attempt_count: number;
  response_time_ms: number | null;
}

export interface ResourceResearchItem {
  id: number;
  registry_id: number | null;
  resource_name?: string | null;
  resource_kind: string;
  research_key: string;
  canonical_name: string;
  target_url: string | null;
  final_url: string | null;
  domain: string | null;
  status: 'researched' | 'partial' | 'blocked' | 'failed' | 'unavailable';
  summary: {
    title?: string | null;
    description?: string | null;
    kind_detected?: string;
    publisher?: string | null;
    license?: string | null;
    version?: string | null;
    language?: string | null;
    stars?: number | null;
    topics?: string[];
    reading_time_min?: number | null;
    word_count?: number | null;
  };
  sources: Array<{
    adapter: string;
    status: string;
    url: string | null;
    http_status: number | null;
    elapsed_ms: number;
    detail: string;
  }>;
  documentation: {
    docs_urls?: string[];
    feeds?: Array<{ url: string; title: string | null; type: string; item_count?: number }>;
    sitemaps?: Array<{ url: string; url_count?: number }>;
    robots_allowed?: boolean | null;
    excerpt?: string | null;
    headings?: string[];
    readme_present?: boolean;
  };
  key_facts: Array<{ label: string; value: string; source: string; source_url: string | null }>;
  related_resources: RelatedResource[];
  vault_context: {
    registry_id?: number;
    canonical_name?: string;
    category?: string;
    subcategory?: string;
    resource_type?: string;
    aliases?: string[];
    evidence_count?: number;
    related_in_vault?: Array<{ registry_id: number; name: string; url: string | null; type: string; domain: string | null }>;
  };
  gaps: string[];
  provenance: Record<string, { source: string; url: string | null; fetched_at: number }>;
  error_message: string | null;
  error_kind: string | null;
  last_checked_at: number;
  preserved_previous: boolean;
  attempt_count: number;
  response_time_ms: number | null;
}

export interface SimpleCanonicalResource {
  id: number;
  canonical_name: string;
  canonical_url: string | null;
  domain: string | null;
  resource_type: string;
  category: string;
}

export interface SubstageVerifyResult {
  substage: string;
  status: 'passed' | 'partial' | 'failed';
  passed: number;
  total: number;
  checks: { name: string; ok: boolean; detail: string }[];
}

function safeHref(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const u = new URL(raw);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.toString() : null;
  } catch {
    return null;
  }
}

function statusColor(status: string): string {
  if (status === 'analyzed' || status === 'researched' || status === 'passed' || status === 'ok') return 'text-[#4ea876]';
  if (status === 'partial' || status === 'unavailable' || status === 'rate_limited' || status === 'skipped') return 'text-[#d9a043]';
  if (status === 'failed' || status === 'blocked') return 'text-[#d45a4f]';
  return 'text-[#847d73]';
}

function fmtDate(tsS: number | null | undefined): string {
  if (!tsS) return '—';
  try {
    return new Date(tsS * 1000).toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '—';
  }
}

function fmtShortIso(iso: string | null | undefined): string {
  if (!iso) return '—';
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return iso;
  return new Date(ms).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

function VerifyOutputPanel({ label, result }: { label: string; result: SubstageVerifyResult }) {
  return (
    <section className="rounded-xl border border-[#2d2923] bg-[#1d1b18] p-4" aria-label={`${label} Results`}>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-xs font-semibold text-[#f4f1ec]">{label}</h2>
        <span className={`font-mono text-xs tabular-nums ${statusColor(result.status)}`}>
          {result.passed}/{result.total} passed · {result.status}
        </span>
      </div>
      <ul className="divide-y divide-[#2a2621] text-xs">
        {result.checks.map((c) => (
          <li key={c.name} className="flex flex-col gap-1 py-2 sm:flex-row sm:items-start sm:justify-between sm:gap-3">
            <div className="flex min-w-0 items-start gap-2">
              {c.ok ? (
                <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#4ea876]" />
              ) : (
                <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#d45a4f]" />
              )}
              <span className="font-medium text-[#f4f1ec]">{c.name}</span>
            </div>
            <span className="break-words font-mono text-[11px] text-[#9d9589] sm:text-right">{c.detail}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

// ───────────────────── STAGE 3C PANEL ─────────────────────

export function ResearchLab3CPanel({
  repos,
  resources,
  verifying,
  verifyResult,
  onVerify,
  onReload,
  showToast,
}: {
  repos: RepoIntelligenceItem[];
  resources: SimpleCanonicalResource[];
  verifying: boolean;
  verifyResult: SubstageVerifyResult | null;
  onVerify: () => void;
  onReload: () => Promise<void>;
  showToast: (kind: 'ok' | 'warn' | 'err', text: string) => void;
}) {
  const repoCandidates = useMemo(
    () => resources.filter((r) => /github\.com\/[^/]+\/[^/]+|gitlab\.com\/[^/]+\/[^/]+/i.test(r.canonical_url || '')),
    [resources]
  );

  const [urlInput, setUrlInput] = useState('');
  const [selectedRegistryId, setSelectedRegistryId] = useState('');
  const [force, setForce] = useState(false);
  const [busy, setBusy] = useState(false);
  const [deletingId, setDeletingId] = useState<number | null>(null);
  const [selectedId, setSelectedId] = useState<number | null>(repos[0]?.id ?? null);
  const [detailTab, setDetailTab] = useState<'overview' | 'readme' | 'manifests' | 'releases' | 'related'>('overview');

  const activeRepo = useMemo(() => {
    if (selectedId && repos.some((r) => r.id === selectedId)) {
      return repos.find((r) => r.id === selectedId) || null;
    }
    return repos[0] ?? null;
  }, [repos, selectedId]);

  const langEntries = useMemo(() => {
    if (!activeRepo?.languages) return [];
    const entries = Object.entries(activeRepo.languages).sort((a, b) => b[1] - a[1]);
    const total = entries.reduce((sum, [, n]) => sum + n, 0) || 1;
    return entries.map(([name, bytes]) => ({ name, bytes, pct: Math.round((bytes / total) * 1000) / 10 }));
  }, [activeRepo]);

  const runAnalyze = async (e?: React.FormEvent, override?: { url?: string; registry_id?: number | null; force?: boolean }) => {
    if (e) e.preventDefault();
    const targetUrl = override?.url ?? urlInput.trim();
    const regId = override?.registry_id !== undefined ? override.registry_id : selectedRegistryId ? Number(selectedRegistryId) : null;
    if (!targetUrl && !regId) {
      showToast('warn', 'Enter a public GitHub or GitLab repository URL or pick one from the vault.');
      return;
    }
    setBusy(true);
    try {
      const res = await fetch('/api/research-lab/3c/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          url: targetUrl || null,
          registry_id: regId,
          force: override?.force ?? force,
        }),
      });
      const json = (await res.json()) as { ok?: boolean; cached?: boolean; repo?: RepoIntelligenceItem; error?: string };
      if (!res.ok) {
        showToast('err', json.error || `Repository analysis failed (HTTP ${res.status}).`);
        return;
      }
      await onReload();
      if (json.repo?.id) setSelectedId(json.repo.id);
      if (json.cached) {
        showToast('ok', `Loaded cached repository analysis for ${json.repo?.canonical_key}.`);
      } else if (json.repo?.status === 'failed' || json.repo?.status === 'blocked') {
        showToast('warn', `Analysis ${json.repo.status}: ${json.repo.error_message || 'Request failed.'}`);
      } else {
        showToast('ok', `Analyzed ${json.repo?.owner}/${json.repo?.repo} (${json.repo?.manifests?.length ?? 0} manifests, ${json.repo?.releases?.length ?? 0} releases).`);
      }
    } catch (err) {
      showToast('err', err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const deleteRepo = async (id: number) => {
    setDeletingId(id);
    try {
      const res = await fetch(`/api/research-lab/3c/repos/${id}`, { method: 'DELETE' });
      if (!res.ok) {
        showToast('err', `Could not remove analysis (HTTP ${res.status}).`);
        return;
      }
      if (selectedId === id) setSelectedId(null);
      await onReload();
      showToast('ok', 'Removed cached repository analysis.');
    } catch (err) {
      showToast('err', err instanceof Error ? err.message : String(err));
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <div className="space-y-5">
      {/* Form + Verify 3C */}
      <form onSubmit={(e) => void runAnalyze(e)} className="space-y-3 rounded-xl border border-[#2d2923] bg-[#1d1b18] p-4">
        <div className="grid grid-cols-1 gap-3 md:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_auto]">
          <div>
            <label htmlFor="repo-intel-url" className="mb-1 block text-[11px] font-medium text-[#9d9589]">
              Public GitHub or GitLab repository URL
            </label>
            <input
              id="repo-intel-url"
              type="text"
              inputMode="url"
              value={urlInput}
              onChange={(e) => {
                setUrlInput(e.target.value);
                if (e.target.value.trim()) setSelectedRegistryId('');
              }}
              placeholder="https://github.com/SYSTRAN/faster-whisper"
              className="w-full rounded-lg border border-[#332f29] bg-[#151412] px-3 py-2 font-mono text-xs text-[#f4f1ec] placeholder-[#6f685f] focus:border-[#e87a3d]/70 focus:outline-none"
            />
          </div>
          <div>
            <label htmlFor="repo-intel-select" className="mb-1 block text-[11px] font-medium text-[#9d9589]">
              Or pick vault repository ({repoCandidates.length})
            </label>
            <select
              id="repo-intel-select"
              value={selectedRegistryId}
              onChange={(e) => {
                const v = e.target.value;
                setSelectedRegistryId(v);
                const picked = repoCandidates.find((r) => String(r.id) === v);
                if (picked?.canonical_url) setUrlInput(picked.canonical_url);
              }}
              className="w-full rounded-lg border border-[#332f29] bg-[#151412] px-2.5 py-2 text-xs text-[#d8d1c7] focus:border-[#e87a3d]/70 focus:outline-none"
            >
              <option value="">Choose repository...</option>
              {repoCandidates.map((r) => (
                <option key={r.id} value={String(r.id)}>
                  {r.canonical_name}
                </option>
              ))}
            </select>
          </div>
          <div className="flex items-end">
            <button
              type="submit"
              disabled={busy}
              className="inline-flex h-[34px] w-full items-center justify-center gap-1.5 whitespace-nowrap rounded-lg bg-[#e87a3d] px-4 text-xs font-semibold text-[#151412] transition hover:bg-[#f08b53] disabled:opacity-60 md:w-auto"
            >
              {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FolderGit2 className="h-3.5 w-3.5" />}
              Analyze Repo
            </button>
          </div>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3 pt-1 text-xs text-[#9d9589]">
          <label className="inline-flex cursor-pointer items-center gap-1.5">
            <input type="checkbox" checked={force} onChange={(e) => setForce(e.target.checked)} className="h-3.5 w-3.5 accent-[#e87a3d]" />
            Force refresh (bypass 24h cache)
          </label>
          <button
            type="button"
            disabled={verifying}
            onClick={onVerify}
            className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#332f29] bg-[#151412] px-3 py-1.5 text-xs font-medium text-[#f4f1ec] hover:border-[#e87a3d]/60 disabled:opacity-60"
          >
            {verifying ? <Loader2 className="h-3.5 w-3.5 animate-spin text-[#e87a3d]" /> : <ShieldCheck className="h-3.5 w-3.5 text-[#e87a3d]" />}
            Verify 3C
          </button>
        </div>
      </form>

      {verifyResult && <VerifyOutputPanel label="Stage 3C Verification" result={verifyResult} />}

      {/* Split List + Repo Detail */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,0.9fr)_minmax(0,1.4fr)]">
        <div className="min-w-0 overflow-hidden rounded-xl border border-[#2d2923] bg-[#1d1b18]">
          <div className="border-b border-[#2b2722] px-4 py-2.5 text-xs font-medium text-[#9d9589]">
            Analyzed repositories ({repos.length})
          </div>
          {repos.length === 0 ? (
            <div className="px-4 py-10 text-center text-xs text-[#847d73]">
              No repositories analyzed yet. Enter a GitHub or GitLab URL above to inspect metadata, README AST, manifests, and releases.
            </div>
          ) : (
            <ul className="max-h-[540px] divide-y divide-[#26221d] overflow-y-auto">
              {repos.map((r) => {
                const isSel = activeRepo?.id === r.id;
                return (
                  <li key={r.id}>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedId(r.id);
                        setDetailTab('overview');
                      }}
                      className={`w-full px-4 py-3 text-left transition ${isSel ? 'bg-[#e87a3d]/10' : 'hover:bg-[#23201c]'}`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="truncate font-mono text-xs font-semibold text-[#f4f1ec]">
                            {r.owner}/{r.repo}
                          </div>
                          <div className="mt-0.5 text-[11px] text-[#847d73]">
                            {r.repo_host}
                            {r.license_spdx ? ` · ${r.license_spdx}` : ''}
                            {r.stars !== null ? ` · ${r.stars.toLocaleString('en-US')} stars` : ''}
                          </div>
                        </div>
                        <span className={`shrink-0 text-[11px] font-medium capitalize ${statusColor(r.status)}`}>{r.status}</span>
                      </div>
                      <div className="mt-1 font-mono text-[10px] text-[#6f685f]">
                        {r.manifests?.length ?? 0} manifest(s) · {r.releases?.length ?? 0} release(s) · {fmtDate(r.last_checked_at)}
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <div className="min-w-0 rounded-xl border border-[#2d2923] bg-[#1d1b18] p-4 sm:p-5">
          {!activeRepo ? (
            <div className="py-12 text-center text-xs text-[#847d73]">Select an analyzed repository to inspect intelligence details.</div>
          ) : (
            <div className="space-y-4">
              <div className="space-y-2 border-b border-[#2b2722] pb-3.5">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-[#9d9589]">
                  <span className={`font-semibold capitalize ${statusColor(activeRepo.status)}`}>{activeRepo.status}</span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono">{activeRepo.canonical_key}</span>
                  {activeRepo.default_branch && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono">{activeRepo.default_branch}</span>
                    </>
                  )}
                  {activeRepo.rate_limit_remaining !== null && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono tabular-nums">API rem: {activeRepo.rate_limit_remaining}</span>
                    </>
                  )}
                </div>
                <h2 className="break-words text-sm font-semibold text-[#f4f1ec]">
                  {activeRepo.owner}/{activeRepo.repo}
                </h2>
                {activeRepo.description && <p className="text-xs leading-relaxed text-[#b9b2a7]">{activeRepo.description}</p>}
                {safeHref(activeRepo.final_url || activeRepo.input_url) && (
                  <a
                    href={safeHref(activeRepo.final_url || activeRepo.input_url)!}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex max-w-full items-center gap-1 break-all font-mono text-[11px] text-[#e87a3d] hover:underline"
                  >
                    {activeRepo.final_url || activeRepo.input_url}
                    <ExternalLink className="h-3 w-3 shrink-0" />
                  </a>
                )}
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void runAnalyze(undefined, { url: activeRepo.final_url || activeRepo.input_url, registry_id: activeRepo.registry_id, force: true })}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[#332f29] bg-[#151412] px-2.5 py-1.5 text-xs font-medium text-[#d8d1c7] hover:border-[#e87a3d]/60 disabled:opacity-60"
                  >
                    <RefreshCw className="h-3 w-3" />
                    Re-analyze
                  </button>
                  <button
                    type="button"
                    disabled={deletingId === activeRepo.id}
                    onClick={() => void deleteRepo(activeRepo.id)}
                    aria-label="Delete cached repository analysis"
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[#332f29] bg-[#151412] px-2.5 py-1.5 text-xs font-medium text-[#d45a4f] hover:border-[#d45a4f]/60 disabled:opacity-60"
                  >
                    <Trash2 className="h-3 w-3" />
                    Remove
                  </button>
                </div>
              </div>

              {activeRepo.error_message && (
                <div className="flex items-start gap-2 rounded-lg border border-[#d9a043]/40 bg-[#d9a043]/10 p-3 text-xs text-[#f3d49b]">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#d9a043]" />
                  <div className="min-w-0">
                    <div className="font-medium">
                      {activeRepo.error_kind || 'note'}
                      {activeRepo.preserved_previous && ' · Previous valid analysis preserved'}
                    </div>
                    <p className="mt-0.5 break-words text-[11px] text-[#e6c98e]">{activeRepo.error_message}</p>
                  </div>
                </div>
              )}

              {/* Sub-tabs */}
              <div className="flex flex-wrap gap-1 border-b border-[#2b2722] pb-2" role="tablist" aria-label="Repository detail views">
                {[
                  { id: 'overview', label: 'Overview & Activity' },
                  { id: 'readme', label: `README AST${activeRepo.readme?.present ? '' : ' (—)'}` },
                  { id: 'manifests', label: `Manifests (${activeRepo.manifests?.length ?? 0})` },
                  { id: 'releases', label: `Releases (${activeRepo.releases?.length ?? 0})` },
                  { id: 'related', label: `Related (${activeRepo.related_resources?.length ?? 0})` },
                ].map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    role="tab"
                    aria-selected={detailTab === t.id}
                    onClick={() => setDetailTab(t.id as typeof detailTab)}
                    className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition ${
                      detailTab === t.id ? 'bg-[#e87a3d]/15 text-[#f4f1ec]' : 'text-[#847d73] hover:text-[#f4f1ec]'
                    }`}
                  >
                    {t.label}
                  </button>
                ))}
              </div>

              {detailTab === 'overview' && (
                <div className="space-y-4 text-xs">
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                    <div className="rounded-lg border border-[#2b2722] bg-[#151412] p-2.5">
                      <div className="flex items-center gap-1 text-[10px] text-[#847d73]">
                        <Star className="h-3 w-3" /> Stars
                      </div>
                      <div className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-[#f4f1ec]">
                        {activeRepo.stars !== null ? activeRepo.stars.toLocaleString('en-US') : '—'}
                      </div>
                    </div>
                    <div className="rounded-lg border border-[#2b2722] bg-[#151412] p-2.5">
                      <div className="flex items-center gap-1 text-[10px] text-[#847d73]">
                        <GitFork className="h-3 w-3" /> Forks
                      </div>
                      <div className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-[#f4f1ec]">
                        {activeRepo.forks !== null ? activeRepo.forks.toLocaleString('en-US') : '—'}
                      </div>
                    </div>
                    <div className="rounded-lg border border-[#2b2722] bg-[#151412] p-2.5">
                      <div className="text-[10px] text-[#847d73]">License</div>
                      <div className="mt-0.5 truncate font-mono text-sm font-semibold text-[#f4f1ec]">
                        {activeRepo.license_spdx || '—'}
                      </div>
                    </div>
                    <div className="rounded-lg border border-[#2b2722] bg-[#151412] p-2.5">
                      <div className="text-[10px] text-[#847d73]">Activity</div>
                      <div className="mt-0.5 font-mono text-sm font-semibold capitalize text-[#f4f1ec]">
                        {activeRepo.activity?.activity_tier || 'unknown'}
                      </div>
                    </div>
                  </div>

                  <dl className="divide-y divide-[#26221d] border-y border-[#26221d]">
                    <div className="grid grid-cols-1 gap-1 py-2 sm:grid-cols-[140px_minmax(0,1fr)]">
                      <dt className="text-[#847d73]">Last push</dt>
                      <dd className="font-mono text-[#f4f1ec]">
                        {fmtShortIso(activeRepo.pushed_at)}
                        {activeRepo.activity?.days_since_push != null ? ` (${activeRepo.activity.days_since_push}d ago)` : ''}
                      </dd>
                    </div>
                    <div className="grid grid-cols-1 gap-1 py-2 sm:grid-cols-[140px_minmax(0,1fr)]">
                      <dt className="text-[#847d73]">Community files</dt>
                      <dd className="text-[#f4f1ec]">
                        {activeRepo.activity?.community_files?.length
                          ? activeRepo.activity.community_files.join(' · ')
                          : 'None detected at root'}
                      </dd>
                    </div>
                    {activeRepo.topics?.length > 0 && (
                      <div className="grid grid-cols-1 gap-1 py-2 sm:grid-cols-[140px_minmax(0,1fr)]">
                        <dt className="text-[#847d73]">Topics</dt>
                        <dd className="text-[#d8d1c7]">{activeRepo.topics.join(' · ')}</dd>
                      </div>
                    )}
                    <div className="grid grid-cols-1 gap-1 py-2 sm:grid-cols-[140px_minmax(0,1fr)]">
                      <dt className="text-[#847d73]">Provenance</dt>
                      <dd className="font-mono text-[11px] text-[#9d9589]">
                        {Object.entries(activeRepo.provenance || {}).map(([k, v]) => `${k}: ${v.source}`).join(' · ') || '—'}
                      </dd>
                    </div>
                  </dl>

                  {langEntries.length > 0 && (
                    <div>
                      <h3 className="mb-2 text-[11px] font-semibold text-[#9d9589]">Languages</h3>
                      <div className="space-y-1.5">
                        {langEntries.slice(0, 8).map((l) => (
                          <div key={l.name} className="flex items-center gap-3 text-[11px]">
                            <span className="w-28 truncate text-[#d8d1c7]">{l.name}</span>
                            <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-[#151412]">
                              <div className="h-full bg-[#e87a3d]" style={{ width: `${Math.max(2, l.pct)}%` }} />
                            </div>
                            <span className="w-12 text-right font-mono tabular-nums text-[#847d73]">{l.pct}%</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {detailTab === 'readme' && (
                <div className="space-y-3 text-xs">
                  {!activeRepo.readme?.present ? (
                    <div className="py-8 text-center text-[#847d73]">No README file could be retrieved for this repository.</div>
                  ) : (
                    <>
                      <div className="flex flex-wrap items-center gap-x-2 text-[11px] text-[#9d9589]">
                        <span className="font-mono">{activeRepo.readme.path}</span>
                        <span aria-hidden="true">·</span>
                        <span className="tabular-nums">{activeRepo.readme.word_count} words</span>
                        <span aria-hidden="true">·</span>
                        <span className="tabular-nums">{activeRepo.readme.heading_count} headings</span>
                        <span aria-hidden="true">·</span>
                        <span className="tabular-nums">{activeRepo.readme.code_block_count} code blocks</span>
                        <span aria-hidden="true">·</span>
                        <span className="tabular-nums">{activeRepo.readme.badges_count} badges</span>
                      </div>
                      {activeRepo.readme.summary && (
                        <p className="rounded-lg border border-[#2b2722] bg-[#151412] p-3 leading-relaxed text-[#d8d1c7]">
                          {activeRepo.readme.summary}
                        </p>
                      )}
                      {(activeRepo.readme.install_commands?.length ?? 0) > 0 && (
                        <div>
                          <h3 className="mb-1.5 text-[11px] font-semibold text-[#9d9589]">Detected install commands</h3>
                          <ul className="space-y-1">
                            {activeRepo.readme.install_commands!.map((cmd) => (
                              <li key={cmd} className="overflow-x-auto rounded border border-[#2b2722] bg-[#151412] px-2.5 py-1.5 font-mono text-[11px] text-[#f4f1ec]">
                                {cmd}
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                      {(activeRepo.readme.headings?.length ?? 0) > 0 && (
                        <div>
                          <h3 className="mb-1.5 text-[11px] font-semibold text-[#9d9589]">Document outline</h3>
                          <ul className="space-y-1 text-[11px] text-[#b9b2a7]">
                            {activeRepo.readme.headings!.slice(0, 14).map((h, i) => (
                              <li key={`${h.text}-${i}`} className="truncate" style={{ paddingLeft: `${Math.min(3, Math.max(0, h.depth - 1)) * 12}px` }}>
                                <span className="mr-1.5 font-mono text-[#6f685f]">H{h.depth}</span>
                                {h.text}
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                    </>
                  )}
                </div>
              )}

              {detailTab === 'manifests' && (
                <div className="space-y-3 text-xs">
                  {!activeRepo.manifests?.length ? (
                    <div className="py-8 text-center text-[#847d73]">No supported root manifests found (package.json, pyproject.toml, Cargo.toml, requirements.txt, go.mod, CITATION.cff, docker-compose.yml).</div>
                  ) : (
                    activeRepo.manifests.map((m) => (
                      <div key={m.file} className="rounded-lg border border-[#2b2722] bg-[#151412] p-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="font-mono text-xs font-semibold text-[#f4f1ec]">
                            {m.file}
                            {m.version ? <span className="ml-2 font-normal text-[#9d9589]">v{m.version}</span> : null}
                          </div>
                          <span className="text-[11px] text-[#847d73]">
                            {m.ecosystem} · {m.dependency_count} dep(s)
                            {m.license ? ` · ${m.license}` : ''}
                          </span>
                        </div>
                        {m.parse_error && <p className="mt-1 text-[11px] text-[#d45a4f]">{m.parse_error}</p>}
                        {m.dependencies?.length > 0 && (
                          <ul className="mt-2 grid grid-cols-1 gap-x-4 gap-y-1 border-t border-[#26221d] pt-2 text-[11px] sm:grid-cols-2">
                            {m.dependencies.slice(0, 16).map((d, idx) => (
                              <li key={`${d.name}-${idx}`} className="flex items-center justify-between gap-2">
                                <span className="truncate font-mono text-[#d8d1c7]">{d.name}</span>
                                <span className="shrink-0 font-mono text-[#736c63]">{d.spec}</span>
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                    ))
                  )}
                </div>
              )}

              {detailTab === 'releases' && (
                <div className="space-y-2 text-xs">
                  {!activeRepo.releases?.length ? (
                    <div className="py-8 text-center text-[#847d73]">No published releases found for this repository.</div>
                  ) : (
                    <ul className="divide-y divide-[#26221d]">
                      {activeRepo.releases.map((rel) => (
                        <li key={rel.tag} className="py-2.5">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-mono font-semibold text-[#f4f1ec]">
                              {rel.tag}
                              {rel.prerelease ? <span className="ml-2 text-[10px] font-normal text-[#d9a043]">prerelease</span> : null}
                            </span>
                            <span className="font-mono text-[11px] text-[#847d73]">{fmtShortIso(rel.published_at)}</span>
                          </div>
                          {rel.notes_excerpt && <p className="mt-1 text-[11px] text-[#a59d91]">{rel.notes_excerpt}</p>}
                          {safeHref(rel.url) && (
                            <a href={safeHref(rel.url)!} target="_blank" rel="noopener noreferrer" className="mt-1 inline-flex items-center gap-1 font-mono text-[11px] text-[#e87a3d] hover:underline">
                              Release notes <ExternalLink className="h-3 w-3" />
                            </a>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}

              {detailTab === 'related' && (
                <div className="space-y-2 text-xs">
                  {!activeRepo.related_resources?.length ? (
                    <div className="py-8 text-center text-[#847d73]">No related external links were discovered.</div>
                  ) : (
                    <ul className="divide-y divide-[#26221d]">
                      {activeRepo.related_resources.map((rr) => (
                        <li key={rr.dedupe_key || rr.url} className="flex flex-col gap-0.5 py-2 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
                          <div className="min-w-0">
                            {safeHref(rr.url) ? (
                              <a
                                href={safeHref(rr.url)!}
                                target="_blank"
                                rel="noopener noreferrer"
                                title={rr.label}
                                className="inline-flex max-w-full min-w-0 items-center gap-1 font-mono text-[11px] text-[#e87a3d] hover:underline"
                              >
                                <span className="truncate">{rr.label}</span>
                                <ExternalLink className="h-3 w-3 shrink-0" />
                              </a>
                            ) : (
                              <span className="text-[11px] text-[#d8d1c7]">{rr.label}</span>
                            )}
                          </div>
                          <span className="shrink-0 font-mono text-[10px] text-[#736c63]">
                            {rr.kind} · {rr.source}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

// ───────────────────── STAGE 3D PANEL ─────────────────────

export function ResearchLab3DPanel({
  items,
  resources,
  verifying,
  verifyResult,
  onVerify,
  onReload,
  showToast,
}: {
  items: ResourceResearchItem[];
  resources: SimpleCanonicalResource[];
  verifying: boolean;
  verifyResult: SubstageVerifyResult | null;
  onVerify: () => void;
  onReload: () => Promise<void>;
  showToast: (kind: 'ok' | 'warn' | 'err', text: string) => void;
}) {
  const [urlInput, setUrlInput] = useState('');
  const [selectedRegistryId, setSelectedRegistryId] = useState('');
  const [force, setForce] = useState(false);
  const [offlineOnly, setOfflineOnly] = useState(false);
  const [busy, setBusy] = useState(false);
  const [deletingId, setDeletingId] = useState<number | null>(null);
  const [selectedId, setSelectedId] = useState<number | null>(items[0]?.id ?? null);

  const activeItem = useMemo(() => {
    if (selectedId && items.some((i) => i.id === selectedId)) {
      return items.find((i) => i.id === selectedId) || null;
    }
    return items[0] ?? null;
  }, [items, selectedId]);

  const runResearch = async (e?: React.FormEvent, override?: { url?: string | null; registry_id?: number | null; force?: boolean; offline_only?: boolean }) => {
    if (e) e.preventDefault();
    const regId = override?.registry_id !== undefined ? override.registry_id : selectedRegistryId ? Number(selectedRegistryId) : null;
    const rawUrl = override?.url !== undefined ? (override.url || '') : urlInput.trim();
    if (!rawUrl && !regId) {
      showToast('warn', 'Enter a public http(s) URL or pick any canonical vault resource (including URL-less items).');
      return;
    }
    setBusy(true);
    try {
      const res = await fetch('/api/research-lab/3d/research', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          url: rawUrl || null,
          registry_id: regId,
          force: override?.force ?? force,
          offline_only: override?.offline_only ?? offlineOnly,
        }),
      });
      const json = (await res.json()) as { ok?: boolean; cached?: boolean; research?: ResourceResearchItem; error?: string };
      if (!res.ok) {
        showToast('err', json.error || `Resource research failed (HTTP ${res.status}).`);
        return;
      }
      await onReload();
      if (json.research?.id) setSelectedId(json.research.id);
      if (json.cached) {
        showToast('ok', `Loaded cached research dossier for ${json.research?.canonical_name}.`);
      } else if (json.research?.status === 'blocked' || json.research?.status === 'failed') {
        showToast('warn', `Research ${json.research.status}: ${json.research.error_message || 'Request failed.'}`);
      } else {
        showToast('ok', `Researched ${json.research?.canonical_name} (${json.research?.resource_kind} · ${json.research?.key_facts?.length ?? 0} facts).`);
      }
    } catch (err) {
      showToast('err', err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const deleteResearch = async (id: number) => {
    setDeletingId(id);
    try {
      const res = await fetch(`/api/research-lab/3d/research/${id}`, { method: 'DELETE' });
      if (!res.ok) {
        showToast('err', `Could not remove dossier (HTTP ${res.status}).`);
        return;
      }
      if (selectedId === id) setSelectedId(null);
      await onReload();
      showToast('ok', 'Removed cached research dossier.');
    } catch (err) {
      showToast('err', err instanceof Error ? err.message : String(err));
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <div className="space-y-5">
      <form onSubmit={(e) => void runResearch(e)} className="space-y-3 rounded-xl border border-[#2d2923] bg-[#1d1b18] p-4">
        <div className="grid grid-cols-1 gap-3 md:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_auto]">
          <div>
            <label htmlFor="res-research-url" className="mb-1 block text-[11px] font-medium text-[#9d9589]">
              Public resource URL (repos, npm, PyPI, DOI, docs, websites)
            </label>
            <input
              id="res-research-url"
              type="text"
              inputMode="url"
              value={urlInput}
              onChange={(e) => {
                setUrlInput(e.target.value);
                if (e.target.value.trim()) setSelectedRegistryId('');
              }}
              placeholder="https://ollama.com or https://www.npmjs.com/package/marked"
              className="w-full rounded-lg border border-[#332f29] bg-[#151412] px-3 py-2 font-mono text-xs text-[#f4f1ec] placeholder-[#6f685f] focus:border-[#e87a3d]/70 focus:outline-none"
            />
          </div>
          <div>
            <label htmlFor="res-research-select" className="mb-1 block text-[11px] font-medium text-[#9d9589]">
              Or pick any vault resource ({resources.length})
            </label>
            <select
              id="res-research-select"
              value={selectedRegistryId}
              onChange={(e) => {
                const v = e.target.value;
                setSelectedRegistryId(v);
                const picked = resources.find((r) => String(r.id) === v);
                setUrlInput(picked?.canonical_url || '');
              }}
              className="w-full rounded-lg border border-[#332f29] bg-[#151412] px-2.5 py-2 text-xs text-[#d8d1c7] focus:border-[#e87a3d]/70 focus:outline-none"
            >
              <option value="">Choose resource...</option>
              {resources.map((r) => (
                <option key={r.id} value={String(r.id)}>
                  {r.canonical_name} ({r.resource_type}{r.canonical_url ? '' : ' · offline'})
                </option>
              ))}
            </select>
          </div>
          <div className="flex items-end">
            <button
              type="submit"
              disabled={busy}
              className="inline-flex h-[34px] w-full items-center justify-center gap-1.5 whitespace-nowrap rounded-lg bg-[#e87a3d] px-4 text-xs font-semibold text-[#151412] transition hover:bg-[#f08b53] disabled:opacity-60 md:w-auto"
            >
              {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <BookOpen className="h-3.5 w-3.5" />}
              Run Research
            </button>
          </div>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3 pt-1 text-xs text-[#9d9589]">
          <div className="flex flex-wrap items-center gap-4">
            <label className="inline-flex cursor-pointer items-center gap-1.5">
              <input type="checkbox" checked={offlineOnly} onChange={(e) => setOfflineOnly(e.target.checked)} className="h-3.5 w-3.5 accent-[#e87a3d]" />
              Offline vault only (no network)
            </label>
            <label className="inline-flex cursor-pointer items-center gap-1.5">
              <input type="checkbox" checked={force} onChange={(e) => setForce(e.target.checked)} className="h-3.5 w-3.5 accent-[#e87a3d]" />
              Force refresh (bypass 24h cache)
            </label>
          </div>
          <button
            type="button"
            disabled={verifying}
            onClick={onVerify}
            className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#332f29] bg-[#151412] px-3 py-1.5 text-xs font-medium text-[#f4f1ec] hover:border-[#e87a3d]/60 disabled:opacity-60"
          >
            {verifying ? <Loader2 className="h-3.5 w-3.5 animate-spin text-[#e87a3d]" /> : <ShieldCheck className="h-3.5 w-3.5 text-[#e87a3d]" />}
            Verify 3D
          </button>
        </div>
      </form>

      {verifyResult && <VerifyOutputPanel label="Stage 3D Verification" result={verifyResult} />}

      {/* Split List + Research Dossier */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,0.9fr)_minmax(0,1.4fr)]">
        <div className="min-w-0 overflow-hidden rounded-xl border border-[#2d2923] bg-[#1d1b18]">
          <div className="border-b border-[#2b2722] px-4 py-2.5 text-xs font-medium text-[#9d9589]">
            Researched dossiers ({items.length})
          </div>
          {items.length === 0 ? (
            <div className="px-4 py-10 text-center text-xs text-[#847d73]">
              No resources researched yet. Test a non-repository website, npm/PyPI package, DOI paper, repository, or URL-less vault item above.
            </div>
          ) : (
            <ul className="max-h-[540px] divide-y divide-[#26221d] overflow-y-auto">
              {items.map((it) => {
                const isSel = activeItem?.id === it.id;
                return (
                  <li key={it.id}>
                    <button
                      type="button"
                      onClick={() => setSelectedId(it.id)}
                      className={`w-full px-4 py-3 text-left transition ${isSel ? 'bg-[#e87a3d]/10' : 'hover:bg-[#23201c]'}`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="truncate text-xs font-semibold text-[#f4f1ec]">{it.canonical_name}</div>
                          <div className="mt-0.5 text-[11px] text-[#847d73]">
                            {it.resource_kind}
                            {it.domain ? ` · ${it.domain}` : ' · offline'}
                          </div>
                        </div>
                        <span className={`shrink-0 text-[11px] font-medium capitalize ${statusColor(it.status)}`}>{it.status}</span>
                      </div>
                      <div className="mt-1 font-mono text-[10px] text-[#6f685f]">
                        {it.sources?.length ?? 0} adapter(s) · {it.key_facts?.length ?? 0} fact(s) · {fmtDate(it.last_checked_at)}
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <div className="min-w-0 rounded-xl border border-[#2d2923] bg-[#1d1b18] p-4 sm:p-5">
          {!activeItem ? (
            <div className="py-12 text-center text-xs text-[#847d73]">Select a researched dossier to inspect structured findings and provenance.</div>
          ) : (
            <div className="space-y-4 text-xs">
              <div className="space-y-2 border-b border-[#2b2722] pb-3.5">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-[#9d9589]">
                  <span className={`font-semibold capitalize ${statusColor(activeItem.status)}`}>{activeItem.status}</span>
                  <span aria-hidden="true">·</span>
                  <span className="capitalize">{activeItem.resource_kind}</span>
                  {activeItem.summary?.version && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono">v{activeItem.summary.version}</span>
                    </>
                  )}
                  {activeItem.summary?.license && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono">{activeItem.summary.license}</span>
                    </>
                  )}
                </div>
                <h2 className="break-words text-sm font-semibold text-[#f4f1ec]">{activeItem.summary?.title || activeItem.canonical_name}</h2>
                {activeItem.summary?.description && <p className="leading-relaxed text-[#b9b2a7]">{activeItem.summary.description}</p>}
                {safeHref(activeItem.final_url || activeItem.target_url) && (
                  <a
                    href={safeHref(activeItem.final_url || activeItem.target_url)!}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex max-w-full items-center gap-1 break-all font-mono text-[11px] text-[#e87a3d] hover:underline"
                  >
                    {activeItem.final_url || activeItem.target_url}
                    <ExternalLink className="h-3 w-3 shrink-0" />
                  </a>
                )}
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void runResearch(undefined, { url: activeItem.target_url, registry_id: activeItem.registry_id, force: true, offline_only: false })}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[#332f29] bg-[#151412] px-2.5 py-1.5 text-xs font-medium text-[#d8d1c7] hover:border-[#e87a3d]/60 disabled:opacity-60"
                  >
                    <RefreshCw className="h-3 w-3" />
                    Refresh Research
                  </button>
                  <button
                    type="button"
                    disabled={deletingId === activeItem.id}
                    onClick={() => void deleteResearch(activeItem.id)}
                    aria-label="Delete cached research dossier"
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[#332f29] bg-[#151412] px-2.5 py-1.5 text-xs font-medium text-[#d45a4f] hover:border-[#d45a4f]/60 disabled:opacity-60"
                  >
                    <Trash2 className="h-3 w-3" />
                    Remove
                  </button>
                </div>
              </div>

              {activeItem.error_message && (
                <div className="flex items-start gap-2 rounded-lg border border-[#d9a043]/40 bg-[#d9a043]/10 p-3 text-xs text-[#f3d49b]">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#d9a043]" />
                  <div className="min-w-0">
                    <div className="font-medium">
                      {activeItem.error_kind || 'partial_data'}
                      {activeItem.preserved_previous && ' · Previous valid research preserved'}
                    </div>
                    <p className="mt-0.5 break-words text-[11px] text-[#e6c98e]">{activeItem.error_message}</p>
                  </div>
                </div>
              )}

              {/* Key Facts with Provenance */}
              {activeItem.key_facts?.length > 0 && (
                <div>
                  <h3 className="mb-1.5 text-[11px] font-semibold text-[#9d9589]">Verified facts &amp; provenance</h3>
                  <dl className="divide-y divide-[#26221d] border-y border-[#26221d]">
                    {activeItem.key_facts.map((f, i) => (
                      <div key={`${f.label}-${i}`} className="grid grid-cols-1 gap-1 py-2 sm:grid-cols-[140px_minmax(0,1fr)]">
                        <dt className="text-[11px] text-[#847d73]">{f.label}</dt>
                        <dd className="min-w-0 break-words">
                          <div className="text-[#f4f1ec]">{f.value}</div>
                          <div className="mt-0.5 font-mono text-[10px] text-[#6f685f]">Source: {f.source}</div>
                        </dd>
                      </div>
                    ))}
                  </dl>
                </div>
              )}

              {/* Modular Adapters Consulted */}
              <div>
                <h3 className="mb-1.5 text-[11px] font-semibold text-[#9d9589]">Adapters consulted ({activeItem.sources?.length ?? 0})</h3>
                <ul className="divide-y divide-[#26221d] border-y border-[#26221d]">
                  {(activeItem.sources || []).map((s, idx) => (
                    <li key={`${s.adapter}-${idx}`} className="flex flex-col gap-0.5 py-2 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
                      <div className="flex min-w-0 items-center gap-2">
                        {s.adapter.includes('npm') || s.adapter.includes('pypi') ? (
                          <Package className="h-3.5 w-3.5 shrink-0 text-[#736c63]" />
                        ) : (
                          <Globe className="h-3.5 w-3.5 shrink-0 text-[#736c63]" />
                        )}
                        <span className="font-mono text-[11px] text-[#f4f1ec]">{s.adapter}</span>
                        <span className={`text-[10px] font-medium uppercase ${statusColor(s.status)}`}>{s.status}</span>
                      </div>
                      <span className="break-words text-[11px] text-[#9d9589] sm:text-right">{s.detail}</span>
                    </li>
                  ))}
                </ul>
              </div>

              {/* Feeds / Sitemaps / Docs */}
              {((activeItem.documentation?.feeds?.length ?? 0) > 0 ||
                (activeItem.documentation?.sitemaps?.length ?? 0) > 0 ||
                (activeItem.documentation?.docs_urls?.length ?? 0) > 0) && (
                <div>
                  <h3 className="mb-1.5 text-[11px] font-semibold text-[#9d9589]">Discovered documentation, feeds &amp; sitemaps</h3>
                  <ul className="space-y-1 text-[11px] text-[#b9b2a7]">
                    {(activeItem.documentation.feeds || []).map((f) => (
                      <li key={f.url} className="truncate font-mono">
                        Feed: {f.title || f.url}
                        {typeof f.item_count === 'number' ? ` (${f.item_count} items)` : ''}
                      </li>
                    ))}
                    {(activeItem.documentation.sitemaps || []).map((sm) => (
                      <li key={sm.url} className="truncate font-mono">
                        Sitemap: {sm.url}
                      </li>
                    ))}
                    {(activeItem.documentation.docs_urls || []).slice(0, 5).map((du) => (
                      <li key={du} className="truncate font-mono">
                        Docs: {du}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {/* Honest Gaps */}
              {activeItem.gaps?.length > 0 && (
                <div className="text-[11px] text-[#a6834e]">
                  Missing / unavailable signals: <span className="font-mono">{activeItem.gaps.join(' · ')}</span>
                </div>
              )}

              {/* Related Resources */}
              {activeItem.related_resources?.length > 0 && (
                <div>
                  <h3 className="mb-1.5 text-[11px] font-semibold text-[#9d9589]">
                    Related resources ({activeItem.related_resources.length})
                  </h3>
                  <ul className="divide-y divide-[#26221d]">
                    {activeItem.related_resources.slice(0, 12).map((rr) => (
                      <li key={rr.dedupe_key || rr.url} className="flex flex-col gap-0.5 py-1.5 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
                        <div className="min-w-0">
                          {safeHref(rr.url) ? (
                            <a
                              href={safeHref(rr.url)!}
                              target="_blank"
                              rel="noopener noreferrer"
                              title={rr.label}
                              className="inline-flex max-w-full min-w-0 items-center gap-1 font-mono text-[11px] text-[#e87a3d] hover:underline"
                            >
                              <span className="truncate">{rr.label}</span>
                              <ExternalLink className="h-3 w-3 shrink-0" />
                            </a>
                          ) : (
                            <span className="text-[11px] text-[#d8d1c7]">{rr.label}</span>
                          )}
                        </div>
                        <span className="shrink-0 font-mono text-[10px] text-[#736c63]">
                          {rr.kind} · {rr.source}
                        </span>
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
}
