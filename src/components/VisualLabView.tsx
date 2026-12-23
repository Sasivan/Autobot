import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  Cpu,
  ExternalLink,
  Eye,
  Film,
  Image as ImageIcon,
  Layers,
  Loader2,
  Play,
  RefreshCw,
  RotateCcw,
  ScanText,
  Search,
  ShieldAlert,
  X,
} from 'lucide-react';
import type {
  VisualAnalysisRecord,
  VisualAnalysisStatus,
  VisualFrameRecord,
  VisualLabDiagnostics,
  VisualLabEligibleItem,
  VisualLabListResponse,
  VisualLabSummary,
} from '../types';

interface Props {
  onOpenReel: (shortcode: string) => void;
  onOpenCapture: () => void;
}

const STATUS_BADGE: Record<VisualAnalysisStatus | 'pending', string> = {
  completed: 'border-[#4ea876]/40 bg-[#4ea876]/10 text-[#4ea876]',
  partial: 'border-[#d9a043]/40 bg-[#d9a043]/10 text-[#d9a043]',
  unavailable: 'border-[#847d73]/40 bg-[#847d73]/10 text-[#b9b2a7]',
  failed: 'border-[#d45a4f]/40 bg-[#d45a4f]/10 text-[#d45a4f]',
  pending: 'border-[#5a534a] bg-[#24211d] text-[#b9b2a7]',
};

const STAGE_LABEL: Record<string, string> = {
  acquire: 'Acquire Video/Image',
  sample_frames: 'Sample Frames',
  analyze_frames: 'Analyze & Deduplicate',
  ocr: 'Local OCR',
};

