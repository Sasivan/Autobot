import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  AudioLines,
  CheckCircle2,
  Clock,
  Cpu,
  ExternalLink,
  Film,
  Loader2,
  Mic,
  Play,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldAlert,
  Volume2,
  X,
} from 'lucide-react';
import type {
  MediaAnalysisRecord,
  MediaAnalysisStatus,
  MediaLabDiagnostics,
  MediaLabEligibleItem,
  MediaLabListResponse,
  MediaLabSummary,
} from '../types';

interface Props {
  onOpenReel: (shortcode: string) => void;
  onOpenCapture: () => void;
}

const STATUS_BADGE: Record<MediaAnalysisStatus | 'pending', string> = {
  completed: 'border-[#4ea876]/40 bg-[#4ea876]/10 text-[#4ea876]',
  partial: 'border-[#d9a043]/40 bg-[#d9a043]/10 text-[#d9a043]',
  unavailable: 'border-[#847d73]/40 bg-[#847d73]/10 text-[#b9b2a7]',
  failed: 'border-[#d45a4f]/40 bg-[#d45a4f]/10 text-[#d45a4f]',
  pending: 'border-[#5a534a] bg-[#24211d] text-[#b9b2a7]',
};

const STAGE_LABEL: Record<string, string> = {
  acquire: 'Acquire',
  ffprobe: 'FFprobe',
  extract_audio: 'Audio WAV',
  transcribe: 'Whisper ASR',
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

function formatDuration(sec: number | null | undefined): string {
  if (sec == null || !Number.isFinite(sec) || sec < 0) return '—';
  const total = Math.round(sec);
  const mins = Math.floor(total / 60);
  const rem = total % 60;
  return `${mins}:${rem.toString().padStart(2, '0')}`;
}

function formatMs(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms) || ms < 0) return '00:00';
  const totalSec = Math.floor(ms / 1000);
  const mins = Math.floor(totalSec / 60);
  const rem = totalSec % 60;
  return `${mins.toString().padStart(2, '0')}:${rem.toString().padStart(2, '0')}`;
}

