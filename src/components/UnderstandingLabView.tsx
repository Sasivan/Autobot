import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  Brain,
  CheckCircle2,
  Clock,
  Cpu,
  ExternalLink,
  FileCode2,
  Hash,
  Layers,
  Lightbulb,
  Link2,
  Loader2,
  Play,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldAlert,
  Tag,
  Users,
  X,
} from 'lucide-react';
import type {
  UnderstandingDiagnostics,
  UnderstandingEligibleItem,
  UnderstandingLabListResponse,
  UnderstandingLabSummary,
  UnderstandingRecord,
  UnderstandingStatus,
} from '../types';

interface Props {
  onOpenReel: (shortcode: string) => void;
  onOpenCapture: () => void;
}

type InspectorTab = 'summary' | 'topics' | 'entities' | 'insights' | 'signals' | 'provenance';

const STATUS_BADGE: Record<UnderstandingStatus | 'pending', string> = {
  completed: 'border-[#4ea876]/40 bg-[#4ea876]/10 text-[#4ea876]',
  partial: 'border-[#d9a043]/40 bg-[#d9a043]/10 text-[#d9a043]',
  insufficient_content: 'border-[#847d73]/40 bg-[#847d73]/10 text-[#b9b2a7]',
  failed: 'border-[#d45a4f]/40 bg-[#d45a4f]/10 text-[#d45a4f]',
  pending: 'border-[#5a534a] bg-[#24211d] text-[#b9b2a7]',
};

const CATEGORY_OPTIONS = [
  'code_repository',
  'document',
  'video_transcript',
  'article',
  'webpage',
  'social_post',
  'insufficient_content',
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

function safeHttpUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const u = new URL(raw);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.toString() : null;
  } catch {
    return null;
  }
}

function formatHeadline(rec: {
  headline?: string | null;
  capture_title?: string | null;
  capture_original_filename?: string | null;
  original_input?: string | null;
  source_id?: number;
}): string {
  if (rec.headline?.trim()) return rec.headline.trim();
  if (rec.capture_title?.trim()) return rec.capture_title.trim();
  if (rec.capture_original_filename?.trim()) return rec.capture_original_filename.trim();
  if (rec.original_input?.trim()) return rec.original_input.trim();
  return `Source #${rec.source_id || ''}`;
}

