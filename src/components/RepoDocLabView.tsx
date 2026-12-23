import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  BookOpen,
  CheckCircle2,
  Clock,
  ExternalLink,
  FileCode2,
  FileText,
  Folder,
  FolderGit2,
  GitFork,
  Hash,
  Layers,
  Link2,
  Loader2,
  Package,
  Play,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldAlert,
  Star,
  Table2,
  X,
} from 'lucide-react';
import type {
  RepoDocExtractionRecord,
  RepoDocLabEligibleItem,
  RepoDocLabListResponse,
  RepoDocLabSummary,
  RepoDocStatus,
} from '../types';

interface Props {
  onOpenReel: (shortcode: string) => void;
  onOpenCapture: () => void;
}

type InspectorTab = 'content' | 'tree' | 'structure' | 'meta' | 'links' | 'provenance';

const STATUS_BADGE: Record<RepoDocStatus | 'pending', string> = {
  extracted: 'border-[#4ea876]/40 bg-[#4ea876]/10 text-[#4ea876]',
  partial: 'border-[#d9a043]/40 bg-[#d9a043]/10 text-[#d9a043]',
  unavailable: 'border-[#847d73]/40 bg-[#847d73]/10 text-[#b9b2a7]',
  failed: 'border-[#d45a4f]/40 bg-[#d45a4f]/10 text-[#d45a4f]',
  pending: 'border-[#5a534a] bg-[#24211d] text-[#b9b2a7]',
};

const LINK_KIND_STYLE: Record<string, string> = {
  repo: 'border-[#e87a3d]/40 bg-[#e87a3d]/10 text-[#e87a3d]',
  social: 'border-[#d9a043]/40 bg-[#d9a043]/10 text-[#d9a043]',
  external: 'border-[#4ea876]/40 bg-[#4ea876]/10 text-[#4ea876]',
  internal: 'border-[#332f29] bg-[#24211d] text-[#b9b2a7]',
};

const PROVIDER_OPTIONS = [
  { value: 'github_api', label: 'GitHub REST API' },
  { value: 'pdf_unpdf', label: 'PDF (unpdf / PDF.js)' },
  { value: 'markdown_parser', label: 'Markdown parser' },
  { value: 'office_xml', label: 'Office / EPUB XML' },
  { value: 'csv_parser', label: 'CSV / TSV parser' },
  { value: 'json_parser', label: 'JSON parser' },
  { value: 'html_doc_parser', label: 'HTML doc parser' },
  { value: 'text_parser', label: 'Plain text / code' },
];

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

function formatBytes(bytes: number | null | undefined): string {
  if (bytes == null || !Number.isFinite(bytes)) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function safeHttpUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const u = new URL(raw);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.toString() : null;
  } catch {
    return null;
  }
}

function formatTitle(rec: {
  title?: string | null;
  capture_title?: string | null;
  capture_original_filename?: string | null;
  original_input?: string | null;
  source_id?: number;
}): string {
  if (rec.title?.trim()) return rec.title.trim();
  if (rec.capture_title?.trim()) return rec.capture_title.trim();
  if (rec.capture_original_filename?.trim()) return rec.capture_original_filename.trim();
  if (rec.original_input?.trim()) return rec.original_input.trim();
  return `Source #${rec.source_id || ''}`;
}