function formatBytes(bytes: number | null | undefined): string {
  if (bytes == null || bytes < 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatSourceTitle(item: {
  capture_title?: string | null;
  capture_original_filename?: string | null;
  original_input?: string | null;
  platform?: string | null;
  source_id?: number;
}): string {
  if (item.capture_title?.trim()) return item.capture_title.trim();
  if (item.capture_original_filename?.trim()) return item.capture_original_filename.trim();
  if (item.original_input?.trim()) return item.original_input.trim();
  return `${item.platform || 'source'} #${item.source_id || ''}`.trim();
}

export const MediaLabView: React.FC<Props> = ({ onOpenReel, onOpenCapture }) => {
  const [items, setItems] = useState<MediaAnalysisRecord[]>([]);
  const [eligible, setEligible] = useState<MediaLabEligibleItem[]>([]);
  const [diagnostics, setDiagnostics] = useState<MediaLabDiagnostics | null>(null);
  const [summary, setSummary] = useState<MediaLabSummary>({
    total_rows: 0,
    eligible_total: 0,
    pending_eligible: 0,
    completed_count: 0,
    partial_count: 0,
    unavailable_count: 0,
    failed_count: 0,
    transcribed_count: 0,
    with_audio_count: 0,
    preserved_count: 0,
  });
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [runningBatch, setRunningBatch] = useState(false);
  const [runningSourceId, setRunningSourceId] = useState<number | null>(null);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'warn' | 'error'; text: string } | null>(null);

  // Filters
  const [q, setQ] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [methodFilter, setMethodFilter] = useState('');

  // Inspector
  const [selected, setSelected] = useState<MediaAnalysisRecord | null>(null);

  const loadAll = useCallback(async (silent = false, refreshDiag = false) => {
    if (!silent) setLoading(true);
    setLoadError('');
    try {
      const params = new URLSearchParams();
      if (q.trim()) params.set('q', q.trim());
      if (statusFilter) params.set('status', statusFilter);
      if (methodFilter) params.set('acquisition_method', methodFilter);
      if (refreshDiag) params.set('refresh', 'true');

      const [listRes, eligRes] = await Promise.all([
        fetch(`/api/media-lab?${params.toString()}`),
        fetch('/api/media-lab/eligible'),
      ]);

      if (!listRes.ok) {
        const errData = await listRes.json().catch(() => ({}));
        setLoadError(errData.error || `Failed to load Media Lab (HTTP ${listRes.status}).`);
        return;
      }

      const data = (await listRes.json()) as MediaLabListResponse;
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
      setLoadError(`Could not reach Media Lab API: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      if (!silent) setLoading(false);
    }
  }, [q, statusFilter, methodFilter]);

  useEffect(() => {
    void loadAll(false, false);
  }, [loadAll]);

  const handleProcessPending = useCallback(async () => {
    if (runningBatch) return;
    setRunningBatch(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/media-lab/process-pending', {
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
      const unavailable = Number(data.unavailable || 0);
      const failed = Number(data.failed || 0);
      setFeedback({
        kind: failed > 0 || unavailable > 0 ? 'warn' : 'ok',
        text: `Processed ${scanned} pending source(s): ${completed} completed, ${partial} partial, ${unavailable} unavailable, ${failed} failed.`,
      });
      await loadAll(true, false);
    } catch (err) {
      setFeedback({ kind: 'error', text: `Batch request failed: ${err instanceof Error ? err.message : String(err)}` });
    } finally {
      setRunningBatch(false);
    }
  }, [runningBatch, loadAll]);

  const handleProcessOne = useCallback(async (sourceId: number, force = false) => {
    if (runningSourceId !== null || runningBatch) return;
    setRunningSourceId(sourceId);
    setFeedback(null);
    try {
      const res = await fetch(`/api/media-lab/${sourceId}/process`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ force }),
      });
      const data = await res.json();
      if (!res.ok) {
        setFeedback({ kind: 'error', text: data.error || `Media processing failed (HTTP ${res.status}).` });
        return;
      }
      const rec = data.item as MediaAnalysisRecord | undefined;
      if (rec) {
        setSelected(rec);
        const note = rec.preserved_previous
          ? ` (refresh failed, preserved previous data: ${rec.last_error || 'error'})`
          : rec.last_error
            ? ` — ${rec.last_error}`
            : '';
        setFeedback({
          kind: rec.status === 'completed' ? 'ok' : rec.status === 'partial' || rec.status === 'unavailable' ? 'warn' : 'error',
          text: `Source #${sourceId}: ${rec.status} (${rec.asr_status.replace(/_/g, ' ')})${note}`,
        });
      }
      await loadAll(true, false);
    } catch (err) {
      setFeedback({ kind: 'error', text: `Request failed: ${err instanceof Error ? err.message : String(err)}` });
    } finally {
      setRunningSourceId(null);
    }
  }, [runningSourceId, runningBatch, loadAll]);

  return (
    <div className="mx-auto max-w-6xl px-4 py-6">
      {/* Header / Scope Banner */}
      <section className="mb-5 rounded-2xl border border-[#332f29] bg-[#1d1b18] p-4 sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <AudioLines className="h-4 w-4 shrink-0 text-[#e87a3d]" />
              <h1 className="text-base font-semibold text-[#f4f1ec]">
                Stage 1D: Media Lab (Video &amp; Audio Intelligence)
              </h1>
            </div>
            <p className="mt-1 max-w-3xl text-xs leading-relaxed text-[#b9b2a7]">
              Runs accessible media acquisition (local uploads, existing library media, direct HTTP streams, or{' '}
              <span className="font-mono text-[#f4f1ec]">./bin/yt-dlp</span>),{' '}
              <span className="font-mono text-[#f4f1ec]">ffprobe</span> stream inspection,{' '}
              <span className="font-mono text-[#f4f1ec]">ffmpeg</span> 16 kHz mono WAV extraction, and local timestamped transcription using{' '}
              <span className="font-mono text-[#f4f1ec]">Xenova/whisper-tiny</span> (zero paid APIs). Frame sampling and OCR are deferred to Stage 1E.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={runningBatch || summary.pending_eligible === 0}
              onClick={() => void handleProcessPending()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#e87a3d] px-3 py-1.5 text-xs font-semibold text-[#151412] transition hover:bg-[#f08b53] disabled:cursor-not-allowed disabled:opacity-50"
            >
              {runningBatch ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
              Process pending ({summary.pending_eligible})
            </button>
            <button
              type="button"
              onClick={() => void loadAll(false, true)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#332f29] bg-[#151412] px-3 py-1.5 text-xs font-medium text-[#b9b2a7] hover:border-[#e87a3d]/60 hover:text-[#f4f1ec]"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              Reload
            </button>
            <button
              type="button"
              onClick={onOpenCapture}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#332f29] bg-[#151412] px-3 py-1.5 text-xs font-medium text-[#b9b2a7] hover:border-[#e87a3d]/60 hover:text-[#f4f1ec]"
            >
              Upload Media
            </button>
          </div>
        </div>

        {/* Local Tool Status Bar */}
        {diagnostics && (
          <div className="mt-4 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
            <div className="min-w-0 rounded-xl border border-[#332f29] bg-[#151412] p-2.5 text-[11px]">
              <div className="flex items-center justify-between gap-2 font-medium text-[#f4f1ec]">
                <span className="inline-flex items-center gap-1.5">
                  <Film className="h-3.5 w-3.5 text-[#847d73]" />
                  FFmpeg
                </span>
                <span className={diagnostics.ffmpeg.available ? 'text-[#4ea876]' : 'text-[#d45a4f]'}>
                  {diagnostics.ffmpeg.available ? 'Ready' : 'Missing'}
                </span>
              </div>
              <div className="mt-1 truncate font-mono text-[10px] text-[#847d73]">
                {diagnostics.ffmpeg.version || 'Not available'}
              </div>
            </div>

            <div className="min-w-0 rounded-xl border border-[#332f29] bg-[#151412] p-2.5 text-[11px]">
              <div className="flex items-center justify-between gap-2 font-medium text-[#f4f1ec]">
                <span className="inline-flex items-center gap-1.5">
                  <Cpu className="h-3.5 w-3.5 text-[#847d73]" />
                  FFprobe
                </span>
                <span className={diagnostics.ffprobe.available ? 'text-[#4ea876]' : 'text-[#d45a4f]'}>
                  {diagnostics.ffprobe.available ? 'Ready' : 'Missing'}
                </span>
              </div>
              <div className="mt-1 truncate font-mono text-[10px] text-[#847d73]">
                {diagnostics.ffprobe.version || 'Not available'}
              </div>
            </div>

            <div className="min-w-0 rounded-xl border border-[#332f29] bg-[#151412] p-2.5 text-[11px]">
              <div className="flex items-center justify-between gap-2 font-medium text-[#f4f1ec]">
                <span className="inline-flex items-center gap-1.5">
                  <Volume2 className="h-3.5 w-3.5 text-[#847d73]" />
                  yt-dlp
                </span>
                <span className={diagnostics.yt_dlp.available ? 'text-[#4ea876]' : 'text-[#d9a043]'}>
                  {diagnostics.yt_dlp.available ? 'Ready' : 'Unavailable'}
                </span>
              </div>
              <div className="mt-1 truncate font-mono text-[10px] text-[#847d73]">
                {diagnostics.yt_dlp.version
                  ? `${diagnostics.yt_dlp.version} (${diagnostics.yt_dlp.path || 'PATH'})`
                  : 'Local uploads still work'}
              </div>
            </div>

            <div className="min-w-0 rounded-xl border border-[#332f29] bg-[#151412] p-2.5 text-[11px]">
              <div className="flex items-center justify-between gap-2 font-medium text-[#f4f1ec]">
                <span className="inline-flex items-center gap-1.5">
                  <Mic className="h-3.5 w-3.5 text-[#847d73]" />
                  Whisper Local
                </span>
                <span className={diagnostics.whisper.cached ? 'text-[#4ea876]' : 'text-[#d9a043]'}>
                  {diagnostics.whisper.cached ? 'Cached' : 'Will download'}
                </span>
              </div>
              <div className="mt-1 truncate font-mono text-[10px] text-[#847d73]">
                {diagnostics.whisper.model} (q8 ONNX)
              </div>
            </div>
          </div>
        )}

        {/* Live SQLite Counters */}
        <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
          {[
            { label: 'Completed', value: summary.completed_count, color: 'text-[#4ea876]' },
            { label: 'Partial', value: summary.partial_count, color: 'text-[#d9a043]' },
            { label: 'Pending eligible', value: summary.pending_eligible, color: 'text-[#e87a3d]' },
            { label: 'Unavailable', value: summary.unavailable_count, color: 'text-[#b9b2a7]' },
            { label: 'Failed', value: summary.failed_count, color: 'text-[#d45a4f]' },
            { label: 'Transcribed', value: summary.transcribed_count, color: 'text-[#f4f1ec]' },
          ].map((stat) => (
            <div key={stat.label} className="rounded-xl border border-[#332f29] bg-[#151412] px-3 py-2">
              <div className="text-[10px] uppercase tracking-wider text-[#847d73]">{stat.label}</div>
              <div className={`mt-0.5 font-mono text-lg font-semibold ${stat.color}`}>{stat.value}</div>
            </div>
          ))}
        </div>

        {feedback && (
          <div
            className={`mt-3 flex items-start gap-2 rounded-xl border px-3 py-2 text-xs ${
              feedback.kind === 'ok'
                ? 'border-[#4ea876]/40 bg-[#4ea876]/10 text-[#f4f1ec]'
                : feedback.kind === 'warn'
                  ? 'border-[#d9a043]/40 bg-[#d9a043]/10 text-[#f4f1ec]'
                  : 'border-[#d45a4f]/40 bg-[#d45a4f]/10 text-[#f4f1ec]'
            }`}
          >
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span className="min-w-0 break-words">{feedback.text}</span>
          </div>
        )}

        {loadError && (
          <div className="mt-3 flex items-start gap-2 rounded-xl border border-[#d45a4f]/40 bg-[#d45a4f]/10 px-3 py-2 text-xs text-[#f4f1ec]">
            <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#d45a4f]" />
            <span className="min-w-0 break-words">{loadError}</span>
          </div>
        )}
      </section>

      {/* Eligible Video/Audio Sources Queue */}
      <section className="mb-5 rounded-2xl border border-[#332f29] bg-[#1d1b18] p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-xs font-semibold uppercase tracking-wider text-[#f4f1ec]">
              Eligible Video &amp; Audio Sources ({eligible.length})
            </h2>
            <p className="mt-0.5 text-[11px] text-[#847d73]">
              Sources classified as <span className="font-mono text-[#b9b2a7]">video</span> or{' '}
              <span className="font-mono text-[#b9b2a7]">audio</span> in Stage 1B. Upload local MP4/WAV/M4A/MP3 files in Capture to test offline media immediately.
            </p>
          </div>
        </div>

        {eligible.length === 0 ? (
          <div className="rounded-xl border border-dashed border-[#332f29] bg-[#151412] p-4 text-center text-xs text-[#847d73]">
            No eligible video or audio sources found yet. Capture a video/audio file or URL and classify it in Sources first.
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
            {eligible.map((entry) => {
              const s = entry.source;
              const busy = runningSourceId === s.id || runningBatch;
              return (
                <div
                  key={s.id}
                  className="flex min-w-0 items-center justify-between gap-3 rounded-xl border border-[#332f29] bg-[#151412] p-3"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-mono text-[10px] text-[#847d73]">#{s.id}</span>
                      <span className="rounded border border-[#332f29] bg-[#1d1b18] px-1.5 py-0.5 font-mono text-[10px] text-[#b9b2a7]">
                        {s.platform}
                      </span>
                      <span className="rounded border border-[#332f29] bg-[#1d1b18] px-1.5 py-0.5 font-mono text-[10px] text-[#b9b2a7]">
                        {s.source_type}
                      </span>
                      <span className={`rounded border px-1.5 py-0.5 font-mono text-[10px] ${STATUS_BADGE[entry.status]}`}>
                        {entry.status}
                      </span>
                    </div>
                    <div className="mt-1 truncate text-xs font-medium text-[#f4f1ec]">
                      {formatSourceTitle({
                        capture_title: s.capture_title,
                        capture_original_filename: s.capture_original_filename,
                        original_input: s.original_input,
                        platform: s.platform,
                        source_id: s.id,
                      })}
                    </div>
                    {entry.last_error && (
                      <div className="mt-0.5 truncate text-[10px] text-[#d9a043]">{entry.last_error}</div>
                    )}
                  </div>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleProcessOne(s.id, entry.status !== 'pending')}
                    className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-[#332f29] bg-[#1d1b18] px-2.5 py-1.5 text-[11px] font-medium text-[#f4f1ec] transition hover:border-[#e87a3d] hover:text-[#e87a3d] disabled:opacity-50"
                  >
                    {runningSourceId === s.id ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : entry.status === 'pending' ? (
                      <Play className="h-3 w-3" />
                    ) : (
                      <RotateCcw className="h-3 w-3" />
                    )}
                    {entry.status === 'pending' ? 'Run Pipeline' : 'Re-run'}
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Filters */}
      <section className="mb-4 flex flex-col gap-2 sm:flex-row sm:items-center">
        <div className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#847d73]" />
          <input
            type="text"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search transcripts, filenames, platforms, or URLs..."
            className="w-full rounded-xl border border-[#332f29] bg-[#1d1b18] py-2 pl-9 pr-3 text-xs text-[#f4f1ec] placeholder-[#847d73] focus:border-[#e87a3d] focus:outline-none"
          />
        </div>
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          aria-label="Filter by status"
          className="rounded-xl border border-[#332f29] bg-[#1d1b18] px-3 py-2 text-xs text-[#f4f1ec] focus:border-[#e87a3d] focus:outline-none"
        >
          <option value="">All statuses</option>
          <option value="completed">completed</option>
          <option value="partial">partial</option>
          <option value="unavailable">unavailable</option>
          <option value="failed">failed</option>
        </select>
        <select
          value={methodFilter}
          onChange={(e) => setMethodFilter(e.target.value)}
          aria-label="Filter by acquisition method"
          className="rounded-xl border border-[#332f29] bg-[#1d1b18] px-3 py-2 text-xs text-[#f4f1ec] focus:border-[#e87a3d] focus:outline-none"
        >
          <option value="">All methods</option>
          <option value="local_capture_file">local_capture_file</option>
          <option value="existing_reel_media">existing_reel_media</option>
          <option value="direct_http">direct_http</option>
          <option value="yt_dlp">yt_dlp</option>
        </select>
      </section>

      {/* Records + Sticky Inspector */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-5">
        <div className="min-w-0 lg:col-span-3">
          {loading && items.length === 0 ? (
            <div className="flex items-center justify-center gap-2 rounded-2xl border border-[#332f29] bg-[#1d1b18] p-10 text-xs text-[#847d73]">
              <Loader2 className="h-4 w-4 animate-spin" />
              Loading media analysis records...
            </div>
          ) : items.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-[#332f29] bg-[#1d1b18] p-10 text-center">
              <AudioLines className="mx-auto mb-2 h-6 w-6 text-[#847d73]" />
              <p className="text-xs font-medium text-[#f4f1ec]">No processed media records yet</p>
              <p className="mt-1 text-[11px] text-[#847d73]">
                Run the pipeline on an eligible source above or upload a video/audio file in Capture.
              </p>
            </div>
          ) : (
            <div className="space-y-2.5">
              {items.map((item) => {
                const isSelected = selected?.source_id === item.source_id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setSelected(item)}
                    className={`w-full min-w-0 rounded-2xl border p-3.5 text-left transition ${
                      isSelected
                        ? 'border-[#e87a3d] bg-[#24201b]'
                        : 'border-[#332f29] bg-[#1d1b18] hover:border-[#5a534a]'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className={`rounded border px-1.5 py-0.5 font-mono text-[10px] ${STATUS_BADGE[item.status]}`}>
                          {item.status}
                        </span>
                        <span className="rounded border border-[#332f29] bg-[#151412] px-1.5 py-0.5 font-mono text-[10px] text-[#b9b2a7]">
                          #{item.source_id} · {item.platform || 'unknown'}
                        </span>
                        {item.acquisition_method && (
                          <span className="rounded border border-[#332f29] bg-[#151412] px-1.5 py-0.5 font-mono text-[10px] text-[#847d73]">
                            {item.acquisition_method}
                          </span>
                        )}
                        {item.preserved_previous && (
                          <span className="rounded border border-[#d9a043]/40 bg-[#d9a043]/10 px-1.5 py-0.5 font-mono text-[10px] text-[#d9a043]">
                            preserved
                          </span>
                        )}
                      </div>
                      <span className="inline-flex items-center gap-1 font-mono text-[10px] text-[#847d73]">
                        <Clock className="h-3 w-3" />
                        {formatDuration(item.duration_seconds)}
                      </span>
                    </div>

                    <div className="mt-2 truncate text-sm font-medium text-[#f4f1ec]">
                      {formatSourceTitle(item)}
                    </div>

                    <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[#847d73]">
                      <span>ASR: <span className="text-[#b9b2a7]">{item.asr_status.replace(/_/g, ' ')}</span></span>
                      {item.probe?.format_name && (
                        <span>Format: <span className="font-mono text-[#b9b2a7]">{item.probe.format_name}</span></span>
                      )}
                      {item.width && item.height && (
                        <span className="font-mono text-[#b9b2a7]">{item.width}×{item.height}</span>
                      )}
                      {item.audio_rel_path && (
                        <span className="text-[#4ea876]">WAV ready</span>
                      )}
                    </div>

                    {item.transcript ? (
                      <p className="mt-2 line-clamp-2 text-xs text-[#b9b2a7]">{item.transcript}</p>
                    ) : item.last_error ? (
                      <p className="mt-2 line-clamp-2 text-xs text-[#d9a043]">{item.last_error}</p>
                    ) : null}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Sticky Inspector Panel */}
        <aside className="min-w-0 lg:col-span-2">
          <div className="lg:sticky lg:top-20 rounded-2xl border border-[#332f29] bg-[#1d1b18] p-4">
            {!selected ? (
              <div className="py-10 text-center text-xs text-[#847d73]">
                Select a media analysis record to inspect FFprobe metadata, extracted WAV audio, pipeline stage log, and timestamped transcript.
              </div>
            ) : (
              <div className="space-y-4">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className={`rounded border px-1.5 py-0.5 font-mono text-[10px] ${STATUS_BADGE[selected.status]}`}>
                        {selected.status}
                      </span>
                      <span className="font-mono text-[10px] text-[#847d73]">
                        source #{selected.source_id} · attempts {selected.attempt_count}
                      </span>
                    </div>
                    <h3 className="mt-1.5 break-words text-sm font-semibold text-[#f4f1ec]">
                      {formatSourceTitle(selected)}
                    </h3>
                  </div>
                  <button
                    type="button"
                    onClick={() => setSelected(null)}
                    aria-label="Close inspector"
                    className="shrink-0 rounded p-1 text-[#847d73] hover:text-[#f4f1ec]"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>

                {/* Actions */}
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={runningSourceId === selected.source_id || runningBatch}
                    onClick={() => void handleProcessOne(selected.source_id, true)}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[#e87a3d] px-3 py-1.5 text-xs font-semibold text-[#151412] hover:bg-[#f08b53] disabled:opacity-50"
                  >
                    {runningSourceId === selected.source_id ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <RotateCcw className="h-3.5 w-3.5" />
                    )}
                    Re-run pipeline
                  </button>
                  {selected.linked_shortcode && (
                    <button
                      type="button"
                      onClick={() => onOpenReel(selected.linked_shortcode!)}
                      className="inline-flex items-center gap-1 rounded-lg border border-[#332f29] bg-[#151412] px-2.5 py-1.5 text-xs text-[#b9b2a7] hover:border-[#e87a3d]/60 hover:text-[#f4f1ec]"
                    >
                      Open Reel
                      <ExternalLink className="h-3 w-3" />
                    </button>
                  )}
                </div>

                {selected.last_error && (
                  <div className="rounded-xl border border-[#d9a043]/40 bg-[#d9a043]/10 p-2.5 text-[11px] text-[#f4f1ec]">
                    <div className="font-semibold text-[#d9a043]">
                      {selected.preserved_previous ? 'Refresh failed (previous data preserved)' : 'Pipeline notice'}
                    </div>
                    <p className="mt-1 break-words text-[#e6dfd5]">{selected.last_error}</p>
                  </div>
                )}

                {/* Stage Checklist */}
                <div>
                  <h4 className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-[#847d73]">
                    Pipeline Stages ({selected.processing_ms} ms)
                  </h4>
                  <div className="space-y-1.5">
                    {selected.stage_log.map((step, idx) => (
                      <div
                        key={`${step.stage}-${idx}`}
                        className="rounded-lg border border-[#332f29] bg-[#151412] px-2.5 py-2 text-[11px]"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="inline-flex items-center gap-1.5 font-medium text-[#f4f1ec]">
                            {step.status === 'ok' ? (
                              <CheckCircle2 className="h-3.5 w-3.5 text-[#4ea876]" />
                            ) : step.status === 'failed' ? (
                              <ShieldAlert className="h-3.5 w-3.5 text-[#d45a4f]" />
                            ) : (
                              <AlertCircle className="h-3.5 w-3.5 text-[#d9a043]" />
                            )}
                            {STAGE_LABEL[step.stage] || step.stage}
                          </span>
                          <span className="font-mono text-[10px] text-[#847d73]">
                            {step.status} · {step.duration_ms}ms
                          </span>
                        </div>
                        <p className="mt-1 break-words text-[10px] text-[#b9b2a7]">{step.detail}</p>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Extracted WAV Audio Player */}
                {selected.audio_rel_path && (
                  <div>
                    <h4 className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-[#847d73]">
                      Extracted Audio (16 kHz Mono WAV · {formatBytes(selected.audio_size_bytes)})
                    </h4>
                    <audio
                      controls
                      preload="metadata"
                      src={`/api/media-lab/${selected.source_id}/audio?v=${selected.last_checked_at}`}
                      className="w-full"
                    />
                  </div>
                )}

                {/* Timestamped Transcript */}
                <div>
                  <div className="mb-1.5 flex items-center justify-between gap-2">
                    <h4 className="text-[11px] font-semibold uppercase tracking-wider text-[#847d73]">
                      Transcript ({selected.asr_model || 'none'})
                    </h4>
                    <span className="font-mono text-[10px] text-[#b9b2a7]">
                      {selected.asr_status.replace(/_/g, ' ')}
                    </span>
                  </div>
                  {selected.segments.length > 0 ? (
                    <div className="max-h-56 space-y-1.5 overflow-y-auto rounded-xl border border-[#332f29] bg-[#151412] p-2.5">
                      {selected.segments.map((seg, i) => (
                        <div key={i} className="flex gap-2 text-xs">
                          <span className="shrink-0 font-mono text-[10px] text-[#e87a3d]">
                            [{formatMs(seg[0])}→{formatMs(seg[1])}]
                          </span>
                          <span className="min-w-0 break-words text-[#f4f1ec]">{seg[2]}</span>
                        </div>
                      ))}
                    </div>
                  ) : selected.transcript ? (
                    <div className="rounded-xl border border-[#332f29] bg-[#151412] p-2.5 text-xs text-[#f4f1ec]">
                      {selected.transcript}
                    </div>
                  ) : (
                    <div className="rounded-xl border border-dashed border-[#332f29] bg-[#151412] p-3 text-[11px] text-[#847d73]">
                      {selected.asr_status === 'no_speech_detected'
                        ? 'Whisper ran locally and detected no spoken words (silence or tone-only audio).'
                        : selected.asr_status === 'no_audio_track'
                          ? 'This media file has no audio track to transcribe.'
                          : 'No transcript available for this source yet.'}
                    </div>
                  )}
                </div>

                {/* FFprobe Specs */}
                {selected.probe && (
                  <div>
                    <h4 className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-[#847d73]">
                      FFprobe Technical Specs
                    </h4>
                    <dl className="grid grid-cols-2 gap-x-3 gap-y-1.5 rounded-xl border border-[#332f29] bg-[#151412] p-3 text-[11px]">
                      <div>
                        <dt className="text-[#847d73]">Format</dt>
                        <dd className="break-words font-mono text-[#f4f1ec]">{selected.probe.format_name || '—'}</dd>
                      </div>
                      <div>
                        <dt className="text-[#847d73]">Duration</dt>
                        <dd className="font-mono text-[#f4f1ec]">
                          {selected.probe.duration_seconds != null ? `${selected.probe.duration_seconds.toFixed(2)}s` : '—'}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-[#847d73]">Video stream</dt>
                        <dd className="font-mono text-[#f4f1ec]">
                          {selected.probe.has_video
                            ? `${selected.probe.video_codec || '?'} ${selected.probe.width || '?'}×${selected.probe.height || '?'}${selected.probe.fps ? ` @ ${selected.probe.fps}fps` : ''}`
                            : 'none'}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-[#847d73]">Audio stream</dt>
                        <dd className="font-mono text-[#f4f1ec]">
                          {selected.probe.has_audio
                            ? `${selected.probe.audio_codec || '?'} ${selected.probe.sample_rate || '?'}Hz ${selected.probe.channels || '?'}ch`
                            : 'none'}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-[#847d73]">Media size</dt>
                        <dd className="font-mono text-[#f4f1ec]">{formatBytes(selected.media_size_bytes)}</dd>
                      </div>
                      <div>
                        <dt className="text-[#847d73]">Bitrate</dt>
                        <dd className="font-mono text-[#f4f1ec]">
                          {selected.probe.bit_rate ? `${Math.round(selected.probe.bit_rate / 1000)} kbps` : '—'}
                        </dd>
                      </div>
                    </dl>
                  </div>
                )}

                <div className="text-[10px] text-[#847d73]">
                  Last checked: {formatTs(selected.last_checked_at)}
                  {selected.processed_at ? ` · Last processed: ${formatTs(selected.processed_at)}` : ''}
                </div>
              </div>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
};