const FRAME_KIND_LABEL: Record<string, string> = {
  blank_or_solid: 'Blank / solid',
  text_heavy: 'Text heavy',
  text_overlay: 'Text overlay',
  visual_scene: 'Visual scene',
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
  if (ms == null || !Number.isFinite(ms) || ms < 0) return '00:00';
  const totalSec = Math.floor(ms / 1000);
  const mins = Math.floor(totalSec / 60);
  const rem = totalSec % 60;
  return `${mins.toString().padStart(2, '0')}:${rem.toString().padStart(2, '0')}`;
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

export const VisualLabView: React.FC<Props> = ({ onOpenReel, onOpenCapture }) => {
  const [items, setItems] = useState<VisualAnalysisRecord[]>([]);
  const [eligible, setEligible] = useState<VisualLabEligibleItem[]>([]);
  const [diagnostics, setDiagnostics] = useState<VisualLabDiagnostics | null>(null);
  const [summary, setSummary] = useState<VisualLabSummary>({
    total_rows: 0,
    eligible_total: 0,
    pending_eligible: 0,
    completed_count: 0,
    partial_count: 0,
    unavailable_count: 0,
    failed_count: 0,
    total_kept_frames: 0,
    total_dedup_dropped: 0,
    with_ocr_count: 0,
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
  const [selected, setSelected] = useState<VisualAnalysisRecord | null>(null);
  const [activeFrameIdx, setActiveFrameIdx] = useState<number>(0);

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
        fetch(`/api/visual-lab?${params.toString()}`),
        fetch('/api/visual-lab/eligible'),
      ]);

      if (!listRes.ok) {
        const errData = await listRes.json().catch(() => ({}));
        setLoadError(errData.error || `Failed to load Visual Lab (HTTP ${listRes.status}).`);
        return;
      }

      const data = (await listRes.json()) as VisualLabListResponse;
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
      setLoadError(`Could not reach Visual Lab API: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      if (!silent) setLoading(false);
    }
  }, [q, statusFilter, methodFilter]);

  useEffect(() => {
    void loadAll(false, false);
  }, [loadAll]);

  const selectRecord = useCallback((rec: VisualAnalysisRecord) => {
    setSelected(rec);
    setActiveFrameIdx(0);
  }, []);

  const handleProcessPending = useCallback(async () => {
    if (runningBatch) return;
    setRunningBatch(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/visual-lab/process-pending', {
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
      const res = await fetch(`/api/visual-lab/${sourceId}/process`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ force }),
      });
      const data = await res.json();
      if (!res.ok) {
        setFeedback({ kind: 'error', text: data.error || `Visual processing failed (HTTP ${res.status}).` });
        return;
      }
      const rec = data.item as VisualAnalysisRecord | undefined;
      if (rec) {
        setSelected(rec);
        setActiveFrameIdx(0);
        const note = rec.preserved_previous
          ? ` (refresh failed, preserved previous frames: ${rec.last_error || 'error'})`
          : rec.last_error
            ? ` — ${rec.last_error}`
            : '';
        setFeedback({
          kind: rec.status === 'completed' ? 'ok' : rec.status === 'partial' || rec.status === 'unavailable' ? 'warn' : 'error',
          text: `Source #${sourceId}: ${rec.status} (${rec.kept_frames_count} frame(s), ${rec.dedup_dropped_count} dedup dropped)${note}`,
        });
      }
      await loadAll(true, false);
    } catch (err) {
      setFeedback({ kind: 'error', text: `Request failed: ${err instanceof Error ? err.message : String(err)}` });
    } finally {
      setRunningSourceId(null);
    }
  }, [runningSourceId, runningBatch, loadAll]);

  const activeFrame: VisualFrameRecord | null =
    selected && selected.frames.length > 0
      ? selected.frames[Math.min(activeFrameIdx, selected.frames.length - 1)]
      : null;

  return (
    <div className="mx-auto max-w-6xl px-4 py-6">
      {/* Header / Scope Banner */}
      <section className="mb-5 rounded-2xl border border-[#332f29] bg-[#1d1b18] p-4 sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <Eye className="h-4 w-4 shrink-0 text-[#e87a3d]" />
              <h1 className="text-base font-semibold text-[#f4f1ec]">
                Stage 1E: Visual Lab (Frame-by-Frame Intelligence &amp; OCR)
              </h1>
            </div>
            <p className="mt-1 max-w-3xl text-xs leading-relaxed text-[#b9b2a7]">
              Runs intelligent frame sampling (scene-change detection + uniform interval coverage + perceptual duplicate dropping via{' '}
              <span className="font-mono text-[#f4f1ec]">ffmpeg</span>), pixel image analysis (brightness, contrast, sharpness, dominant palette, blank check), and local{' '}
              <span className="font-mono text-[#f4f1ec]">tesseract.js</span> OCR (zero paid APIs). Stage 1F is not started.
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
              Upload Video/Image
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
                  FFmpeg Sampling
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
                  <Layers className="h-3.5 w-3.5 text-[#847d73]" />
                  yt-dlp Video
                </span>
                <span className={diagnostics.yt_dlp.available ? 'text-[#4ea876]' : 'text-[#d9a043]'}>
                  {diagnostics.yt_dlp.available ? 'Ready' : 'Unavailable'}
                </span>
              </div>
              <div className="mt-1 truncate font-mono text-[10px] text-[#847d73]">
                {diagnostics.yt_dlp.version || 'Local uploads still work'}
              </div>
            </div>

            <div className="min-w-0 rounded-xl border border-[#332f29] bg-[#151412] p-2.5 text-[11px]">
              <div className="flex items-center justify-between gap-2 font-medium text-[#f4f1ec]">
                <span className="inline-flex items-center gap-1.5">
                  <ScanText className="h-3.5 w-3.5 text-[#847d73]" />
                  Tesseract OCR
                </span>
                <span className={diagnostics.tesseract.available && diagnostics.tesseract.lang_cached ? 'text-[#4ea876]' : 'text-[#d9a043]'}>
                  {diagnostics.tesseract.lang_cached ? 'Cached' : 'Will download'}
                </span>
              </div>
              <div className="mt-1 truncate font-mono text-[10px] text-[#847d73]">
                v{diagnostics.tesseract.version || '?'} · eng.traineddata
              </div>
            </div>
          </div>
        )}

        {/* Live SQLite Counters */}
        <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
          {[
            { label: 'Completed', value: summary.completed_count, color: 'text-[#4ea876]' },
            { label: 'Pending eligible', value: summary.pending_eligible, color: 'text-[#e87a3d]' },
            { label: 'Frames kept', value: summary.total_kept_frames, color: 'text-[#f4f1ec]' },
            { label: 'Dedup dropped', value: summary.total_dedup_dropped, color: 'text-[#b9b2a7]' },
            { label: 'With OCR text', value: summary.with_ocr_count, color: 'text-[#4ea876]' },
            { label: 'Unavailable/Fail', value: summary.unavailable_count + summary.failed_count, color: 'text-[#d45a4f]' },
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

      {/* Eligible Video/Image Sources Queue */}
      <section className="mb-5 rounded-2xl border border-[#332f29] bg-[#1d1b18] p-4">
        <div className="mb-3">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-[#f4f1ec]">
            Eligible Video &amp; Image Sources ({eligible.length})
          </h2>
          <p className="mt-0.5 text-[11px] text-[#847d73]">
            Sources classified as <span className="font-mono text-[#b9b2a7]">video</span> or{' '}
            <span className="font-mono text-[#b9b2a7]">image</span> in Stage 1B. Upload MP4/WebM/PNG/JPG files in Capture for instant local frame analysis and OCR.
          </p>
        </div>

        {eligible.length === 0 ? (
          <div className="rounded-xl border border-dashed border-[#332f29] bg-[#151412] p-4 text-center text-xs text-[#847d73]">
            No eligible video or image sources found yet.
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
                      {entry.kept_frames_count > 0 && (
                        <span className="font-mono text-[10px] text-[#847d73]">
                          {entry.kept_frames_count}f
                        </span>
                      )}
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
                    {entry.status === 'pending' ? 'Run Visual' : 'Re-run'}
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
            placeholder="Search OCR text, filenames, platforms, or URLs..."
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
          <option value="yt_dlp_video">yt_dlp_video</option>
          <option value="yt_dlp_cached">yt_dlp_cached</option>
        </select>
      </section>

      {/* Records + Sticky Frame Inspector */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-5">
        <div className="min-w-0 lg:col-span-3">
          {loading && items.length === 0 ? (
            <div className="flex items-center justify-center gap-2 rounded-2xl border border-[#332f29] bg-[#1d1b18] p-10 text-xs text-[#847d73]">
              <Loader2 className="h-4 w-4 animate-spin" />
              Loading visual analysis records...
            </div>
          ) : items.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-[#332f29] bg-[#1d1b18] p-10 text-center">
              <ImageIcon className="mx-auto mb-2 h-6 w-6 text-[#847d73]" />
              <p className="text-xs font-medium text-[#f4f1ec]">No visual analysis records yet</p>
              <p className="mt-1 text-[11px] text-[#847d73]">
                Run visual sampling &amp; OCR on an eligible source above or upload a video/image in Capture.
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {items.map((item) => {
                const isSelected = selected?.source_id === item.source_id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => selectRecord(item)}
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
                      </div>
                      <span className="inline-flex items-center gap-1 font-mono text-[10px] text-[#847d73]">
                        <Clock className="h-3 w-3" />
                        {item.kept_frames_count}/{item.candidate_frames_count} frames
                      </span>
                    </div>

                    <div className="mt-2 truncate text-sm font-medium text-[#f4f1ec]">
                      {formatSourceTitle(item)}
                    </div>

                    <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[#847d73]">
                      {item.width && item.height && (
                        <span className="font-mono text-[#b9b2a7]">{item.width}×{item.height}</span>
                      )}
                      <span>Scene cuts: <span className="font-mono text-[#b9b2a7]">{item.scene_changes_detected}</span></span>
                      <span>Dedup dropped: <span className="font-mono text-[#b9b2a7]">{item.dedup_dropped_count}</span></span>
                      <span>OCR words: <span className="font-mono text-[#b9b2a7]">{item.analysis_summary?.total_words ?? 0}</span></span>
                    </div>

                    {/* Preview Frame Strip */}
                    {item.frames.length > 0 && (
                      <div className="mt-2.5 flex gap-1.5 overflow-x-auto pb-1">
                        {item.frames.slice(0, 6).map((f) => (
                          <div
                            key={f.frame_filename}
                            className="relative h-14 w-20 shrink-0 overflow-hidden rounded-lg border border-[#332f29] bg-[#151412]"
                          >
                            <img
                              src={`/api/visual-lab/${item.source_id}/frame/${encodeURIComponent(f.frame_filename)}?v=${item.last_checked_at}`}
                              alt={`Frame ${f.index} at ${formatMs(f.at_ms)}`}
                              loading="lazy"
                              className="h-full w-full object-cover"
                            />
                            <span className="absolute bottom-0.5 right-0.5 rounded bg-black/75 px-1 font-mono text-[9px] text-[#f4f1ec]">
                              {formatMs(f.at_ms)}
                            </span>
                          </div>
                        ))}
                        {item.frames.length > 6 && (
                          <div className="flex h-14 w-12 shrink-0 items-center justify-center rounded-lg border border-[#332f29] bg-[#151412] font-mono text-[10px] text-[#847d73]">
                            +{item.frames.length - 6}
                          </div>
                        )}
                      </div>
                    )}

                    {/* Dominant palette swatches */}
                    {item.analysis_summary?.dominant_palette?.length > 0 && (
                      <div className="mt-2 flex items-center gap-1.5">
                        <span className="text-[10px] text-[#847d73]">Palette:</span>
                        {item.analysis_summary.dominant_palette.map((hex) => (
                          <span
                            key={hex}
                            title={hex}
                            className="h-3 w-3 rounded-sm border border-[#332f29]"
                            style={{ backgroundColor: hex }}
                          />
                        ))}
                        <span className="ml-1 text-[10px] text-[#847d73]">
                          Text: <span className="text-[#b9b2a7]">{item.analysis_summary.text_density}</span>
                        </span>
                      </div>
                    )}

                    {item.combined_ocr_text ? (
                      <p className="mt-2 line-clamp-2 font-mono text-[11px] text-[#b9b2a7]">{item.combined_ocr_text}</p>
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
          <div className="rounded-2xl border border-[#332f29] bg-[#1d1b18] p-4 lg:sticky lg:top-20">
            {!selected ? (
              <div className="py-10 text-center text-xs text-[#847d73]">
                Select a visual analysis record to inspect sampled keyframes, image metrics, dominant colors, pipeline log, and frame-by-frame OCR text.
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
                    Re-run visual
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
                      {selected.preserved_previous ? 'Refresh failed (previous frames preserved)' : 'Pipeline notice'}
                    </div>
                    <p className="mt-1 break-words text-[#e6dfd5]">{selected.last_error}</p>
                  </div>
                )}

                {/* Frame Viewer + Metrics */}
                {activeFrame && (
                  <div className="space-y-2.5">
                    <div className="overflow-hidden rounded-xl border border-[#332f29] bg-[#151412]">
                      <img
                        src={`/api/visual-lab/${selected.source_id}/frame/${encodeURIComponent(activeFrame.frame_filename)}?v=${selected.last_checked_at}`}
                        alt={`Selected frame ${activeFrame.index}`}
                        className="max-h-56 w-full object-contain"
                      />
                    </div>

                    {/* Frame Selector Strip */}
                    {selected.frames.length > 1 && (
                      <div className="flex gap-1.5 overflow-x-auto pb-1">
                        {selected.frames.map((f, idx) => (
                          <button
                            key={f.frame_filename}
                            type="button"
                            onClick={() => setActiveFrameIdx(idx)}
                            className={`relative h-11 w-16 shrink-0 overflow-hidden rounded-lg border transition ${
                              idx === activeFrameIdx
                                ? 'border-[#e87a3d] ring-1 ring-[#e87a3d]/50'
                                : 'border-[#332f29] opacity-75 hover:opacity-100'
                            }`}
                          >
                            <img
                              src={`/api/visual-lab/${selected.source_id}/frame/${encodeURIComponent(f.frame_filename)}?v=${selected.last_checked_at}`}
                              alt={`Thumb ${idx}`}
                              className="h-full w-full object-cover"
                            />
                            <span className="absolute bottom-0 right-0 bg-black/75 px-1 font-mono text-[8px] text-[#f4f1ec]">
                              {formatMs(f.at_ms)}
                            </span>
                          </button>
                        ))}
                      </div>
                    )}

                    {/* Frame Metrics */}
                    <dl className="grid grid-cols-2 gap-x-3 gap-y-1.5 rounded-xl border border-[#332f29] bg-[#151412] p-2.5 text-[11px]">
                      <div>
                        <dt className="text-[#847d73]">Timestamp / Sample</dt>
                        <dd className="font-mono text-[#f4f1ec]">
                          {formatMs(activeFrame.at_ms)} · {activeFrame.sample_reason.replace(/_/g, ' ')}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-[#847d73]">Frame type</dt>
                        <dd className="text-[#f4f1ec]">{FRAME_KIND_LABEL[activeFrame.frame_kind] || activeFrame.frame_kind}</dd>
                      </div>
                      <div>
                        <dt className="text-[#847d73]">Brightness</dt>
                        <dd className="font-mono text-[#f4f1ec]">
                          {activeFrame.brightness} ({activeFrame.brightness_label})
                        </dd>
                      </div>
                      <div>
                        <dt className="text-[#847d73]">Sharpness / Contrast</dt>
                        <dd className="font-mono text-[#f4f1ec]">
                          {activeFrame.sharpness} ({activeFrame.sharpness_label}) · {activeFrame.contrast}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-[#847d73]">Diff vs previous</dt>
                        <dd className="font-mono text-[#f4f1ec]">
                          {activeFrame.diff_from_prev != null ? activeFrame.diff_from_prev.toFixed(3) : 'first frame'}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-[#847d73]">Colors</dt>
                        <dd className="mt-0.5 flex items-center gap-1">
                          {activeFrame.dominant_colors.map((hex) => (
                            <span
                              key={hex}
                              title={hex}
                              className="inline-block h-3.5 w-3.5 rounded border border-[#332f29]"
                              style={{ backgroundColor: hex }}
                            />
                          ))}
                        </dd>
                      </div>
                    </dl>

                    {/* Frame OCR */}
                    <div>
                      <div className="mb-1 flex items-center justify-between text-[11px]">
                        <span className="font-semibold uppercase tracking-wider text-[#847d73]">
                          Frame #{activeFrame.index} OCR ({activeFrame.word_count} words)
                        </span>
                        {activeFrame.ocr_confidence != null && (
                          <span className="font-mono text-[10px] text-[#b9b2a7]">
                            conf {activeFrame.ocr_confidence}%
                          </span>
                        )}
                      </div>
                      {activeFrame.ocr_text ? (
                        <pre className="max-h-36 overflow-y-auto whitespace-pre-wrap break-words rounded-xl border border-[#332f29] bg-[#151412] p-2.5 font-mono text-[11px] text-[#f4f1ec]">
                          {activeFrame.ocr_text}
                        </pre>
                      ) : (
                        <div className="rounded-xl border border-dashed border-[#332f29] bg-[#151412] p-2.5 text-[11px] text-[#847d73]">
                          {activeFrame.is_blank
                            ? 'Blank/solid frame skipped from OCR.'
                            : 'No legible text detected on this frame.'}
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {/* Detected URLs across frames */}
                {selected.detected_urls.length > 0 && (
                  <div>
                    <h4 className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-[#847d73]">
                      URLs Found in Frames ({selected.detected_urls.length})
                    </h4>
                    <div className="space-y-1">
                      {selected.detected_urls.map((u) => {
                        const safe = safeHttpUrl(u);
                        return safe ? (
                          <a
                            key={u}
                            href={safe}
                            target="_blank"
                            rel="noreferrer"
                            className="flex items-center gap-1 break-all rounded-lg border border-[#332f29] bg-[#151412] px-2.5 py-1.5 font-mono text-[10px] text-[#e87a3d] hover:underline"
                          >
                            {u}
                            <ExternalLink className="h-3 w-3 shrink-0" />
                          </a>
                        ) : (
                          <div key={u} className="break-all rounded-lg border border-[#332f29] bg-[#151412] px-2.5 py-1.5 font-mono text-[10px] text-[#b9b2a7]">
                            {u}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* Combined Deduplicated OCR */}
                {selected.combined_ocr_text && (
                  <div>
                    <h4 className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-[#847d73]">
                      Combined Deduplicated OCR ({selected.ocr_engine || 'tesseract.js'})
                    </h4>
                    <pre className="max-h-40 overflow-y-auto whitespace-pre-wrap break-words rounded-xl border border-[#332f29] bg-[#151412] p-2.5 font-mono text-[11px] text-[#b9b2a7]">
                      {selected.combined_ocr_text}
                    </pre>
                  </div>
                )}

                {/* Pipeline Stage Log */}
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