export const RepoDocLabView: React.FC<Props> = ({ onOpenReel, onOpenCapture }) => {
  const [items, setItems] = useState<RepoDocExtractionRecord[]>([]);
  const [eligible, setEligible] = useState<RepoDocLabEligibleItem[]>([]);
  const [summary, setSummary] = useState<RepoDocLabSummary>({
    total_rows: 0,
    eligible_total: 0,
    pending_eligible: 0,
    repo_count: 0,
    doc_count: 0,
    extracted_count: 0,
    partial_count: 0,
    unavailable_count: 0,
    failed_count: 0,
    total_words: 0,
    total_files: 0,
    preserved_count: 0,
  });
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [runningBatch, setRunningBatch] = useState(false);
  const [runningSourceId, setRunningSourceId] = useState<number | null>(null);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'warn' | 'error'; text: string } | null>(null);

  // Filters
  const [q, setQ] = useState('');
  const [kindFilter, setKindFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [providerFilter, setProviderFilter] = useState('');

  // Inspector
  const [selected, setSelected] = useState<RepoDocExtractionRecord | null>(null);
  const [activeTab, setActiveTab] = useState<InspectorTab>('content');
  const [treeFilter, setTreeFilter] = useState('');

  const loadAll = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    setLoadError('');
    try {
      const params = new URLSearchParams();
      if (q.trim()) params.set('q', q.trim());
      if (kindFilter) params.set('kind', kindFilter);
      if (statusFilter) params.set('status', statusFilter);
      if (providerFilter) params.set('provider', providerFilter);

      const [listRes, eligRes] = await Promise.all([
        fetch(`/api/repo-doc-lab?${params.toString()}`),
        fetch('/api/repo-doc-lab/eligible'),
      ]);

      if (!listRes.ok) {
        const errData = await listRes.json().catch(() => ({}));
        setLoadError(errData.error || `Failed to load Repository & Document Lab (HTTP ${listRes.status}).`);
        return;
      }

      const data = (await listRes.json()) as RepoDocLabListResponse;
      setItems(data.items || []);
      setSummary(data.summary);
      setSelected((prev) => {
        if (!prev) return null;
        return (data.items || []).find((row) => row.source_id === prev.source_id) || prev;
      });

      if (eligRes.ok) {
        const eligData = await eligRes.json();
        setEligible(eligData.items || []);
      }
    } catch (err) {
      setLoadError(`Could not reach Repo & Doc Lab API: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      if (!silent) setLoading(false);
    }
  }, [q, kindFilter, statusFilter, providerFilter]);

  useEffect(() => {
    void loadAll(false);
  }, [loadAll]);

  const selectRecord = useCallback((rec: RepoDocExtractionRecord) => {
    setSelected(rec);
    setActiveTab('content');
    setTreeFilter('');
  }, []);

  const handleExtractPending = useCallback(async () => {
    if (runningBatch) return;
    setRunningBatch(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/repo-doc-lab/extract-pending', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'pending' }),
      });
      const data = await res.json();
      if (!res.ok) {
        setFeedback({ kind: 'error', text: data.error || `Batch extraction failed (HTTP ${res.status}).` });
        return;
      }
      const scanned = Number(data.scanned || 0);
      const extracted = Number(data.extracted || 0);
      const partial = Number(data.partial || 0);
      const cached = Number(data.cached || 0);
      const unavailable = Number(data.unavailable || 0);
      const failed = Number(data.failed || 0);
      setFeedback({
        kind: failed > 0 || unavailable > 0 ? 'warn' : 'ok',
        text: `Processed ${scanned} pending source(s): ${extracted} extracted, ${partial} partial, ${cached} cached, ${unavailable} unavailable, ${failed} failed.`,
      });
      await loadAll(true);
    } catch (err) {
      setFeedback({ kind: 'error', text: `Batch request failed: ${err instanceof Error ? err.message : String(err)}` });
    } finally {
      setRunningBatch(false);
    }
  }, [runningBatch, loadAll]);

  const handleExtractOne = useCallback(async (sourceId: number, force = false) => {
    if (runningSourceId !== null || runningBatch) return;
    setRunningSourceId(sourceId);
    setFeedback(null);
    try {
      const res = await fetch(`/api/repo-doc-lab/${sourceId}/extract`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ force }),
      });
      const data = await res.json();
      if (!res.ok) {
        setFeedback({ kind: 'error', text: data.error || `Extraction failed (HTTP ${res.status}).` });
        return;
      }
      const rec = data.item as RepoDocExtractionRecord | undefined;
      if (rec) {
        setSelected(rec);
        setActiveTab('content');
        setTreeFilter('');
        const cacheNote = data.cached ? ' · served from 24h cache' : '';
        const note = rec.preserved_previous
          ? ` (refresh failed, preserved previous extraction: ${rec.last_error || 'error'})`
          : rec.last_error
            ? ` — ${rec.last_error}`
            : '';
        setFeedback({
          kind: rec.status === 'extracted' ? 'ok' : rec.status === 'partial' || rec.status === 'unavailable' ? 'warn' : 'error',
          text: `Source #${sourceId}: ${rec.status} (${rec.word_count} words, ${rec.file_count} files/pages${cacheNote})${note}`,
        });
      }
      await loadAll(true);
    } catch (err) {
      setFeedback({ kind: 'error', text: `Request failed: ${err instanceof Error ? err.message : String(err)}` });
    } finally {
      setRunningSourceId(null);
    }
  }, [runningSourceId, runningBatch, loadAll]);

  const hasFilters = Boolean(q.trim() || kindFilter || statusFilter || providerFilter);
  const selectedUrl = selected ? safeHttpUrl(selected.canonical_url || selected.normalized_url || selected.original_input) : null;
  const provenanceEntries = selected ? Object.entries(selected.provenance || {}) : [];
  const filteredTree = selected
    ? (selected.file_tree || []).filter((e) => !treeFilter.trim() || e.path.toLowerCase().includes(treeFilter.trim().toLowerCase()))
    : [];

  const totalLangBytes = selected?.repo_meta?.languages
    ? Object.values(selected.repo_meta.languages).reduce((a, b) => a + b, 0)
    : 0;

  return (
    <div className="mx-auto max-w-6xl space-y-5 px-3 py-5 sm:px-4 sm:py-6">
      {/* Header & Scope Banner */}
      <section className="rounded-2xl border border-[#332f29] bg-[#1d1b18] p-4 sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <FolderGit2 className="h-4 w-4 shrink-0 text-[#e87a3d]" />
              <h1 className="text-base font-semibold text-[#f4f1ec]">Repository &amp; Document Lab</h1>
              <span className="rounded border border-[#e87a3d]/40 bg-[#e87a3d]/10 px-1.5 py-0.5 font-mono text-[10px] font-medium text-[#e87a3d]">
                Stage 1G
              </span>
            </div>
            <p className="mt-1 max-w-3xl text-xs leading-relaxed text-[#b9b2a7]">
              Extracts GitHub repository metadata, README, languages, file tree, and dependency manifests via the public REST API, plus local/remote documents (PDF via PDF.js, Markdown, TXT, CSV/TSV, JSON, HTML, DOCX, XLSX, PPTX, EPUB) using free zero-key tools with provenance and 24-hour caching. Stops before Stage 1H.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={runningBatch || summary.pending_eligible === 0}
              onClick={() => void handleExtractPending()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#e87a3d] px-3.5 py-2 text-xs font-semibold text-[#151412] transition hover:bg-[#f08b53] disabled:cursor-not-allowed disabled:opacity-50"
            >
              {runningBatch ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
              Extract pending ({summary.pending_eligible})
            </button>
            <button
              type="button"
              disabled={loading || runningBatch}
              onClick={() => void loadAll(false)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[#332f29] bg-[#151412] px-3 py-2 text-xs font-medium text-[#b9b2a7] hover:border-[#e87a3d]/60 hover:text-[#f4f1ec] disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              Reload
            </button>
          </div>
        </div>

        {/* Summary Counters */}
        <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
          {[
            { label: 'Repositories', value: summary.repo_count, accent: 'text-[#e87a3d]' },
            { label: 'Documents', value: summary.doc_count, accent: 'text-[#4ea876]' },
            { label: 'Pending eligible', value: summary.pending_eligible, accent: 'text-[#f4f1ec]' },
            { label: 'Partial / Fail', value: summary.partial_count + summary.unavailable_count + summary.failed_count, accent: 'text-[#d9a043]' },
            { label: 'Files / Pages', value: summary.total_files.toLocaleString(), accent: 'text-[#b9b2a7]' },
            { label: 'Total words', value: summary.total_words.toLocaleString(), accent: 'text-[#4ea876]' },
          ].map((stat) => (
            <div key={stat.label} className="rounded-xl border border-[#332f29] bg-[#151412] px-3 py-2">
              <div className="text-[10px] uppercase tracking-wider text-[#847d73]">{stat.label}</div>
              <div className={`mt-0.5 font-mono text-base font-semibold ${stat.accent}`}>{stat.value}</div>
            </div>
          ))}
        </div>

        {feedback && (
          <div
            role="status"
            className={`mt-3 flex items-start gap-2 rounded-lg border px-3 py-2 text-xs ${
              feedback.kind === 'ok'
                ? 'border-[#4ea876]/40 bg-[#4ea876]/10 text-[#4ea876]'
                : feedback.kind === 'warn'
                  ? 'border-[#d9a043]/40 bg-[#d9a043]/10 text-[#d9a043]'
                  : 'border-[#d45a4f]/40 bg-[#d45a4f]/10 text-[#d45a4f]'
            }`}
          >
            {feedback.kind === 'ok' ? (
              <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            ) : feedback.kind === 'warn' ? (
              <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            ) : (
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            )}
            <span className="min-w-0 break-words">{feedback.text}</span>
          </div>
        )}
      </section>

      {/* Eligible Queue */}
      <section className="rounded-2xl border border-[#332f29] bg-[#1d1b18] p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-xs font-semibold uppercase tracking-wider text-[#f4f1ec]">
              Eligible Queue ({eligible.length})
            </h2>
            <p className="text-[11px] text-[#847d73]">
              Sources classified as repository or document (local uploads &amp; remote URLs).
            </p>
          </div>
          <button
            type="button"
            onClick={onOpenCapture}
            className="rounded-lg border border-[#332f29] bg-[#151412] px-2.5 py-1 text-[11px] text-[#b9b2a7] hover:border-[#e87a3d]/60 hover:text-[#f4f1ec]"
          >
            Capture repo or file
          </button>
        </div>

        {eligible.length === 0 ? (
          <div className="rounded-xl border border-dashed border-[#332f29] bg-[#151412]/60 px-4 py-6 text-center text-xs text-[#847d73]">
            No repository or document sources are classified yet. Add a GitHub URL or upload a document in Capture and classify it in Sources.
          </div>
        ) : (
          <div className="divide-y divide-[#332f29]/70 overflow-hidden rounded-xl border border-[#332f29] bg-[#151412]">
            {eligible.map((entry) => {
              const busy = runningSourceId === entry.source.id;
              const isDone = entry.status !== 'pending';
              return (
                <div
                  key={entry.source.id}
                  className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 text-xs"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-mono text-[10px] text-[#847d73]">#{entry.source.id}</span>
                      <span className="rounded border border-[#332f29] bg-[#1d1b18] px-1.5 py-0.5 font-mono text-[10px] text-[#b9b2a7]">
                        {entry.kind}
                      </span>
                      <span
                        className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${
                          STATUS_BADGE[entry.status] || STATUS_BADGE.pending
                        }`}
                      >
                        {entry.status}
                      </span>
                      {entry.format_label && (
                        <span className="font-mono text-[10px] text-[#847d73]">{entry.format_label}</span>
                      )}
                      {entry.provider && (
                        <span className="font-mono text-[10px] text-[#847d73]">{entry.provider}</span>
                      )}
                      {entry.word_count > 0 && (
                        <span className="font-mono text-[10px] text-[#4ea876]">{entry.word_count}w</span>
                      )}
                    </div>
                    <div className="mt-1 truncate text-[11px] text-[#f4f1ec]">
                      {entry.source.capture_title || entry.source.capture_original_filename || entry.source.normalized_url || entry.source.original_input}
                    </div>
                    {entry.last_error && (
                      <div className="mt-0.5 truncate text-[10px] text-[#d9a043]">{entry.last_error}</div>
                    )}
                  </div>
                  <button
                    type="button"
                    disabled={busy || runningBatch}
                    onClick={() => void handleExtractOne(entry.source.id, isDone)}
                    className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-[#332f29] bg-[#1d1b18] px-2.5 py-1.5 text-[11px] font-medium text-[#f4f1ec] hover:border-[#e87a3d] disabled:opacity-50"
                  >
                    {busy ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : isDone ? (
                      <RotateCcw className="h-3 w-3" />
                    ) : (
                      <Play className="h-3 w-3" />
                    )}
                    {isDone ? 'Re-run' : 'Extract'}
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-[200px] flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#847d73]" />
          <input
            type="text"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search repo, filename, README, or document text..."
            className="w-full rounded-xl border border-[#332f29] bg-[#1d1b18] py-2 pl-9 pr-3 text-xs text-[#f4f1ec] placeholder:text-[#847d73] outline-none focus:border-[#e87a3d]"
          />
        </div>
        <select
          value={kindFilter}
          onChange={(e) => setKindFilter(e.target.value)}
          className="rounded-xl border border-[#332f29] bg-[#1d1b18] px-3 py-2 text-xs text-[#f4f1ec] outline-none focus:border-[#e87a3d]"
        >
          <option value="">All kinds</option>
          <option value="repository">Repositories</option>
          <option value="document">Documents</option>
        </select>
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="rounded-xl border border-[#332f29] bg-[#1d1b18] px-3 py-2 text-xs text-[#f4f1ec] outline-none focus:border-[#e87a3d]"
        >
          <option value="">All statuses</option>
          <option value="extracted">Extracted</option>
          <option value="partial">Partial</option>
          <option value="unavailable">Unavailable</option>
          <option value="failed">Failed</option>
        </select>
        <select
          value={providerFilter}
          onChange={(e) => setProviderFilter(e.target.value)}
          className="rounded-xl border border-[#332f29] bg-[#1d1b18] px-3 py-2 text-xs text-[#f4f1ec] outline-none focus:border-[#e87a3d]"
        >
          <option value="">All providers</option>
          {PROVIDER_OPTIONS.map((p) => (
            <option key={p.value} value={p.value}>
              {p.label}
            </option>
          ))}
        </select>
        {hasFilters && (
          <button
            type="button"
            onClick={() => {
              setQ('');
              setKindFilter('');
              setStatusFilter('');
              setProviderFilter('');
            }}
            className="inline-flex items-center gap-1 rounded-xl border border-[#332f29] bg-[#1d1b18] px-3 py-2 text-xs text-[#b9b2a7] hover:text-[#f4f1ec]"
          >
            <X className="h-3.5 w-3.5" />
            Clear
          </button>
        )}
      </div>

      {/* Results & Sticky Inspector */}
      {loadError ? (
        <div className="rounded-xl border border-[#d45a4f]/40 bg-[#d45a4f]/10 p-4 text-xs text-[#f4f1ec]">
          {loadError}
        </div>
      ) : loading ? (
        <div className="flex items-center justify-center py-14 text-xs text-[#847d73]">
          <Loader2 className="mr-2 h-4 w-4 animate-spin text-[#e87a3d]" />
          Loading repository &amp; document extractions...
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-5">
          {/* Record Cards */}
          <div className={`min-w-0 space-y-3 ${selected ? 'lg:col-span-3' : 'lg:col-span-5'}`}>
            {items.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-[#332f29] bg-[#1d1b18]/60 px-6 py-12 text-center">
                <p className="text-sm font-medium text-[#f4f1ec]">
                  {hasFilters ? 'No records match your filters.' : 'No repository or document extractions yet.'}
                </p>
                <p className="mt-1 text-xs text-[#847d73]">
                  Use &ldquo;Extract pending&rdquo; or run an individual eligible item above.
                </p>
              </div>
            ) : (
              items.map((rec) => {
                const isSelected = selected?.source_id === rec.source_id;
                return (
                  <article
                    key={rec.source_id}
                    onClick={() => selectRecord(rec)}
                    className={`cursor-pointer rounded-2xl border p-4 transition ${
                      isSelected
                        ? 'border-[#e87a3d] bg-[#1d1b18]'
                        : 'border-[#332f29] bg-[#1d1b18] hover:border-[#e87a3d]/60'
                    }`}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-mono text-[10px] text-[#847d73]">#{rec.source_id}</span>
                          <span className="inline-flex items-center gap-1 rounded border border-[#332f29] bg-[#151412] px-1.5 py-0.5 font-mono text-[10px] text-[#b9b2a7]">
                            {rec.kind === 'repository' ? <FolderGit2 className="h-2.5 w-2.5 text-[#e87a3d]" /> : <FileText className="h-2.5 w-2.5 text-[#4ea876]" />}
                            {rec.format_label || rec.kind}
                          </span>
                          <span
                            className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${
                              STATUS_BADGE[rec.status] || STATUS_BADGE.unavailable
                            }`}
                          >
                            {rec.status}
                          </span>
                          {rec.provider && (
                            <span className="font-mono text-[10px] text-[#847d73]">{rec.provider}</span>
                          )}
                          {rec.language && (
                            <span className="rounded border border-[#332f29] bg-[#151412] px-1.5 py-0.5 font-mono text-[10px] text-[#e87a3d]">
                              {rec.language}
                            </span>
                          )}
                          {rec.preserved_previous && (
                            <span className="rounded border border-[#d9a043]/40 bg-[#d9a043]/10 px-1.5 py-0.5 text-[10px] text-[#d9a043]">
                              Preserved previous
                            </span>
                          )}
                        </div>
                        <h3 className="mt-1.5 truncate text-sm font-semibold text-[#f4f1ec]">
                          {formatTitle(rec)}
                        </h3>
                        {rec.description && (
                          <p className="mt-0.5 line-clamp-2 text-xs text-[#b9b2a7]">{rec.description}</p>
                        )}
                      </div>
                      <span className="shrink-0 font-mono text-[10px] text-[#847d73]">
                        {formatTs(rec.last_checked_at)}
                      </span>
                    </div>

                    {rec.excerpt && rec.excerpt !== rec.description && (
                      <p className="mt-2 line-clamp-2 text-xs leading-relaxed text-[#847d73]">
                        {rec.excerpt}
                      </p>
                    )}

                    {rec.last_error && (
                      <p className="mt-2 rounded-lg border border-[#d9a043]/30 bg-[#d9a043]/5 px-2.5 py-1.5 text-[11px] text-[#d9a043]">
                        {rec.last_error}
                      </p>
                    )}

                    <div className="mt-3 flex flex-wrap items-center gap-3 text-[11px] text-[#847d73]">
                      {rec.kind === 'repository' && rec.repo_meta ? (
                        <>
                          <span className="inline-flex items-center gap-1">
                            <Star className="h-3 w-3 text-[#d9a043]" />
                            {rec.repo_meta.stars ?? 0}
                          </span>
                          <span className="inline-flex items-center gap-1">
                            <GitFork className="h-3 w-3" />
                            {rec.repo_meta.forks ?? 0}
                          </span>
                          <span>{rec.file_count} entries</span>
                          {rec.repo_meta.dependencies?.length > 0 && (
                            <span className="inline-flex items-center gap-1">
                              <Package className="h-3 w-3" />
                              {rec.repo_meta.dependencies.length} deps
                            </span>
                          )}
                          {rec.license && <span>{rec.license}</span>}
                        </>
                      ) : (
                        <>
                          {rec.page_count != null && <span>{rec.page_count} page(s)/slide(s)</span>}
                          <span className="inline-flex items-center gap-1">
                            <BookOpen className="h-3 w-3" />
                            {rec.word_count} words
                          </span>
                          <span>{formatBytes(rec.file_size_bytes)}</span>
                        </>
                      )}
                      {rec.links?.length > 0 && (
                        <span className="inline-flex items-center gap-1">
                          <Link2 className="h-3 w-3" />
                          {rec.links.length} links
                        </span>
                      )}
                    </div>
                  </article>
                );
              })
            )}
          </div>

          {/* Sticky Inspector */}
          {selected && (
            <aside className="min-w-0 lg:col-span-2">
              <div className="sticky top-20 space-y-3 rounded-2xl border border-[#332f29] bg-[#1d1b18] p-4">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-mono text-[10px] text-[#847d73]">Source #{selected.source_id}</span>
                      <span className="rounded border border-[#332f29] bg-[#151412] px-1.5 py-0.5 font-mono text-[10px] text-[#b9b2a7]">
                        {selected.format_label || selected.kind}
                      </span>
                      <span
                        className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${
                          STATUS_BADGE[selected.status] || STATUS_BADGE.unavailable
                        }`}
                      >
                        {selected.status}
                      </span>
                    </div>
                    <h2 className="mt-1 break-words text-sm font-semibold text-[#f4f1ec]">
                      {formatTitle(selected)}
                    </h2>
                    <p className="mt-0.5 text-[11px] text-[#847d73]">
                      {selected.provider || 'local'}
                      {selected.http_status != null ? ` · HTTP ${selected.http_status}` : ''}
                      {` · ${selected.attempt_count} attempt(s)`}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setSelected(null)}
                    className="shrink-0 rounded p-1 text-[#847d73] hover:text-[#f4f1ec]"
                    title="Close inspector"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>

                {/* Action buttons */}
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={runningSourceId === selected.source_id || runningBatch}
                    onClick={() => void handleExtractOne(selected.source_id, true)}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[#e87a3d] px-3 py-1.5 text-[11px] font-semibold text-[#151412] hover:bg-[#f08b53] disabled:opacity-50"
                  >
                    {runningSourceId === selected.source_id ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : (
                      <RotateCcw className="h-3 w-3" />
                    )}
                    Re-run (force)
                  </button>
                  {selectedUrl && (
                    <a
                      href={selectedUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 rounded-lg border border-[#332f29] bg-[#151412] px-2.5 py-1.5 text-[11px] text-[#b9b2a7] hover:border-[#e87a3d]/60 hover:text-[#f4f1ec]"
                    >
                      <ExternalLink className="h-3 w-3" />
                      Open Source
                    </a>
                  )}
                  {selected.linked_shortcode && (
                    <button
                      type="button"
                      onClick={() => onOpenReel(selected.linked_shortcode!)}
                      className="inline-flex items-center gap-1 rounded-lg border border-[#332f29] bg-[#151412] px-2.5 py-1.5 text-[11px] text-[#b9b2a7] hover:border-[#e87a3d]/60 hover:text-[#f4f1ec]"
                    >
                      <Layers className="h-3 w-3" />
                      Reel {selected.linked_shortcode}
                    </button>
                  )}
                </div>

                {selected.last_error && (
                  <div className="rounded-lg border border-[#d9a043]/30 bg-[#d9a043]/10 px-2.5 py-2 text-[11px] text-[#d9a043]">
                    {selected.last_error}
                  </div>
                )}

                {/* Inspector Tabs */}
                <div className="flex flex-wrap gap-1 border-b border-[#332f29] pb-2">
                  {(
                    [
                      { id: 'content', label: selected.kind === 'repository' ? 'README' : 'Content', count: selected.word_count },
                      { id: 'tree', label: selected.kind === 'repository' ? 'File Tree' : 'Entries', count: selected.file_tree?.length || 0 },
                      { id: 'structure', label: 'Structure', count: selected.structure?.headings?.length || 0 },
                      { id: 'meta', label: selected.kind === 'repository' ? 'Repo Meta' : 'Doc Meta', count: selected.kind === 'repository' ? selected.repo_meta?.dependencies?.length || 0 : selected.doc_meta?.sheets?.length || Object.keys(selected.doc_meta?.frontmatter || {}).length },
                      { id: 'links', label: 'Links', count: selected.links?.length || 0 },
                      { id: 'provenance', label: 'Provenance', count: provenanceEntries.length },
                    ] as { id: InspectorTab; label: string; count: number }[]
                  ).map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setActiveTab(tab.id)}
                      className={`rounded-lg border px-2 py-1 text-[10px] font-medium transition ${
                        activeTab === tab.id
                          ? 'border-[#e87a3d] bg-[#e87a3d]/15 text-[#e87a3d]'
                          : 'border-[#332f29] bg-[#151412] text-[#b9b2a7] hover:text-[#f4f1ec]'
                      }`}
                    >
                      {tab.label} ({tab.count})
                    </button>
                  ))}
                </div>

                {/* Tab Body */}
                <div className="max-h-[460px] space-y-2.5 overflow-y-auto pr-1 text-xs">
                  {activeTab === 'content' && (
                    <>
                      <div className="grid grid-cols-3 gap-2">
                        <div className="rounded-lg border border-[#332f29] bg-[#151412] p-2">
                          <div className="text-[10px] text-[#847d73]">Words</div>
                          <div className="font-mono text-xs font-semibold text-[#f4f1ec]">{selected.word_count}</div>
                        </div>
                        <div className="rounded-lg border border-[#332f29] bg-[#151412] p-2">
                          <div className="text-[10px] text-[#847d73]">Lines</div>
                          <div className="font-mono text-xs font-semibold text-[#f4f1ec]">{selected.line_count}</div>
                        </div>
                        <div className="rounded-lg border border-[#332f29] bg-[#151412] p-2">
                          <div className="text-[10px] text-[#847d73]">Size</div>
                          <div className="font-mono text-xs font-semibold text-[#f4f1ec]">
                            {formatBytes(selected.file_size_bytes)}
                          </div>
                        </div>
                      </div>
                      {selected.clean_text ? (
                        <div className="rounded-lg border border-[#332f29] bg-[#151412] p-3">
                          <div className="mb-1.5 text-[10px] uppercase tracking-wider text-[#847d73]">
                            {selected.repo_meta?.readme_path ? `Extracted ${selected.repo_meta.readme_path}` : 'Extracted Text'}
                          </div>
                          <pre className="whitespace-pre-wrap break-words font-sans text-xs leading-relaxed text-[#f4f1ec]">
                            {selected.clean_text}
                          </pre>
                        </div>
                      ) : (
                        <p className="rounded-lg border border-dashed border-[#332f29] bg-[#151412] p-3 text-[#847d73]">
                          No text content extracted.
                        </p>
                      )}
                    </>
                  )}

                  {activeTab === 'tree' && (
                    <div className="space-y-2">
                      <input
                        type="text"
                        value={treeFilter}
                        onChange={(e) => setTreeFilter(e.target.value)}
                        placeholder="Filter paths..."
                        className="w-full rounded-lg border border-[#332f29] bg-[#151412] px-2.5 py-1.5 text-[11px] text-[#f4f1ec] placeholder:text-[#847d73] outline-none focus:border-[#e87a3d]"
                      />
                      {selected.repo_meta?.tree_truncated && (
                        <p className="text-[10px] text-[#d9a043]">
                          Showing first {selected.file_tree.length} of {selected.repo_meta.tree_total_entries} entries.
                        </p>
                      )}
                      {filteredTree.length ? (
                        <div className="divide-y divide-[#332f29]/60 rounded-lg border border-[#332f29] bg-[#151412]">
                          {filteredTree.slice(0, 200).map((entry, idx) => (
                            <div key={`${entry.path}-${idx}`} className="flex items-center justify-between gap-2 px-2.5 py-1.5 text-[11px]">
                              <span className="flex min-w-0 items-center gap-1.5 font-mono text-[#f4f1ec]">
                                {entry.type === 'tree' ? (
                                  <Folder className="h-3 w-3 shrink-0 text-[#e87a3d]" />
                                ) : (
                                  <FileCode2 className="h-3 w-3 shrink-0 text-[#847d73]" />
                                )}
                                <span className="truncate">{entry.path}</span>
                              </span>
                              <span className="shrink-0 font-mono text-[10px] text-[#847d73]">
                                {entry.type === 'blob' && entry.size != null ? formatBytes(entry.size) : ''}
                              </span>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <p className="rounded-lg border border-dashed border-[#332f29] bg-[#151412] p-3 text-[#847d73]">
                          No matching file tree entries.
                        </p>
                      )}
                    </div>
                  )}

                  {activeTab === 'structure' && (
                    <div className="space-y-2.5">
                      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                        {[
                          { label: 'Paragraphs', value: selected.structure?.paragraph_count ?? 0 },
                          { label: 'Lists', value: selected.structure?.list_item_count ?? 0 },
                          { label: 'Code blocks', value: selected.structure?.code_block_count ?? 0 },
                          { label: 'Tables', value: selected.structure?.table_count ?? 0 },
                        ].map((m) => (
                          <div key={m.label} className="rounded-lg border border-[#332f29] bg-[#151412] p-2">
                            <div className="text-[10px] text-[#847d73]">{m.label}</div>
                            <div className="font-mono text-xs font-semibold text-[#f4f1ec]">{m.value}</div>
                          </div>
                        ))}
                      </div>
                      {selected.structure?.code_languages?.length ? (
                        <div className="flex flex-wrap gap-1">
                          {selected.structure.code_languages.map((lang) => (
                            <span key={lang} className="rounded border border-[#332f29] bg-[#151412] px-1.5 py-0.5 font-mono text-[10px] text-[#e87a3d]">
                              {lang}
                            </span>
                          ))}
                        </div>
                      ) : null}

                      {/* CSV / Spreadsheet Sample Table */}
                      {selected.doc_meta?.table_columns?.length ? (
                        <div className="overflow-x-auto rounded-lg border border-[#332f29] bg-[#151412] p-2">
                          <div className="mb-1.5 flex items-center gap-1 text-[10px] uppercase tracking-wider text-[#847d73]">
                            <Table2 className="h-3 w-3" /> Table Preview
                          </div>
                          <table className="w-full text-left font-mono text-[10px]">
                            <thead>
                              <tr className="border-b border-[#332f29] text-[#e87a3d]">
                                {selected.doc_meta.table_columns.map((c, i) => (
                                  <th key={i} className="px-2 py-1">{c}</th>
                                ))}
                              </tr>
                            </thead>
                            <tbody>
                              {selected.doc_meta.sample_rows.slice(0, 8).map((row, ri) => (
                                <tr key={ri} className="border-b border-[#332f29]/40 text-[#f4f1ec]">
                                  {row.map((cell, ci) => (
                                    <td key={ci} className="px-2 py-1">{cell}</td>
                                  ))}
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      ) : null}

                      <div className="rounded-lg border border-[#332f29] bg-[#151412] p-2.5">
                        <div className="mb-2 flex items-center gap-1 text-[10px] uppercase tracking-wider text-[#847d73]">
                          <Hash className="h-3 w-3" /> Headings Outline
                        </div>
                        {selected.structure?.headings?.length ? (
                          <ul className="space-y-1.5">
                            {selected.structure.headings.map((h, idx) => (
                              <li
                                key={`${h.level}-${idx}`}
                                className="flex items-start gap-2 break-words"
                                style={{ paddingLeft: `${(h.level - 1) * 12}px` }}
                              >
                                <span className="mt-0.5 shrink-0 rounded border border-[#332f29] bg-[#1d1b18] px-1 font-mono text-[9px] text-[#e87a3d]">
                                  H{h.level}
                                </span>
                                <span className="text-[#f4f1ec]">{h.text}</span>
                              </li>
                            ))}
                          </ul>
                        ) : (
                          <p className="text-[#847d73]">No headings detected.</p>
                        )}
                      </div>
                    </div>
                  )}

                  {activeTab === 'meta' && selected.kind === 'repository' && selected.repo_meta && (
                    <div className="space-y-2.5">
                      <div className="grid grid-cols-2 gap-2">
                        {[
                          { label: 'Owner', value: selected.repo_meta.owner },
                          { label: 'Default Branch', value: selected.default_branch || '—' },
                          { label: 'Stars', value: String(selected.repo_meta.stars ?? 0) },
                          { label: 'Forks', value: String(selected.repo_meta.forks ?? 0) },
                          { label: 'Open Issues', value: String(selected.repo_meta.open_issues ?? 0) },
                          { label: 'License', value: selected.license || '—' },
                        ].map((kv) => (
                          <div key={kv.label} className="rounded-lg border border-[#332f29] bg-[#151412] p-2">
                            <div className="text-[10px] text-[#847d73]">{kv.label}</div>
                            <div className="truncate font-mono text-xs text-[#f4f1ec]">{kv.value}</div>
                          </div>
                        ))}
                      </div>

                      {totalLangBytes > 0 && (
                        <div className="rounded-lg border border-[#332f29] bg-[#151412] p-2.5">
                          <div className="mb-1.5 text-[10px] uppercase tracking-wider text-[#847d73]">Languages</div>
                          <div className="space-y-1.5">
                            {Object.entries(selected.repo_meta.languages)
                              .sort((a, b) => b[1] - a[1])
                              .slice(0, 8)
                              .map(([lang, bytes]) => {
                                const pct = Math.max(1, Math.round((bytes / totalLangBytes) * 100));
                                return (
                                  <div key={lang}>
                                    <div className="flex justify-between text-[11px]">
                                      <span className="text-[#f4f1ec]">{lang}</span>
                                      <span className="font-mono text-[#847d73]">{pct}%</span>
                                    </div>
                                    <div className="mt-0.5 h-1.5 overflow-hidden rounded bg-[#26231f]">
                                      <div className="h-full bg-[#e87a3d]" style={{ width: `${pct}%` }} />
                                    </div>
                                  </div>
                                );
                              })}
                          </div>
                        </div>
                      )}

                      {selected.repo_meta.manifests?.length > 0 && (
                        <div className="rounded-lg border border-[#332f29] bg-[#151412] p-2.5">
                          <div className="mb-1 text-[10px] uppercase tracking-wider text-[#847d73]">Manifests</div>
                          <div className="flex flex-wrap gap-1">
                            {selected.repo_meta.manifests.map((m) => (
                              <span key={m} className="rounded border border-[#332f29] bg-[#1d1b18] px-1.5 py-0.5 font-mono text-[10px] text-[#b9b2a7]">
                                {m}
                              </span>
                            ))}
                          </div>
                        </div>
                      )}

                      {selected.repo_meta.dependencies?.length > 0 && (
                        <div className="rounded-lg border border-[#332f29] bg-[#151412] p-2.5">
                          <div className="mb-1 text-[10px] uppercase tracking-wider text-[#847d73]">
                            Detected Dependencies ({selected.repo_meta.dependencies.length})
                          </div>
                          <div className="flex flex-wrap gap-1">
                            {selected.repo_meta.dependencies.map((d) => (
                              <span key={d} className="rounded border border-[#332f29] bg-[#1d1b18] px-1.5 py-0.5 font-mono text-[10px] text-[#4ea876]">
                                {d}
                              </span>
                            ))}
                          </div>
                        </div>
                      )}

                      {selected.repo_meta.rate_limit_remaining != null && (
                        <div className="text-[10px] text-[#847d73]">
                          GitHub anonymous API rate limit remaining: <span className="font-mono text-[#f4f1ec]">{selected.repo_meta.rate_limit_remaining}</span>
                        </div>
                      )}
                    </div>
                  )}

                  {activeTab === 'meta' && selected.kind === 'document' && selected.doc_meta && (
                    <div className="space-y-2.5">
                      <div className="grid grid-cols-2 gap-2">
                        {[
                          { label: 'Format', value: selected.format_label || '—' },
                          { label: 'MIME', value: selected.doc_meta.mime_type || '—' },
                          { label: 'Author / Creator', value: selected.owner_or_author || selected.doc_meta.creator || '—' },
                          { label: 'Producer', value: selected.doc_meta.producer || '—' },
                          { label: 'Text Layer', value: selected.doc_meta.has_text_layer ? 'Yes' : 'No' },
                          { label: 'Pages / Slides', value: selected.page_count != null ? String(selected.page_count) : '—' },
                        ].map((kv) => (
                          <div key={kv.label} className="rounded-lg border border-[#332f29] bg-[#151412] p-2">
                            <div className="text-[10px] text-[#847d73]">{kv.label}</div>
                            <div className="truncate font-mono text-xs text-[#f4f1ec]">{kv.value}</div>
                          </div>
                        ))}
                      </div>

                      {selected.doc_meta.json_keys?.length > 0 && (
                        <div className="rounded-lg border border-[#332f29] bg-[#151412] p-2.5">
                          <div className="mb-1 text-[10px] uppercase tracking-wider text-[#847d73]">JSON Keys</div>
                          <div className="flex flex-wrap gap-1">
                            {selected.doc_meta.json_keys.map((k) => (
                              <span key={k} className="rounded border border-[#332f29] bg-[#1d1b18] px-1.5 py-0.5 font-mono text-[10px] text-[#e87a3d]">{k}</span>
                            ))}
                          </div>
                        </div>
                      )}

                      {Object.keys(selected.doc_meta.frontmatter || {}).length > 0 && (
                        <div className="rounded-lg border border-[#332f29] bg-[#151412] p-2.5">
                          <div className="mb-1 text-[10px] uppercase tracking-wider text-[#847d73]">YAML Frontmatter</div>
                          <div className="divide-y divide-[#332f29]/60">
                            {Object.entries(selected.doc_meta.frontmatter).map(([k, v]) => (
                              <div key={k} className="flex justify-between gap-2 py-1 text-[11px]">
                                <span className="font-mono text-[#b9b2a7]">{k}</span>
                                <span className="truncate font-mono text-[#f4f1ec]">{v}</span>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}

                      {selected.doc_meta.sheets?.length > 0 && (
                        <div className="space-y-2">
                          {selected.doc_meta.sheets.map((s) => (
                            <div key={s.name} className="overflow-x-auto rounded-lg border border-[#332f29] bg-[#151412] p-2">
                              <div className="mb-1 text-[11px] font-semibold text-[#f4f1ec]">
                                {s.name} <span className="font-mono text-[10px] font-normal text-[#847d73]">({s.row_count}×{s.col_count})</span>
                              </div>
                              <table className="w-full text-left font-mono text-[10px]">
                                <tbody>
                                  {s.sample_rows.slice(0, 6).map((r, ri) => (
                                    <tr key={ri} className="border-b border-[#332f29]/40">
                                      {r.map((c, ci) => (
                                        <td key={ci} className="px-1.5 py-0.5 text-[#f4f1ec]">{c}</td>
                                      ))}
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  {activeTab === 'links' && (
                    selected.links?.length ? (
                      <div className="space-y-1.5">
                        {selected.links.map((lk, idx) => {
                          const href = safeHttpUrl(lk.url);
                          if (!href) return null;
                          return (
                            <a
                              key={`${href}-${idx}`}
                              href={href}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="block rounded-lg border border-[#332f29] bg-[#151412] p-2 transition hover:border-[#e87a3d]/60"
                            >
                              <div className="flex items-center justify-between gap-2">
                                <span className="truncate font-medium text-[#f4f1ec]">{lk.text || href}</span>
                                <span
                                  className={`shrink-0 rounded border px-1 py-0.5 font-mono text-[9px] ${
                                    LINK_KIND_STYLE[lk.kind] || LINK_KIND_STYLE.external
                                  }`}
                                >
                                  {lk.kind}
                                </span>
                              </div>
                              <div className="mt-0.5 truncate font-mono text-[10px] text-[#847d73]">{href}</div>
                            </a>
                          );
                        })}
                      </div>
                    ) : (
                      <p className="rounded-lg border border-dashed border-[#332f29] bg-[#151412] p-3 text-[#847d73]">
                        No links extracted.
                      </p>
                    )
                  )}

                  {activeTab === 'provenance' && (
                    <div className="space-y-2.5">
                      <div className="space-y-1 rounded-lg border border-[#332f29] bg-[#151412] p-2.5 text-[11px]">
                        <div className="flex items-center justify-between gap-2">
                          <span className="inline-flex items-center gap-1 text-[#847d73]">
                            <Clock className="h-3 w-3" /> Last checked
                          </span>
                          <span className="font-mono text-[#f4f1ec]">{formatTs(selected.last_checked_at)}</span>
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[#847d73]">Extracted at</span>
                          <span className="font-mono text-[#f4f1ec]">{formatTs(selected.extracted_at)}</span>
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[#847d73]">Cached until</span>
                          <span className="font-mono text-[#f4f1ec]">{formatTs(selected.cached_until)}</span>
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[#847d73]">Cache TTL</span>
                          <span className="font-mono text-[#f4f1ec]">
                            {Math.round((selected.cache_ttl_seconds || 0) / 3600)}h
                          </span>
                        </div>
                      </div>
                      <div className="rounded-lg border border-[#332f29] bg-[#151412] p-2.5">
                        <div className="mb-1.5 flex items-center gap-1 text-[10px] uppercase tracking-wider text-[#847d73]">
                          <FileCode2 className="h-3 w-3" /> Field Provenance
                        </div>
                        {provenanceEntries.length ? (
                          <div className="divide-y divide-[#332f29]/60">
                            {provenanceEntries.map(([field, sourceKey]) => (
                              <div key={field} className="flex items-center justify-between gap-2 py-1 text-[11px]">
                                <span className="font-mono text-[#b9b2a7]">{field}</span>
                                <span className="truncate font-mono text-[#4ea876]">{sourceKey}</span>
                              </div>
                            ))}
                          </div>
                        ) : (
                          <p className="text-[#847d73]">No provenance entries recorded.</p>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </aside>
          )}
        </div>
      )}
    </div>
  );
};