export const UnderstandingLabView: React.FC<Props> = ({ onOpenReel, onOpenCapture }) => {
  const [items, setItems] = useState<UnderstandingRecord[]>([]);
  const [eligible, setEligible] = useState<UnderstandingEligibleItem[]>([]);
  const [diagnostics, setDiagnostics] = useState<UnderstandingDiagnostics | null>(null);
  const [summary, setSummary] = useState<UnderstandingLabSummary>({
    total_rows: 0,
    eligible_total: 0,
    pending_eligible: 0,
    completed_count: 0,
    partial_count: 0,
    insufficient_count: 0,
    failed_count: 0,
    total_words: 0,
    total_keywords: 0,
    preserved_count: 0,
    topics: [],
  });
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [runningBatch, setRunningBatch] = useState(false);
  const [runningSourceId, setRunningSourceId] = useState<number | null>(null);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'warn' | 'error'; text: string } | null>(null);

  // Filters
  const [q, setQ] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [topicFilter, setTopicFilter] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');

  // Inspector
  const [selected, setSelected] = useState<UnderstandingRecord | null>(null);
  const [activeTab, setActiveTab] = useState<InspectorTab>('summary');

  const loadAll = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    setLoadError('');
    try {
      const params = new URLSearchParams();
      if (q.trim()) params.set('q', q.trim());
      if (statusFilter) params.set('status', statusFilter);
      if (topicFilter) params.set('topic', topicFilter);
      if (categoryFilter) params.set('category', categoryFilter);

      const [listRes, eligRes] = await Promise.all([
        fetch(`/api/understanding-lab?${params.toString()}`),
        fetch('/api/understanding-lab/eligible'),
      ]);

      if (!listRes.ok) {
        const errData = await listRes.json().catch(() => ({}));
        setLoadError(errData.error || `Failed to load Content Understanding Lab (HTTP ${listRes.status}).`);
        return;
      }

      const data = (await listRes.json()) as UnderstandingLabListResponse;
      setItems(data.items || []);
      setSummary(data.summary);
      setDiagnostics(data.diagnostics || null);
      setSelected((prev) => {
        if (!prev) return null;
        return (data.items || []).find((row) => row.source_id === prev.source_id) || prev;
      });

      if (eligRes.ok) {
        const eligData = await eligRes.json();
        setEligible(eligData.items || []);
      }
    } catch (err) {
      setLoadError(`Could not reach Content Understanding API: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      if (!silent) setLoading(false);
    }
  }, [q, statusFilter, topicFilter, categoryFilter]);

  useEffect(() => {
    void loadAll(false);
  }, [loadAll]);

  const selectRecord = useCallback((rec: UnderstandingRecord) => {
    setSelected(rec);
    setActiveTab('summary');
  }, []);

  const handleAnalyzePending = useCallback(async () => {
    if (runningBatch) return;
    setRunningBatch(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/understanding-lab/analyze-pending', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'pending' }),
      });
      const data = await res.json();
      if (!res.ok) {
        setFeedback({ kind: 'error', text: data.error || `Batch run failed (HTTP ${res.status}).` });
        return;
      }
      const scanned = Number(data.scanned || 0);
      const completed = Number(data.completed || 0);
      const partial = Number(data.partial || 0);
      const insufficient = Number(data.insufficient || 0);
      const cached = Number(data.cached || 0);
      const failed = Number(data.failed || 0);
      setFeedback({
        kind: failed > 0 ? 'error' : partial > 0 || insufficient > 0 ? 'warn' : 'ok',
        text: `Analyzed ${scanned} source(s): ${completed} completed, ${partial} partial, ${insufficient} insufficient content, ${cached} cached, ${failed} failed.`,
      });
      await loadAll(true);
    } catch (err) {
      setFeedback({ kind: 'error', text: `Batch request failed: ${err instanceof Error ? err.message : String(err)}` });
    } finally {
      setRunningBatch(false);
    }
  }, [runningBatch, loadAll]);

  const handleAnalyzeOne = useCallback(async (sourceId: number, force = false) => {
    if (runningSourceId !== null || runningBatch) return;
    setRunningSourceId(sourceId);
    setFeedback(null);
    try {
      const res = await fetch(`/api/understanding-lab/${sourceId}/analyze`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ force }),
      });
      const data = await res.json();
      if (!res.ok) {
        setFeedback({ kind: 'error', text: data.error || `Analysis failed (HTTP ${res.status}).` });
        return;
      }
      const rec = data.item as UnderstandingRecord | undefined;
      if (rec) {
        setSelected(rec);
        setActiveTab('summary');
        const cacheNote = data.cached ? ' · served from hash cache' : '';
        const errNote = rec.last_error ? ` — ${rec.last_error}` : '';
        setFeedback({
          kind: rec.status === 'completed' ? 'ok' : rec.status === 'partial' || rec.status === 'insufficient_content' ? 'warn' : 'error',
          text: `Source #${sourceId}: ${rec.status} (${rec.total_input_words} words, ${rec.topics.length} topics, ${rec.keywords.length} keywords${cacheNote})${errNote}`,
        });
      }
      await loadAll(true);
    } catch (err) {
      setFeedback({ kind: 'error', text: `Request failed: ${err instanceof Error ? err.message : String(err)}` });
    } finally {
      setRunningSourceId(null);
    }
  }, [runningSourceId, runningBatch, loadAll]);

  const hasFilters = Boolean(q.trim() || statusFilter || topicFilter || categoryFilter);
  const selectedUrl = selected ? safeHttpUrl(selected.normalized_url || selected.original_input) : null;
  const provenanceEntries = selected ? Object.entries(selected.provenance || {}) : [];
  const entityTotal = selected
    ? (selected.entities?.people?.length || 0) +
      (selected.entities?.organizations?.length || 0) +
      (selected.entities?.locations?.length || 0) +
      (selected.entities?.misc?.length || 0)
    : 0;

  return (
    <div className="mx-auto max-w-6xl space-y-5 px-3 py-5 sm:px-4 sm:py-6">
      {/* Header & Scope Banner */}
      <section className="rounded-2xl border border-[#332f29] bg-[#1d1b18] p-4 sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <Brain className="h-4 w-4 shrink-0 text-[#e87a3d]" />
              <h1 className="text-base font-semibold text-[#f4f1ec]">Content Understanding Lab</h1>
              <span className="rounded border border-[#e87a3d]/40 bg-[#e87a3d]/10 px-1.5 py-0.5 font-mono text-[10px] font-medium text-[#e87a3d]">
                Stage 1H
              </span>
            </div>
            <p className="mt-1 max-w-3xl text-xs leading-relaxed text-[#b9b2a7]">
              Synthesizes metadata, transcripts (1D), visual OCR (1E), webpage/social text (1F), and repository/document extractions (1G) into unified summaries, topics, keywords, named entities, and structured insights using free local models (<span className="font-mono text-[#f4f1ec]">distilbart-cnn-6-6</span> &amp; <span className="font-mono text-[#f4f1ec]">bert-base-NER</span>). Stops before Stage 1I.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={runningBatch || summary.pending_eligible === 0}
              onClick={() => void handleAnalyzePending()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#e87a3d] px-3.5 py-2 text-xs font-semibold text-[#151412] transition hover:bg-[#f08b53] disabled:cursor-not-allowed disabled:opacity-50"
            >
              {runningBatch ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
              Analyze pending ({summary.pending_eligible})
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

        {/* Local Model Status Strip */}
        {diagnostics && (
          <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
            <div className="flex items-center justify-between gap-2 rounded-lg border border-[#332f29] bg-[#151412] px-3 py-1.5 text-[11px]">
              <span className="inline-flex min-w-0 items-center gap-1.5 text-[#b9b2a7]">
                <Cpu className="h-3.5 w-3.5 shrink-0 text-[#e87a3d]" />
                <span className="truncate font-mono">{diagnostics.summary_model}</span>
              </span>
              <span className={diagnostics.summary_cached ? 'shrink-0 text-[#4ea876]' : 'shrink-0 text-[#d9a043]'}>
                {diagnostics.summary_cached ? 'Cached locally' : 'Downloads on run'}
              </span>
            </div>
            <div className="flex items-center justify-between gap-2 rounded-lg border border-[#332f29] bg-[#151412] px-3 py-1.5 text-[11px]">
              <span className="inline-flex min-w-0 items-center gap-1.5 text-[#b9b2a7]">
                <Users className="h-3.5 w-3.5 shrink-0 text-[#e87a3d]" />
                <span className="truncate font-mono">{diagnostics.ner_model}</span>
              </span>
              <span className={diagnostics.ner_cached ? 'shrink-0 text-[#4ea876]' : 'shrink-0 text-[#d9a043]'}>
                {diagnostics.ner_cached ? 'Cached locally' : 'Downloads on run'}
              </span>
            </div>
          </div>
        )}

        {/* Summary Counters */}
        <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
          {[
            { label: 'Completed', value: summary.completed_count, accent: 'text-[#4ea876]' },
            { label: 'Partial', value: summary.partial_count, accent: 'text-[#d9a043]' },
            { label: 'Insufficient', value: summary.insufficient_count, accent: 'text-[#b9b2a7]' },
            { label: 'Pending', value: summary.pending_eligible, accent: 'text-[#f4f1ec]' },
            { label: 'Keywords', value: summary.total_keywords, accent: 'text-[#e87a3d]' },
            { label: 'Input words', value: summary.total_words.toLocaleString(), accent: 'text-[#4ea876]' },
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

      {/* Unified Signal Queue */}
      <section className="rounded-2xl border border-[#332f29] bg-[#1d1b18] p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-xs font-semibold uppercase tracking-wider text-[#f4f1ec]">
              All Sources Queue ({eligible.length})
            </h2>
            <p className="text-[11px] text-[#847d73]">
              Shows available signals fused across Stages 1A–1G for each captured source.
            </p>
          </div>
          <button
            type="button"
            onClick={onOpenCapture}
            className="rounded-lg border border-[#332f29] bg-[#151412] px-2.5 py-1 text-[11px] text-[#b9b2a7] hover:border-[#e87a3d]/60 hover:text-[#f4f1ec]"
          >
            Capture new source
          </button>
        </div>
        <div className="divide-y divide-[#332f29]/70 overflow-hidden rounded-xl border border-[#332f29] bg-[#151412]">
          {eligible.map((entry) => {
            const busy = runningSourceId === entry.source.id;
            const isDone = entry.status !== 'pending';
            return (
              <div key={entry.source.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 text-xs">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-mono text-[10px] text-[#847d73]">#{entry.source.id}</span>
                    <span className="rounded border border-[#332f29] bg-[#1d1b18] px-1.5 py-0.5 font-mono text-[10px] text-[#b9b2a7]">
                      {entry.source.platform} / {entry.source.source_type}
                    </span>
                    <span className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${STATUS_BADGE[entry.status] || STATUS_BADGE.pending}`}>
                      {entry.status}
                    </span>
                    {entry.available_signals.map((sig) => (
                      <span key={sig} className="rounded border border-[#4ea876]/30 bg-[#4ea876]/5 px-1 py-0.5 font-mono text-[9px] text-[#4ea876]">
                        {sig}
                      </span>
                    ))}
                  </div>
                  <div className="mt-1 truncate text-[11px] text-[#f4f1ec]">
                    {entry.source.capture_title || entry.source.capture_original_filename || entry.source.normalized_url || entry.source.original_input}
                  </div>
                </div>
                <button
                  type="button"
                  disabled={busy || runningBatch}
                  onClick={() => void handleAnalyzeOne(entry.source.id, isDone)}
                  className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-[#332f29] bg-[#1d1b18] px-2.5 py-1.5 text-[11px] font-medium text-[#f4f1ec] hover:border-[#e87a3d] disabled:opacity-50"
                >
                  {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : isDone ? <RotateCcw className="h-3 w-3" /> : <Play className="h-3 w-3" />}
                  {isDone ? 'Re-run' : 'Analyze'}
                </button>
              </div>
            );
          })}
        </div>
      </section>

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-[200px] flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#847d73]" />
          <input
            type="text"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search headline, summary, topic, or keyword..."
            className="w-full rounded-xl border border-[#332f29] bg-[#1d1b18] py-2 pl-9 pr-3 text-xs text-[#f4f1ec] placeholder:text-[#847d73] outline-none focus:border-[#e87a3d]"
          />
        </div>
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="rounded-xl border border-[#332f29] bg-[#1d1b18] px-3 py-2 text-xs text-[#f4f1ec] outline-none focus:border-[#e87a3d]"
        >
          <option value="">All statuses</option>
          <option value="completed">Completed</option>
          <option value="partial">Partial</option>
          <option value="insufficient_content">Insufficient</option>
          <option value="failed">Failed</option>
        </select>
        {summary.topics.length > 0 && (
          <select
            value={topicFilter}
            onChange={(e) => setTopicFilter(e.target.value)}
            className="rounded-xl border border-[#332f29] bg-[#1d1b18] px-3 py-2 text-xs text-[#f4f1ec] outline-none focus:border-[#e87a3d]"
          >
            <option value="">All topics</option>
            {summary.topics.map((t) => (
              <option key={t.name} value={t.name}>
                {t.name} ({t.count})
              </option>
            ))}
          </select>
        )}
        <select
          value={categoryFilter}
          onChange={(e) => setCategoryFilter(e.target.value)}
          className="rounded-xl border border-[#332f29] bg-[#1d1b18] px-3 py-2 text-xs text-[#f4f1ec] outline-none focus:border-[#e87a3d]"
        >
          <option value="">All categories</option>
          {CATEGORY_OPTIONS.map((c) => (
            <option key={c} value={c}>
              {c.replace(/_/g, ' ')}
            </option>
          ))}
        </select>
        {hasFilters && (
          <button
            type="button"
            onClick={() => {
              setQ('');
              setStatusFilter('');
              setTopicFilter('');
              setCategoryFilter('');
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
          Loading content understanding records...
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-5">
          {/* Cards */}
          <div className={`min-w-0 space-y-3 ${selected ? 'lg:col-span-3' : 'lg:col-span-5'}`}>
            {items.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-[#332f29] bg-[#1d1b18]/60 px-6 py-12 text-center">
                <p className="text-sm font-medium text-[#f4f1ec]">
                  {hasFilters ? 'No records match your filters.' : 'No content understanding analyses yet.'}
                </p>
                <p className="mt-1 text-xs text-[#847d73]">
                  Use &ldquo;Analyze pending&rdquo; or run an individual source above.
                </p>
              </div>
            ) : (
              items.map((rec) => {
                const isSelected = selected?.source_id === rec.source_id;
                const usedSignals = (rec.signals || []).filter((s) => s.used).map((s) => s.signal);
                return (
                  <article
                    key={rec.source_id}
                    onClick={() => selectRecord(rec)}
                    className={`cursor-pointer rounded-2xl border p-4 transition ${
                      isSelected ? 'border-[#e87a3d] bg-[#1d1b18]' : 'border-[#332f29] bg-[#1d1b18] hover:border-[#e87a3d]/60'
                    }`}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-mono text-[10px] text-[#847d73]">#{rec.source_id}</span>
                          <span className="rounded border border-[#332f29] bg-[#151412] px-1.5 py-0.5 font-mono text-[10px] text-[#b9b2a7]">
                            {rec.insights?.content_category?.replace(/_/g, ' ') || rec.source_type}
                          </span>
                          <span className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${STATUS_BADGE[rec.status] || STATUS_BADGE.insufficient_content}`}>
                            {rec.status}
                          </span>
                          {rec.insights?.tone && rec.insights.tone !== 'unknown' && (
                            <span className="rounded border border-[#332f29] bg-[#151412] px-1.5 py-0.5 text-[10px] text-[#847d73]">
                              {rec.insights.tone}
                            </span>
                          )}
                        </div>
                        <h3 className="mt-1.5 truncate text-sm font-semibold text-[#f4f1ec]">
                          {formatHeadline(rec)}
                        </h3>
                      </div>
                      <span className="shrink-0 font-mono text-[10px] text-[#847d73]">
                        {rec.processing_ms} ms
                      </span>
                    </div>

                    {rec.brief_summary ? (
                      <p className="mt-2 line-clamp-3 text-xs leading-relaxed text-[#b9b2a7]">
                        {rec.brief_summary}
                      </p>
                    ) : rec.last_error ? (
                      <p className="mt-2 text-xs text-[#847d73]">{rec.last_error}</p>
                    ) : null}

                    {rec.topics?.length > 0 && (
                      <div className="mt-2.5 flex flex-wrap gap-1">
                        {rec.topics.slice(0, 4).map((t) => (
                          <span key={t.topic} className="rounded border border-[#e87a3d]/35 bg-[#e87a3d]/10 px-1.5 py-0.5 text-[10px] font-medium text-[#e87a3d]">
                            {t.topic}
                          </span>
                        ))}
                      </div>
                    )}

                    <div className="mt-3 flex flex-wrap items-center gap-3 text-[11px] text-[#847d73]">
                      <span>{rec.total_input_words} words</span>
                      <span>{rec.keywords?.length || 0} keywords</span>
                      <span>{rec.insights?.key_points?.length || 0} key points</span>
                      <span>{usedSignals.length} signals</span>
                      {rec.insights?.readability?.repetition_detected && (
                        <span className="text-[#d9a043]">Repetition collapsed</span>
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
                      <span className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${STATUS_BADGE[selected.status] || STATUS_BADGE.insufficient_content}`}>
                        {selected.status}
                      </span>
                    </div>
                    <h2 className="mt-1 break-words text-sm font-semibold text-[#f4f1ec]">
                      {formatHeadline(selected)}
                    </h2>
                    <p className="mt-0.5 text-[11px] text-[#847d73]">
                      {selected.platform} / {selected.source_type} · {selected.total_input_words} words · {selected.attempt_count} attempt(s)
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

                {/* Actions */}
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={runningSourceId === selected.source_id || runningBatch}
                    onClick={() => void handleAnalyzeOne(selected.source_id, true)}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[#e87a3d] px-3 py-1.5 text-[11px] font-semibold text-[#151412] hover:bg-[#f08b53] disabled:opacity-50"
                  >
                    {runningSourceId === selected.source_id ? <Loader2 className="h-3 w-3 animate-spin" /> : <RotateCcw className="h-3 w-3" />}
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
                      { id: 'summary', label: 'Summary', count: selected.insights?.key_points?.length || 0 },
                      { id: 'topics', label: 'Topics & KW', count: (selected.topics?.length || 0) + (selected.keywords?.length || 0) },
                      { id: 'entities', label: 'Entities', count: entityTotal },
                      { id: 'insights', label: 'Insights', count: (selected.insights?.actionable_items?.length || 0) + (selected.insights?.questions_raised?.length || 0) },
                      { id: 'signals', label: 'Signals', count: (selected.signals || []).filter((s) => s.used).length },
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

                {/* Tab Content */}
                <div className="max-h-[460px] space-y-2.5 overflow-y-auto pr-1 text-xs">
                  {activeTab === 'summary' && (
                    <>
                      {selected.brief_summary ? (
                        <div className="rounded-lg border border-[#332f29] bg-[#151412] p-3">
                          <div className="mb-1 text-[10px] uppercase tracking-wider text-[#847d73]">Brief Summary</div>
                          <p className="leading-relaxed text-[#f4f1ec]">{selected.brief_summary}</p>
                          {selected.summary_provider && (
                            <div className="mt-2 font-mono text-[10px] text-[#4ea876]">{selected.summary_provider}</div>
                          )}
                        </div>
                      ) : (
                        <p className="rounded-lg border border-dashed border-[#332f29] bg-[#151412] p-3 text-[#847d73]">
                          Insufficient extracted content to generate a summary.
                        </p>
                      )}
                      {selected.insights?.key_points?.length ? (
                        <div className="rounded-lg border border-[#332f29] bg-[#151412] p-3">
                          <div className="mb-1.5 flex items-center gap-1 text-[10px] uppercase tracking-wider text-[#847d73]">
                            <Lightbulb className="h-3 w-3 text-[#e87a3d]" /> Key Points
                          </div>
                          <ul className="space-y-1.5">
                            {selected.insights.key_points.map((pt, idx) => (
                              <li key={idx} className="flex items-start gap-2 leading-relaxed text-[#f4f1ec]">
                                <span className="mt-1 h-1 w-1 shrink-0 rounded-full bg-[#e87a3d]" />
                                <span className="break-words">{pt}</span>
                              </li>
                            ))}
                          </ul>
                        </div>
                      ) : null}
                      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                        {[
                          { label: 'Words', value: selected.insights?.readability?.word_count ?? 0 },
                          { label: 'Unique ratio', value: `${Math.round((selected.insights?.readability?.unique_word_ratio ?? 0) * 100)}%` },
                          { label: 'Sentences', value: selected.insights?.readability?.sentence_count ?? 0 },
                          { label: 'Read time', value: selected.insights?.readability?.estimated_reading_min ? `${selected.insights.readability.estimated_reading_min} min` : '—' },
                        ].map((m) => (
                          <div key={m.label} className="rounded-lg border border-[#332f29] bg-[#151412] p-2">
                            <div className="text-[10px] text-[#847d73]">{m.label}</div>
                            <div className="font-mono text-xs font-semibold text-[#f4f1ec]">{m.value}</div>
                          </div>
                        ))}
                      </div>
                    </>
                  )}

                  {activeTab === 'topics' && (
                    <>
                      <div className="rounded-lg border border-[#332f29] bg-[#151412] p-2.5">
                        <div className="mb-2 flex items-center gap-1 text-[10px] uppercase tracking-wider text-[#847d73]">
                          <Tag className="h-3 w-3 text-[#e87a3d]" /> Assigned Topics
                        </div>
                        {selected.topics?.length ? (
                          <div className="space-y-2">
                            {selected.topics.map((t) => (
                              <div key={t.topic}>
                                <div className="flex items-center justify-between text-[11px]">
                                  <span className="font-medium text-[#f4f1ec]">{t.topic}</span>
                                  <span className="font-mono text-[#e87a3d]">{Math.round(t.score * 100)}%</span>
                                </div>
                                <div className="mt-1 h-1.5 overflow-hidden rounded bg-[#26231f]">
                                  <div className="h-full bg-[#e87a3d]" style={{ width: `${Math.max(5, Math.round(t.score * 100))}%` }} />
                                </div>
                                <div className="mt-1 text-[10px] text-[#847d73]">
                                  Matched: {t.matched_terms.join(', ')}
                                </div>
                              </div>
                            ))}
                          </div>
                        ) : (
                          <p className="text-[#847d73]">No topics matched with sufficient evidence.</p>
                        )}
                      </div>
                      <div className="rounded-lg border border-[#332f29] bg-[#151412] p-2.5">
                        <div className="mb-2 flex items-center gap-1 text-[10px] uppercase tracking-wider text-[#847d73]">
                          <Hash className="h-3 w-3" /> Keywords &amp; Phrases
                        </div>
                        {selected.keywords?.length ? (
                          <div className="flex flex-wrap gap-1.5">
                            {selected.keywords.map((kw) => (
                              <span
                                key={kw.term}
                                className={`rounded border px-1.5 py-0.5 font-mono text-[10px] ${
                                  kw.is_phrase
                                    ? 'border-[#4ea876]/40 bg-[#4ea876]/10 text-[#4ea876]'
                                    : 'border-[#332f29] bg-[#1d1b18] text-[#f4f1ec]'
                                }`}
                              >
                                {kw.term} <span className="text-[#847d73]">({kw.count})</span>
                              </span>
                            ))}
                          </div>
                        ) : (
                          <p className="text-[#847d73]">No keywords extracted.</p>
                        )}
                      </div>
                    </>
                  )}

                  {activeTab === 'entities' && (
                    <div className="space-y-2">
                      {selected.ner_provider && (
                        <div className="font-mono text-[10px] text-[#4ea876]">{selected.ner_provider}</div>
                      )}
                      {(
                        [
                          { label: 'People', list: selected.entities?.people || [] },
                          { label: 'Organizations', list: selected.entities?.organizations || [] },
                          { label: 'Locations', list: selected.entities?.locations || [] },
                          { label: 'Misc / Products', list: selected.entities?.misc || [] },
                        ] as { label: string; list: string[] }[]
                      ).map((grp) => (
                        <div key={grp.label} className="rounded-lg border border-[#332f29] bg-[#151412] p-2.5">
                          <div className="mb-1.5 text-[10px] uppercase tracking-wider text-[#847d73]">
                            {grp.label} ({grp.list.length})
                          </div>
                          {grp.list.length ? (
                            <div className="flex flex-wrap gap-1">
                              {grp.list.map((name) => (
                                <span key={name} className="rounded border border-[#332f29] bg-[#1d1b18] px-1.5 py-0.5 text-[11px] text-[#f4f1ec]">
                                  {name}
                                </span>
                              ))}
                            </div>
                          ) : (
                            <span className="text-[11px] text-[#847d73]">None detected</span>
                          )}
                        </div>
                      ))}
                    </div>
                  )}

                  {activeTab === 'insights' && (
                    <div className="space-y-2.5">
                      {selected.insights?.code_and_tech?.length ? (
                        <div className="rounded-lg border border-[#332f29] bg-[#151412] p-2.5">
                          <div className="mb-1.5 text-[10px] uppercase tracking-wider text-[#847d73]">Tech / Languages / Manifests</div>
                          <div className="flex flex-wrap gap-1">
                            {selected.insights.code_and_tech.map((t) => (
                              <span key={t} className="rounded border border-[#e87a3d]/30 bg-[#e87a3d]/10 px-1.5 py-0.5 font-mono text-[10px] text-[#e87a3d]">
                                {t}
                              </span>
                            ))}
                          </div>
                        </div>
                      ) : null}
                      <div className="rounded-lg border border-[#332f29] bg-[#151412] p-2.5">
                        <div className="mb-1.5 text-[10px] uppercase tracking-wider text-[#847d73]">
                          Actionable Steps / Commands ({selected.insights?.actionable_items?.length || 0})
                        </div>
                        {selected.insights?.actionable_items?.length ? (
                          <ul className="space-y-1">
                            {selected.insights.actionable_items.map((a, idx) => (
                              <li key={idx} className="break-words font-mono text-[11px] text-[#4ea876]">• {a}</li>
                            ))}
                          </ul>
                        ) : (
                          <p className="text-[#847d73]">No actionable steps or commands detected.</p>
                        )}
                      </div>
                      {selected.insights?.questions_raised?.length ? (
                        <div className="rounded-lg border border-[#332f29] bg-[#151412] p-2.5">
                          <div className="mb-1.5 text-[10px] uppercase tracking-wider text-[#847d73]">Questions Raised</div>
                          <ul className="space-y-1">
                            {selected.insights.questions_raised.map((qItem, idx) => (
                              <li key={idx} className="break-words text-[#f4f1ec]">• {qItem}</li>
                            ))}
                          </ul>
                        </div>
                      ) : null}
                      {selected.insights?.mentioned_urls?.length ? (
                        <div className="rounded-lg border border-[#332f29] bg-[#151412] p-2.5">
                          <div className="mb-1.5 flex items-center gap-1 text-[10px] uppercase tracking-wider text-[#847d73]">
                            <Link2 className="h-3 w-3" /> Referenced URLs ({selected.insights.mentioned_urls.length})
                          </div>
                          <div className="space-y-1">
                            {selected.insights.mentioned_urls.slice(0, 15).map((u) => {
                              const href = safeHttpUrl(u);
                              if (!href) return null;
                              return (
                                <a key={href} href={href} target="_blank" rel="noopener noreferrer" className="block truncate font-mono text-[10px] text-[#e87a3d] hover:underline">
                                  {href}
                                </a>
                              );
                            })}
                          </div>
                        </div>
                      ) : null}
                    </div>
                  )}

                  {activeTab === 'signals' && (
                    <div className="divide-y divide-[#332f29]/60 rounded-lg border border-[#332f29] bg-[#151412]">
                      {(selected.signals || []).map((sig) => (
                        <div key={sig.signal} className="flex items-center justify-between gap-2 px-3 py-2 text-[11px]">
                          <div className="min-w-0">
                            <span className={`font-mono ${sig.used ? 'text-[#4ea876]' : 'text-[#847d73]'}`}>
                              {sig.signal}
                            </span>
                            {sig.note && <div className="truncate text-[10px] text-[#847d73]">{sig.note}</div>}
                          </div>
                          <span className="shrink-0 font-mono text-[10px] text-[#b9b2a7]">
                            {sig.used ? `${sig.words}w / ${sig.chars}c` : 'none'}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}

                  {activeTab === 'provenance' && (
                    <div className="space-y-2.5">
                      <div className="space-y-1 rounded-lg border border-[#332f29] bg-[#151412] p-2.5 text-[11px]">
                        <div className="flex items-center justify-between gap-2">
                          <span className="inline-flex items-center gap-1 text-[#847d73]">
                            <Clock className="h-3 w-3" /> Analyzed at
                          </span>
                          <span className="font-mono text-[#f4f1ec]">{formatTs(selected.analyzed_at)}</span>
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[#847d73]">Last checked</span>
                          <span className="font-mono text-[#f4f1ec]">{formatTs(selected.last_checked_at)}</span>
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[#847d73]">Input hash</span>
                          <span className="font-mono text-[#b9b2a7]">{selected.input_hash || '—'}</span>
                        </div>
                      </div>
                      <div className="rounded-lg border border-[#332f29] bg-[#151412] p-2.5">
                        <div className="mb-1.5 flex items-center gap-1 text-[10px] uppercase tracking-wider text-[#847d73]">
                          <FileCode2 className="h-3 w-3" /> Field Provenance
                        </div>
                        {provenanceEntries.length ? (
                          <div className="divide-y divide-[#332f29]/60">
                            {provenanceEntries.map(([field, src]) => (
                              <div key={field} className="flex items-center justify-between gap-2 py-1 text-[11px]">
                                <span className="font-mono text-[#b9b2a7]">{field}</span>
                                <span className="truncate font-mono text-[#4ea876]">{src}</span>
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
