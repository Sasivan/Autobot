import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Check,
  Download,
  ExternalLink,
  FileUp,
  Inbox,
  Link2,
  Loader2,
  Pencil,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import type {
  CaptureRecord,
  CapturesListResponse,
  CapturesSummary,
  CaptureSubmitResponse,
} from '../types';

interface Props {
  onOpenReel: (shortcode: string) => void;
}

const ACCEPTED_EXT_ATTR =
  '.pdf,.txt,.md,.markdown,.csv,.json,.png,.jpg,.jpeg,.webp,.gif,.mp3,.wav,.m4a,.ogg,.flac,.aac,.mp4,.mov,.webm,.mkv';

function isSafeHttpUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const u = new URL(raw);
    return u.protocol === 'http:' || u.protocol === 'https:' ? raw : null;
  } catch {
    return null;
  }
}

function formatBytes(bytes: number | null | undefined): string {
  if (bytes == null || bytes < 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatTs(ts: number | null | undefined): string {
  if (!ts) return '—';
  const d = new Date(ts * 1000);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export const CaptureView: React.FC<Props> = ({ onOpenReel }) => {
  const [captures, setCaptures] = useState<CaptureRecord[]>([]);
  const [summary, setSummary] = useState<CapturesSummary>({
    total_all: 0,
    url_count: 0,
    file_count: 0,
    linked_instagram_count: 0,
    duplicate_hits: 0,
  });
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');

  // Filters
  const [q, setQ] = useState('');
  const [kindFilter, setKindFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');

  // Active capture input mode
  const [mode, setMode] = useState<'url' | 'file'>('url');

  // URL form state
  const [urlInput, setUrlInput] = useState('');
  const [urlTitle, setUrlTitle] = useState('');
  const [urlNotes, setUrlNotes] = useState('');
  const [linkInstagram, setLinkInstagram] = useState(true);
  const [submittingUrl, setSubmittingUrl] = useState(false);

  // File form state
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [fileTitle, setFileTitle] = useState('');
  const [fileNotes, setFileNotes] = useState('');
  const [submittingFile, setSubmittingFile] = useState(false);

  // Feedback banner
  const [feedback, setFeedback] = useState<{
    kind: 'added' | 'duplicate' | 'error';
    text: string;
    captureId?: number;
  } | null>(null);

  // Selected capture inspector
  const [selected, setSelected] = useState<CaptureRecord | null>(null);
  const [editingMeta, setEditingMeta] = useState(false);
  const [editTitle, setEditTitle] = useState('');
  const [editNotes, setEditNotes] = useState('');
  const [savingMeta, setSavingMeta] = useState(false);

  const loadCaptures = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      const params = new URLSearchParams();
      if (q.trim()) params.set('q', q.trim());
      if (kindFilter) params.set('input_kind', kindFilter);
      if (statusFilter) params.set('status', statusFilter);
      const res = await fetch(`/api/captures?${params.toString()}`);
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        setLoadError(body?.error || `Failed to load captures (HTTP ${res.status}).`);
        return;
      }
      const data = (await res.json()) as CapturesListResponse;
      setCaptures(data.captures || []);
      if (data.summary) setSummary(data.summary);
    } catch (err) {
      setLoadError(`Could not reach /api/captures: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setLoading(false);
    }
  }, [q, kindFilter, statusFilter]);

  useEffect(() => {
    void loadCaptures();
  }, [loadCaptures]);

  const inspectRecord = async (cap: CaptureRecord) => {
    setSelected(cap);
    setEditingMeta(false);
    setEditTitle(cap.title || '');
    setEditNotes(cap.notes || '');
    try {
      const res = await fetch(`/api/captures/${cap.id}`);
      if (res.ok) {
        const data = await res.json();
        if (data.capture) {
          const fresh = data.capture as CaptureRecord;
          setSelected(fresh);
          setEditTitle(fresh.title || '');
          setEditNotes(fresh.notes || '');
        }
      }
    } catch {
      // Keep displayed record snapshot on transient error
    }
  };

  const handleCaptureUrl = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!urlInput.trim() || submittingUrl) return;
    setSubmittingUrl(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/captures/url', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          url: urlInput,
          title: urlTitle,
          notes: urlNotes,
          capture_source: 'web_form',
          link_instagram: linkInstagram,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as CaptureSubmitResponse;
      if (!res.ok || !data.ok) {
        setFeedback({
          kind: 'error',
          text: data.error || `URL capture failed (HTTP ${res.status}).`,
        });
        return;
      }
      setUrlInput('');
      setUrlTitle('');
      setUrlNotes('');
      if (data.duplicate && data.capture) {
        setFeedback({
          kind: 'duplicate',
          text: `Duplicate URL detected — existing capture #${data.capture.id} preserved (duplicate count: ${data.capture.duplicate_count}).`,
          captureId: data.capture.id,
        });
        setSelected(data.capture);
      } else if (data.capture) {
        const igNote = data.instagram_linked
          ? ` Linked to Instagram library item ${data.capture.linked_shortcode}.`
          : '';
        setFeedback({
          kind: 'added',
          text: `Captured URL verbatim as record #${data.capture.id}.${igNote}`,
          captureId: data.capture.id,
        });
        setSelected(data.capture);
      }
      void loadCaptures();
    } catch (err) {
      setFeedback({
        kind: 'error',
        text: `Network error capturing URL: ${err instanceof Error ? err.message : String(err)}`,
      });
    } finally {
      setSubmittingUrl(false);
    }
  };

  const handleCaptureFile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedFile || submittingFile) return;
    setSubmittingFile(true);
    setFeedback(null);
    try {
      const form = new FormData();
      form.append('file', selectedFile);
      if (fileTitle.trim()) form.append('title', fileTitle.trim());
      if (fileNotes.trim()) form.append('notes', fileNotes.trim());
      form.append('capture_source', 'web_form');

      const res = await fetch('/api/captures/file', {
        method: 'POST',
        body: form,
      });
      const data = (await res.json().catch(() => ({}))) as CaptureSubmitResponse;
      if (!res.ok || !data.ok) {
        setFeedback({
          kind: 'error',
          text: data.error || `File upload failed (HTTP ${res.status}).`,
        });
        return;
      }
      setSelectedFile(null);
      setFileTitle('');
      setFileNotes('');
      if (fileInputRef.current) fileInputRef.current.value = '';
      if (data.duplicate && data.capture) {
        setFeedback({
          kind: 'duplicate',
          text: `Identical file already captured (matching SHA-256) — existing record #${data.capture.id} preserved (duplicate count: ${data.capture.duplicate_count}).`,
          captureId: data.capture.id,
        });
        setSelected(data.capture);
      } else if (data.capture) {
        setFeedback({
          kind: 'added',
          text: `Uploaded and persisted file "${data.capture.original_filename}" as capture #${data.capture.id}.`,
          captureId: data.capture.id,
        });
        setSelected(data.capture);
      }
      void loadCaptures();
    } catch (err) {
      setFeedback({
        kind: 'error',
        text: `Network error uploading file: ${err instanceof Error ? err.message : String(err)}`,
      });
    } finally {
      setSubmittingFile(false);
    }
  };

  const handleSaveMeta = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selected || savingMeta) return;
    setSavingMeta(true);
    try {
      const res = await fetch(`/api/captures/${selected.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: editTitle, notes: editNotes }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.capture) {
        const updated = data.capture as CaptureRecord;
        setSelected(updated);
        setCaptures((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
        setEditingMeta(false);
      }
    } finally {
      setSavingMeta(false);
    }
  };

  return (
    <div className="mx-auto max-w-6xl px-4 py-6">
      <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-lg font-semibold text-[#f4f1ec]">
            <Inbox className="h-5 w-5 text-[#e87a3d]" />
            Capture Verification
          </h1>
          <p className="mt-0.5 text-xs text-[#847d73]">
            Stage 1A universal input capture workspace. Accepts URLs and files verbatim into SQLite with safe validation and duplicate detection.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadCaptures()}
          className="inline-flex items-center gap-1.5 rounded-lg border border-[#332f29] bg-[#1d1b18] px-3 py-1.5 text-xs text-[#b9b2a7] hover:border-[#e87a3d] hover:text-[#f4f1ec]"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>

      {/* Scope disclaimer */}
      <div className="mb-5 rounded-xl border border-[#332f29] bg-[#1d1b18]/60 px-4 py-2.5 text-[11px] text-[#b9b2a7]">
        <span className="font-semibold text-[#f4f1ec]">Stage 1A scope:</span> Raw URLs and files are validated and persisted without modification. Source classification, URL normalization, metadata scraping, and content extraction are intentionally deferred to Stages 1B–1H.
      </div>

      {/* Live SQLite summary counters */}
      <div className="mb-5 grid grid-cols-2 gap-2.5 sm:grid-cols-5">
        <div className="rounded-xl border border-[#332f29] bg-[#1d1b18] p-3">
          <div className="text-[10px] uppercase tracking-wider text-[#847d73]">Total captures</div>
          <div className="mt-1 font-mono text-lg font-semibold text-[#f4f1ec]">{summary.total_all}</div>
        </div>
        <div className="rounded-xl border border-[#332f29] bg-[#1d1b18] p-3">
          <div className="text-[10px] uppercase tracking-wider text-[#847d73]">URL captures</div>
          <div className="mt-1 font-mono text-lg font-semibold text-[#f4f1ec]">{summary.url_count}</div>
        </div>
        <div className="rounded-xl border border-[#332f29] bg-[#1d1b18] p-3">
          <div className="text-[10px] uppercase tracking-wider text-[#847d73]">File uploads</div>
          <div className="mt-1 font-mono text-lg font-semibold text-[#f4f1ec]">{summary.file_count}</div>
        </div>
        <div className="rounded-xl border border-[#332f29] bg-[#1d1b18] p-3">
          <div className="text-[10px] uppercase tracking-wider text-[#847d73]">Linked Instagram</div>
          <div className="mt-1 font-mono text-lg font-semibold text-[#4ea876]">{summary.linked_instagram_count}</div>
        </div>
        <div className="rounded-xl border border-[#332f29] bg-[#1d1b18] p-3">
          <div className="text-[10px] uppercase tracking-wider text-[#847d73]">Duplicate hits</div>
          <div className="mt-1 font-mono text-lg font-semibold text-[#d9a043]">{summary.duplicate_hits}</div>
        </div>
      </div>

      {/* Capture Input Form */}
      <section className="mb-6 rounded-2xl border border-[#332f29] bg-[#1d1b18] p-4 sm:p-5">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <div className="inline-flex rounded-xl border border-[#332f29] bg-[#151412] p-1">
            <button
              type="button"
              onClick={() => {
                setMode('url');
                setFeedback(null);
              }}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                mode === 'url'
                  ? 'bg-[#e87a3d] text-[#151412]'
                  : 'text-[#b9b2a7] hover:text-[#f4f1ec]'
              }`}
            >
              <Link2 className="h-3.5 w-3.5" />
              Capture URL
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('file');
                setFeedback(null);
              }}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                mode === 'file'
                  ? 'bg-[#e87a3d] text-[#151412]'
                  : 'text-[#b9b2a7] hover:text-[#f4f1ec]'
              }`}
            >
              <FileUp className="h-3.5 w-3.5" />
              Upload File
            </button>
          </div>
          <span className="text-[11px] text-[#847d73]">
            {mode === 'url'
              ? 'Supports Instagram, Reddit, X/Twitter, GitHub, YouTube, websites, images, PDFs & any HTTP/HTTPS URL'
              : 'PDF, TXT, MD, CSV, JSON, PNG/JPG/WEBP/GIF, MP3/WAV/M4A/OGG/FLAC/AAC, MP4/MOV/WEBM/MKV · Max 100 MB'}
          </span>
        </div>

        {mode === 'url' ? (
          <form onSubmit={handleCaptureUrl} className="space-y-3">
            <div>
              <label className="mb-1 block text-[11px] font-medium text-[#b9b2a7]">
                URL (preserved verbatim)
              </label>
              <input
                type="text"
                value={urlInput}
                onChange={(e) => setUrlInput(e.target.value)}
                placeholder="https://example.com/article?utm_source=test  or  https://github.com/owner/repo"
                maxLength={4000}
                className="w-full rounded-xl border border-[#332f29] bg-[#151412] px-3 py-2.5 text-sm text-[#f4f1ec] placeholder:text-[#847d73]/70 outline-none focus:border-[#e87a3d]"
              />
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-[11px] font-medium text-[#b9b2a7]">
                  Title <span className="text-[#847d73]">(optional)</span>
                </label>
                <input
                  type="text"
                  value={urlTitle}
                  onChange={(e) => setUrlTitle(e.target.value)}
                  maxLength={200}
                  placeholder="Optional human label"
                  className="w-full rounded-xl border border-[#332f29] bg-[#151412] px-3 py-2 text-xs text-[#f4f1ec] placeholder:text-[#847d73]/70 outline-none focus:border-[#e87a3d]"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-medium text-[#b9b2a7]">
                  Notes <span className="text-[#847d73]">(optional)</span>
                </label>
                <input
                  type="text"
                  value={urlNotes}
                  onChange={(e) => setUrlNotes(e.target.value)}
                  maxLength={2000}
                  placeholder="Optional capture note"
                  className="w-full rounded-xl border border-[#332f29] bg-[#151412] px-3 py-2 text-xs text-[#f4f1ec] placeholder:text-[#847d73]/70 outline-none focus:border-[#e87a3d]"
                />
              </div>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-[#b9b2a7]">
                <input
                  type="checkbox"
                  checked={linkInstagram}
                  onChange={(e) => setLinkInstagram(e.target.checked)}
                  className="accent-[#e87a3d]"
                />
                Link Instagram Reel/post URLs into existing Hikidashi Library
              </label>
              <button
                type="submit"
                disabled={submittingUrl || !urlInput.trim()}
                className="inline-flex items-center gap-2 rounded-xl bg-[#e87a3d] px-4 py-2 text-xs font-semibold text-[#151412] hover:bg-[#f08b53] disabled:cursor-not-allowed disabled:opacity-50"
              >
                {submittingUrl && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {submittingUrl ? 'Capturing...' : 'Capture URL'}
              </button>
            </div>
          </form>
        ) : (
          <form onSubmit={handleCaptureFile} className="space-y-3">
            <div>
              <label className="mb-1 block text-[11px] font-medium text-[#b9b2a7]">
                File to capture
              </label>
              <input
                ref={fileInputRef}
                type="file"
                accept={ACCEPTED_EXT_ATTR}
                onChange={(e) => setSelectedFile(e.target.files?.[0] || null)}
                className="block w-full rounded-xl border border-dashed border-[#332f29] bg-[#151412] px-3 py-3 text-xs text-[#b9b2a7] file:mr-3 file:rounded-lg file:border-0 file:bg-[#26231f] file:px-3 file:py-1.5 file:text-xs file:font-medium file:text-[#f4f1ec] hover:border-[#e87a3d]/70"
              />
              {selectedFile && (
                <p className="mt-1 font-mono text-[11px] text-[#847d73]">
                  Selected: {selectedFile.name} ({formatBytes(selectedFile.size)})
                </p>
              )}
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-[11px] font-medium text-[#b9b2a7]">
                  Title <span className="text-[#847d73]">(optional)</span>
                </label>
                <input
                  type="text"
                  value={fileTitle}
                  onChange={(e) => setFileTitle(e.target.value)}
                  maxLength={200}
                  placeholder="Optional human label"
                  className="w-full rounded-xl border border-[#332f29] bg-[#151412] px-3 py-2 text-xs text-[#f4f1ec] placeholder:text-[#847d73]/70 outline-none focus:border-[#e87a3d]"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-medium text-[#b9b2a7]">
                  Notes <span className="text-[#847d73]">(optional)</span>
                </label>
                <input
                  type="text"
                  value={fileNotes}
                  onChange={(e) => setFileNotes(e.target.value)}
                  maxLength={2000}
                  placeholder="Optional capture note"
                  className="w-full rounded-xl border border-[#332f29] bg-[#151412] px-3 py-2 text-xs text-[#f4f1ec] placeholder:text-[#847d73]/70 outline-none focus:border-[#e87a3d]"
                />
              </div>
            </div>
            <div className="flex justify-end">
              <button
                type="submit"
                disabled={submittingFile || !selectedFile}
                className="inline-flex items-center gap-2 rounded-xl bg-[#e87a3d] px-4 py-2 text-xs font-semibold text-[#151412] hover:bg-[#f08b53] disabled:cursor-not-allowed disabled:opacity-50"
              >
                {submittingFile && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {submittingFile ? 'Uploading...' : 'Upload & Capture'}
              </button>
            </div>
          </form>
        )}

        {feedback && (
          <div
            role="status"
            className={`mt-3 rounded-lg border px-3 py-2 text-xs ${
              feedback.kind === 'added'
                ? 'border-[#4ea876]/40 bg-[#4ea876]/10 text-[#4ea876]'
                : feedback.kind === 'duplicate'
                  ? 'border-[#d9a043]/40 bg-[#d9a043]/10 text-[#d9a043]'
                  : 'border-[#d45a4f]/40 bg-[#d45a4f]/10 text-[#d45a4f]'
            }`}
          >
            {feedback.text}
          </div>
        )}
      </section>

      {/* Filters */}
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <div className="relative min-w-[220px] flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#847d73]" />
          <input
            type="text"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search URL, filename, title, notes, shortcode..."
            className="w-full rounded-xl border border-[#332f29] bg-[#1d1b18] py-2 pl-9 pr-3 text-xs text-[#f4f1ec] placeholder:text-[#847d73] outline-none focus:border-[#e87a3d]"
          />
        </div>
        <select
          value={kindFilter}
          onChange={(e) => setKindFilter(e.target.value)}
          className="rounded-xl border border-[#332f29] bg-[#1d1b18] px-3 py-2 text-xs text-[#f4f1ec] outline-none focus:border-[#e87a3d]"
        >
          <option value="">All input kinds</option>
          <option value="url">URLs</option>
          <option value="file">Files</option>
        </select>
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="rounded-xl border border-[#332f29] bg-[#1d1b18] px-3 py-2 text-xs text-[#f4f1ec] outline-none focus:border-[#e87a3d]"
        >
          <option value="">All statuses</option>
          <option value="captured">Captured</option>
          <option value="linked_instagram">Linked Instagram</option>
        </select>
      </div>

      {loadError && (
        <div className="mb-4 rounded-xl border border-[#d45a4f]/40 bg-[#d45a4f]/10 px-4 py-3 text-xs text-[#d45a4f]">
          {loadError}
        </div>
      )}

      {/* Persisted Capture History + Record Inspector */}
      <div className="grid gap-4 lg:grid-cols-3">
        <div className={selected ? 'min-w-0 lg:col-span-2' : 'min-w-0 lg:col-span-3'}>
          {loading ? (
            <div className="flex items-center justify-center py-14 text-sm text-[#847d73]">
              <Loader2 className="mr-2 h-4 w-4 animate-spin text-[#e87a3d]" />
              Loading capture records...
            </div>
          ) : captures.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-[#332f29] bg-[#1d1b18]/50 px-6 py-14 text-center">
              <p className="text-sm font-medium text-[#f4f1ec]">No capture records found.</p>
              <p className="mx-auto mt-1 max-w-md text-xs text-[#847d73]">
                Submit any HTTP/HTTPS URL or supported file above to persist a real Stage 1A capture record in SQLite.
              </p>
            </div>
          ) : (
            <div className="space-y-2.5">
              {captures.map((cap) => {
                const isSelected = selected?.id === cap.id;
                const displayPrimary =
                  cap.title ||
                  (cap.input_kind === 'url' ? cap.original_url : cap.original_filename) ||
                  `Capture #${cap.id}`;
                return (
                  <article
                    key={cap.id}
                    onClick={() => void inspectRecord(cap)}
                    className={`cursor-pointer rounded-xl border p-3.5 transition ${
                      isSelected
                        ? 'border-[#e87a3d] bg-[#1d1b18]'
                        : 'border-[#332f29] bg-[#1d1b18]/80 hover:border-[#e87a3d]/60'
                    }`}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-mono text-[10px] text-[#847d73]">#{cap.id}</span>
                          <span className="rounded bg-[#26231f] px-1.5 py-0.5 font-mono text-[10px] uppercase text-[#b9b2a7]">
                            {cap.input_kind}
                          </span>
                          <span
                            className={`rounded border px-1.5 py-0.5 text-[10px] ${
                              cap.status === 'linked_instagram'
                                ? 'border-[#4ea876]/40 bg-[#4ea876]/10 text-[#4ea876]'
                                : 'border-[#332f29] bg-[#151412] text-[#b9b2a7]'
                            }`}
                          >
                            {cap.status === 'linked_instagram' ? 'linked instagram' : 'captured'}
                          </span>
                          {cap.duplicate_count > 0 && (
                            <span className="rounded border border-[#d9a043]/40 bg-[#d9a043]/10 px-1.5 py-0.5 font-mono text-[10px] text-[#d9a043]">
                              +{cap.duplicate_count} dup
                            </span>
                          )}
                        </div>
                        <h3 className="mt-1.5 truncate text-sm font-semibold text-[#f4f1ec]">
                          {displayPrimary}
                        </h3>
                        <p className="mt-0.5 truncate font-mono text-[11px] text-[#847d73]">
                          {cap.input_kind === 'url'
                            ? cap.original_url
                            : `${cap.original_filename} · ${formatBytes(cap.file_size_bytes)}`}
                        </p>
                      </div>
                      <div className="shrink-0 text-right font-mono text-[10px] text-[#847d73]">
                        <div>{formatTs(cap.created_at)}</div>
                        <div className="mt-0.5">{cap.capture_source}</div>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>

        {/* Individual Record Inspector */}
        {selected && (
          <aside className="min-w-0 rounded-2xl border border-[#332f29] bg-[#1d1b18] p-4 text-xs lg:sticky lg:top-20 lg:self-start">
            <div className="flex items-start justify-between gap-2 border-b border-[#332f29] pb-3">
              <div>
                <div className="font-mono text-[10px] text-[#e87a3d]">Capture Record #{selected.id}</div>
                <h2 className="mt-0.5 text-sm font-semibold text-[#f4f1ec]">
                  {selected.title || 'Untitled capture'}
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setSelected(null)}
                className="rounded p-1 text-[#847d73] hover:text-[#f4f1ec]"
                aria-label="Close inspector"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <dl className="mt-3 space-y-2.5">
              <div>
                <dt className="text-[10px] uppercase tracking-wider text-[#847d73]">Input kind / Status</dt>
                <dd className="mt-0.5 font-mono text-[#f4f1ec]">
                  {selected.input_kind} · {selected.status}
                </dd>
              </div>
              <div>
                <dt className="text-[10px] uppercase tracking-wider text-[#847d73]">Capture key (dedupe)</dt>
                <dd className="mt-0.5 break-all font-mono text-[10px] text-[#b9b2a7]">
                  {selected.capture_key}
                </dd>
              </div>
              {selected.input_kind === 'url' ? (
                <div>
                  <dt className="text-[10px] uppercase tracking-wider text-[#847d73]">Original URL (verbatim)</dt>
                  <dd className="mt-0.5 break-all font-mono text-[11px] text-[#e87a3d]">
                    {isSafeHttpUrl(selected.original_url) ? (
                      <a
                        href={isSafeHttpUrl(selected.original_url)!}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-start gap-1 hover:underline"
                      >
                        <span>{selected.original_url}</span>
                        <ExternalLink className="mt-0.5 h-3 w-3 shrink-0" />
                      </a>
                    ) : (
                      <span>{selected.original_url}</span>
                    )}
                  </dd>
                </div>
              ) : (
                <>
                  <div>
                    <dt className="text-[10px] uppercase tracking-wider text-[#847d73]">Original filename</dt>
                    <dd className="mt-0.5 break-all text-[#f4f1ec]">{selected.original_filename}</dd>
                  </div>
                  <div>
                    <dt className="text-[10px] uppercase tracking-wider text-[#847d73]">Stored file</dt>
                    <dd className="mt-0.5 break-all font-mono text-[10px] text-[#b9b2a7]">
                      {selected.stored_filename} ({selected.file_ext}, {selected.mime_type}, {formatBytes(selected.file_size_bytes)})
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[10px] uppercase tracking-wider text-[#847d73]">SHA-256</dt>
                    <dd className="mt-0.5 break-all font-mono text-[10px] text-[#b9b2a7]">
                      {selected.file_sha256}
                    </dd>
                  </div>
                  <div>
                    <a
                      href={`/api/captures/${selected.id}/file`}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-[#332f29] bg-[#151412] px-2.5 py-1.5 text-[11px] text-[#f4f1ec] hover:border-[#e87a3d]"
                    >
                      <Download className="h-3 w-3 text-[#e87a3d]" />
                      Download captured file
                    </a>
                  </div>
                </>
              )}

              {selected.linked_shortcode && (
                <div>
                  <dt className="text-[10px] uppercase tracking-wider text-[#847d73]">Linked Instagram Reel</dt>
                  <dd className="mt-0.5">
                    <button
                      type="button"
                      onClick={() => onOpenReel(selected.linked_shortcode!)}
                      className="inline-flex items-center gap-1 font-mono text-xs text-[#4ea876] hover:underline"
                    >
                      Open {selected.linked_shortcode} in Library
                      <ExternalLink className="h-3 w-3" />
                    </button>
                  </dd>
                </div>
              )}

              <div>
                <dt className="text-[10px] uppercase tracking-wider text-[#847d73]">Duplicate hits</dt>
                <dd className="mt-0.5 font-mono text-[#f4f1ec]">{selected.duplicate_count}</dd>
              </div>
              <div>
                <dt className="text-[10px] uppercase tracking-wider text-[#847d73]">Created / Updated</dt>
                <dd className="mt-0.5 font-mono text-[10px] text-[#b9b2a7]">
                  {formatTs(selected.created_at)} · {formatTs(selected.updated_at)}
                </dd>
              </div>

              <div className="border-t border-[#332f29] pt-3">
                <div className="mb-1.5 flex items-center justify-between">
                  <span className="text-[10px] uppercase tracking-wider text-[#847d73]">Title & Notes</span>
                  <button
                    type="button"
                    onClick={() => setEditingMeta((v) => !v)}
                    className="inline-flex items-center gap-1 text-[11px] text-[#e87a3d] hover:underline"
                  >
                    <Pencil className="h-3 w-3" />
                    {editingMeta ? 'Cancel' : 'Edit'}
                  </button>
                </div>

                {editingMeta ? (
                  <form onSubmit={handleSaveMeta} className="space-y-2">
                    <input
                      value={editTitle}
                      onChange={(e) => setEditTitle(e.target.value)}
                      maxLength={200}
                      placeholder="Optional title"
                      className="w-full rounded-lg border border-[#332f29] bg-[#151412] px-2.5 py-1.5 text-xs text-[#f4f1ec] outline-none focus:border-[#e87a3d]"
                    />
                    <textarea
                      value={editNotes}
                      onChange={(e) => setEditNotes(e.target.value)}
                      rows={3}
                      maxLength={2000}
                      placeholder="Optional notes"
                      className="w-full rounded-lg border border-[#332f29] bg-[#151412] px-2.5 py-1.5 text-xs text-[#f4f1ec] outline-none focus:border-[#e87a3d]"
                    />
                    <button
                      type="submit"
                      disabled={savingMeta}
                      className="inline-flex items-center gap-1 rounded-lg bg-[#e87a3d] px-3 py-1.5 text-[11px] font-semibold text-[#151412]"
                    >
                      <Check className="h-3 w-3" />
                      Save
                    </button>
                  </form>
                ) : (
                  <div className="space-y-1 text-[#b9b2a7]">
                    <div>{selected.title || <span className="italic text-[#847d73]">No title</span>}</div>
                    <div className="whitespace-pre-wrap">
                      {selected.notes || <span className="italic text-[#847d73]">No notes</span>}
                    </div>
                  </div>
                )}
              </div>
            </dl>
          </aside>
        )}
      </div>
    </div>
  );
};
