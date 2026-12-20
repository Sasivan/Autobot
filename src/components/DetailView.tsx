import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ExternalLink,
  Eye,
  FileText,
  FolderPlus,
  Layers,
  Link2,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Tag,
  Trash2,
  Upload,
  VideoOff,
  X,
} from 'lucide-react';
import { formatBytes, formatDate, formatDuration, formatTimestampMs } from '../lib/share';
import { STAGE_META, type ReelDetail, type RetryResponse } from '../types';
import { DiscoveredResourcesSection } from './DiscoveredResourcesSection';
import { StatusBadge } from './StatusBadge';

interface DetailViewProps {
  shortcode: string;
  allCollections: string[];
  onBack: () => void;
  onChanged: () => void;
  onFilterTag: (tag: string) => void;
  onFilterCollection: (col: string) => void;
  onOpenResource?: (id: number) => void;
}

export const DetailView: React.FC<DetailViewProps> = ({
  shortcode,
  allCollections,
  onBack,
  onChanged,
  onFilterTag,
  onFilterCollection,
  onOpenResource,
}) => {
  const [detail, setDetail] = useState<ReelDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [uploading, setUploading] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [retryFeedback, setRetryFeedback] = useState<{
    kind: 'info' | 'warning' | 'error' | 'success';
    text: string;
  } | null>(null);
  const [transcriptQuery, setTranscriptQuery] = useState('');
  const [tagInput, setTagInput] = useState('');
  const [collectionInput, setCollectionInput] = useState('');
  const [editingMeta, setEditingMeta] = useState(false);
  const [metaAuthor, setMetaAuthor] = useState('');
  const [metaCaption, setMetaCaption] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [videoError, setVideoError] = useState(false);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const load = async (silent = false) => {
    if (!silent) setLoading(true);
    setError('');
    try {
      const res = await fetch(`/api/items/${encodeURIComponent(shortcode)}`);
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || `Could not load reel (HTTP ${res.status}).`);
        return;
      }
      setDetail(data as ReelDetail);
      setVideoError(false);
      setMetaAuthor(data.author || '');
      setMetaCaption(data.caption || '');
    } catch (err) {
      setError(`Could not load reel from built-in backend: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      if (!silent) setLoading(false);
    }
  };

  useEffect(() => {
    setVideoError(false);
    void load();
  }, [shortcode]);

  useEffect(() => {
    if (!detail) return;
    const busy =
      Boolean(STAGE_META[detail.processing_stage]?.busy) ||
      detail.job?.status === 'running';
    if (!busy) return;
    const timer = setInterval(() => void load(true), 1500);
    return () => clearInterval(timer);
  }, [detail?.processing_stage, detail?.job?.status]);

  const seekTo = (ms: number) => {
    if (!videoRef.current) return;
    videoRef.current.currentTime = Math.max(0, ms / 1000);
    void videoRef.current.play().catch(() => {});
  };

  const handleUpload = async (file: File) => {
    setUploading(true);
    setError('');
    try {
      const form = new FormData();
      form.append('file', file);
      const res = await fetch(`/api/items/${encodeURIComponent(shortcode)}/media`, {
        method: 'POST',
        body: form,
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || 'Upload failed.');
        return;
      }
      setDetail(data as ReelDetail);
      onChanged();
    } catch {
      setError('Upload failed while communicating with the local server.');
    } finally {
      setUploading(false);
    }
  };

  const handleRetry = async () => {
    if (retrying || detail?.job?.status === 'running') return;
    setRetrying(true);
    setRetryFeedback(null);
    setError('');
    try {
      const res = await fetch(`/api/items/${encodeURIComponent(shortcode)}/retry`, {
        method: 'POST',
      });
      const isJson = (res.headers.get('content-type') || '').includes('application/json');
      if (!isJson) {
        setRetryFeedback({
          kind: 'error',
          text: `Retry request failed (HTTP ${res.status}). Check that the Hikidashi backend is running.`,
        });
        return;
      }
      const data = (await res.json()) as RetryResponse;
      if (!res.ok) {
        setRetryFeedback({
          kind: 'error',
          text: data.error || `Retry failed (HTTP ${res.status}).`,
        });
        return;
      }
      if (data.item) {
        setDetail(data.item);
        onChanged();
      }
      if (data.already_running) {
        setRetryFeedback({
          kind: 'info',
          text: data.message || 'A processing job is already running for this reel.',
        });
      } else if (data.already_completed) {
        setRetryFeedback({
          kind: 'success',
          text: data.message || 'All processing stages are already completed.',
        });
      } else if (data.blocked_dependency) {
        setRetryFeedback({
          kind: 'warning',
          text: data.message || data.error || `Missing dependency: ${data.missing_dependency || 'unknown'}.`,
        });
      } else if (data.retry_started) {
        setRetryFeedback({
          kind: 'info',
          text: data.message || `Retry started (stage: ${data.stage || 'pending'}).`,
        });
        // Refresh soon to catch fast stage transitions.
        setTimeout(() => void load(true), 600);
      } else {
        setRetryFeedback({
          kind: 'warning',
          text: data.message || 'Retry request did not start a new job.',
        });
      }
    } catch (err) {
      setRetryFeedback({
        kind: 'error',
        text: `Could not reach built-in backend to retry: ${err instanceof Error ? err.message : String(err)}. Your reel record is preserved.`,
      });
    } finally {
      setRetrying(false);
    }
  };

  const saveMeta = async (e: React.FormEvent) => {
    e.preventDefault();
    const res = await fetch(`/api/items/${encodeURIComponent(shortcode)}/meta`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ author: metaAuthor || null, caption: metaCaption || null }),
    });
    if (res.ok) {
      setDetail((await res.json()) as ReelDetail);
      setEditingMeta(false);
      onChanged();
    }
  };

  const addTag = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = tagInput.trim();
    if (!name) return;
    const res = await fetch(`/api/items/${encodeURIComponent(shortcode)}/tags`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name }),
    });
    if (res.ok) {
      setDetail((await res.json()) as ReelDetail);
      setTagInput('');
      onChanged();
    }
  };

  const removeTag = async (name: string) => {
    const res = await fetch(
      `/api/items/${encodeURIComponent(shortcode)}/tags/${encodeURIComponent(name)}`,
      { method: 'DELETE' }
    );
    if (res.ok) {
      setDetail((await res.json()) as ReelDetail);
      onChanged();
    }
  };

  const addCollection = async (name: string) => {
    const clean = name.trim();
    if (!clean) return;
    const res = await fetch(`/api/items/${encodeURIComponent(shortcode)}/collections`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: clean }),
    });
    if (res.ok) {
      setDetail((await res.json()) as ReelDetail);
      setCollectionInput('');
      onChanged();
    }
  };

  const removeCollection = async (name: string) => {
    const res = await fetch(
      `/api/items/${encodeURIComponent(shortcode)}/collections/${encodeURIComponent(name)}`,
      { method: 'DELETE' }
    );
    if (res.ok) {
      setDetail((await res.json()) as ReelDetail);
      onChanged();
    }
  };

  const handleDelete = async () => {
    const res = await fetch(`/api/items/${encodeURIComponent(shortcode)}`, { method: 'DELETE' });
    if (res.ok) {
      onChanged();
      onBack();
    }
  };

  const filteredSegments = useMemo(() => {
    if (!detail) return [];
    const q = transcriptQuery.trim().toLowerCase();
    if (!q) return detail.segments;
    return detail.segments.filter(([, , text]) => text.toLowerCase().includes(q));
  }, [detail, transcriptQuery]);

  const entityGroups = useMemo(() => {
    if (!detail) return [];
    const e = detail.entities;
    return [
      { label: 'Websites', items: e.websites, isUrl: true },
      { label: 'Software & Apps', items: e.apps },
      { label: 'Products', items: e.products },
      { label: 'People', items: e.people },
      { label: 'Organizations', items: e.organizations },
      { label: 'Concepts & Topics', items: e.concepts },
      { label: 'Referenced Resources', items: e.resources },
    ].filter((g) => g.items.length > 0);
  }, [detail]);

  if (loading) {
    return (
      <div className="mx-auto flex max-w-6xl items-center justify-center py-24 text-sm text-[#847d73]">
        <Loader2 className="mr-2 h-4 w-4 animate-spin text-[#e87a3d]" />
        Loading reel details...
      </div>
    );
  }

  if (error && !detail) {
    return (
      <div className="mx-auto max-w-2xl px-4 py-16">
        <button
          type="button"
          onClick={onBack}
          className="mb-4 inline-flex items-center gap-1.5 text-sm text-[#b9b2a7] hover:text-[#f4f1ec]"
        >
          <ArrowLeft className="h-4 w-4" />
          Back to Library
        </button>
        <div className="rounded-xl border border-[#d45a4f]/40 bg-[#d45a4f]/10 p-5 text-sm text-[#f4f1ec]">
          <p>{error}</p>
          <button
            type="button"
            onClick={() => void load()}
            className="mt-3 inline-flex items-center gap-1.5 rounded-lg border border-[#332f29] bg-[#1d1b18] px-3 py-1.5 text-xs font-medium text-[#f4f1ec] hover:border-[#e87a3d]"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Retry Connection
          </button>
        </div>
      </div>
    );
  }

  if (!detail) return null;

  return (
    <div className="mx-auto max-w-6xl px-4 py-6">
      {/* Top navigation bar */}
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1.5 rounded-lg border border-[#332f29] bg-[#1d1b18] px-3 py-1.5 text-xs font-medium text-[#b9b2a7] transition hover:border-[#e87a3d]/60 hover:text-[#f4f1ec]"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back to Library
        </button>

        <div className="flex flex-wrap items-center gap-2">
          <StatusBadge stage={detail.processing_stage} />
          <a
            href={detail.permalink}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#e87a3d] px-3 py-1.5 text-xs font-semibold text-[#151412] transition hover:bg-[#f08b53]"
          >
            Open on Instagram
            <ExternalLink className="h-3.5 w-3.5" />
          </a>
          <button
            type="button"
            disabled={retrying || detail.job?.status === 'running'}
            onClick={handleRetry}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#332f29] bg-[#1d1b18] px-3 py-1.5 text-xs font-medium text-[#f4f1ec] hover:border-[#e87a3d] disabled:cursor-not-allowed disabled:opacity-60"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${
                retrying || detail.job?.status === 'running' ? 'animate-spin' : ''
              }`}
            />
            {retrying || detail.job?.status === 'running' ? 'Retrying...' : 'Retry Process'}
          </button>
          {!confirmDelete ? (
            <button
              type="button"
              onClick={() => setConfirmDelete(true)}
              className="inline-flex items-center gap-1 rounded-lg border border-[#332f29] bg-[#1d1b18] px-2.5 py-1.5 text-xs text-[#847d73] hover:border-[#d45a4f]/60 hover:text-[#d45a4f]"
              title="Remove reel"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          ) : (
            <div className="inline-flex items-center gap-1.5 rounded-lg border border-[#d45a4f]/50 bg-[#d45a4f]/10 px-2 py-1 text-xs">
              <span className="text-[#f4f1ec]">Delete?</span>
              <button
                type="button"
                onClick={handleDelete}
                className="font-semibold text-[#d45a4f] hover:underline"
              >
                Yes
              </button>
              <button
                type="button"
                onClick={() => setConfirmDelete(false)}
                className="text-[#847d73] hover:text-[#f4f1ec]"
              >
                Cancel
              </button>
            </div>
          )}
        </div>
      </div>

      {error && (
        <div className="mb-4 rounded-xl border border-[#d45a4f]/40 bg-[#d45a4f]/10 px-4 py-2.5 text-xs text-[#f4f1ec]">
          {error}
        </div>
      )}

      {retryFeedback && (
        <div
          role="status"
          className={`mb-4 rounded-xl border px-4 py-2.5 text-xs ${
            retryFeedback.kind === 'error'
              ? 'border-[#d45a4f]/40 bg-[#d45a4f]/10 text-[#d45a4f]'
              : retryFeedback.kind === 'warning'
                ? 'border-[#d9a043]/40 bg-[#d9a043]/10 text-[#d9a043]'
                : retryFeedback.kind === 'success'
                  ? 'border-[#4ea876]/40 bg-[#4ea876]/10 text-[#4ea876]'
                  : 'border-[#e87a3d]/40 bg-[#e87a3d]/10 text-[#f4f1ec]'
          }`}
        >
          {retryFeedback.text}
        </div>
      )}

      {/* Compact Processing & Retry Observability Panel */}
      {detail.job && (
        <section className="mb-5 rounded-xl border border-[#332f29] bg-[#1d1b18] px-4 py-3 text-xs">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div>
              <div className="text-[10px] uppercase tracking-wider text-[#847d73]">Processing Stage</div>
              <div className="mt-0.5 font-medium text-[#f4f1ec]">
                {STAGE_META[detail.processing_stage]?.label || detail.processing_stage}
              </div>
            </div>
            <div>
              <div className="text-[10px] uppercase tracking-wider text-[#847d73]">Job Status / Attempts</div>
              <div className="mt-0.5 font-mono text-[#f4f1ec]">
                {detail.job.status} · attempt #{detail.job.attempt}
              </div>
            </div>
            <div>
              <div className="text-[10px] uppercase tracking-wider text-[#847d73]">Last Run</div>
              <div className="mt-0.5 font-mono text-[#f4f1ec]">
                {detail.job.last_run_at
                  ? new Date(detail.job.last_run_at * 1000).toLocaleString()
                  : 'Not run yet'}
              </div>
            </div>
            <div>
              <div className="text-[10px] uppercase tracking-wider text-[#847d73]">Reused Assets</div>
              <div className="mt-0.5 text-[#b9b2a7]">
                {detail.job.reused_assets.length > 0
                  ? detail.job.reused_assets.join(', ')
                  : 'None yet (URL saved)'}
              </div>
            </div>
          </div>
          {detail.job.next_action && (
            <div className="mt-2.5 border-t border-[#332f29]/70 pt-2 text-[#b9b2a7]">
              <span className="font-semibold text-[#f4f1ec]">Next action: </span>
              {detail.job.next_action}
            </div>
          )}
          {detail.job.missing_dependency && (
            <div className="mt-1.5 text-[#d9a043]">
              <span className="font-semibold">Missing dependency: </span>
              <span className="font-mono">{detail.job.missing_dependency}</span>
            </div>
          )}
          {detail.job.last_failure_reason && (
            <div className="mt-1.5 text-[#d45a4f]">
              <span className="font-semibold">Last failure reason: </span>
              {detail.job.last_failure_reason}
            </div>
          )}
        </section>
      )}

      <div className="grid gap-6 lg:grid-cols-[360px_1fr]">
        {/* Section A: Reel Information */}
        <aside className="space-y-4">
          <section className="overflow-hidden rounded-2xl border border-[#332f29] bg-[#1d1b18]">
            <div className="relative aspect-[9/14] w-full bg-[#151412]">
              {detail.video && !videoError ? (
                <video
                  ref={videoRef}
                  src={detail.video}
                  poster={detail.thumb || undefined}
                  controls
                  playsInline
                  preload="metadata"
                  onError={() => setVideoError(true)}
                  className="h-full w-full object-contain"
                />
              ) : detail.video && videoError ? (
                <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
                  <div className="flex h-12 w-12 items-center justify-center rounded-full bg-[#26231f] text-[#d45a4f]">
                    <VideoOff className="h-5 w-5" />
                  </div>
                  <div>
                    <p className="text-sm font-medium text-[#f4f1ec]">Video playback failed</p>
                    <p className="mt-1 break-all font-mono text-[10px] text-[#847d73]">
                      {detail.video}
                    </p>
                  </div>
                  <div className="flex flex-wrap justify-center gap-2">
                    <button
                      type="button"
                      onClick={() => setVideoError(false)}
                      className="rounded-lg border border-[#332f29] bg-[#26231f] px-3 py-1.5 text-xs font-medium text-[#f4f1ec] hover:border-[#e87a3d]"
                    >
                      Retry Playback
                    </button>
                    <button
                      type="button"
                      disabled={uploading}
                      onClick={() => fileInputRef.current?.click()}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-[#e87a3d] px-3 py-1.5 text-xs font-semibold text-[#151412] hover:bg-[#f08b53]"
                    >
                      <Upload className="h-3.5 w-3.5" />
                      Replace Video
                    </button>
                  </div>
                </div>
              ) : detail.thumb ? (
                <img src={detail.thumb} alt="" className="h-full w-full object-cover" />
              ) : (
                <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
                  <div className="flex h-12 w-12 items-center justify-center rounded-full bg-[#26231f] text-[#d9a043]">
                    <VideoOff className="h-5 w-5" />
                  </div>
                  <div>
                    <p className="text-sm font-medium text-[#f4f1ec]">Media unavailable locally</p>
                    <p className="mt-1 text-xs leading-relaxed text-[#847d73]">
                      {detail.media_note ||
                        'Instagram prevented media retrieval. The original URL is preserved — upload the video file below to run real FFmpeg audio and frame extraction.'}
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={uploading}
                    onClick={() => fileInputRef.current?.click()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[#e87a3d] px-3.5 py-2 text-xs font-semibold text-[#151412] hover:bg-[#f08b53]"
                  >
                    {uploading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}
                    {uploading ? 'Extracting with FFmpeg...' : 'Upload Video Fallback'}
                  </button>
                </div>
              )}
              <input
                ref={fileInputRef}
                type="file"
                accept=".mp4,.mov,.webm,.mkv,video/*"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) void handleUpload(file);
                  e.target.value = '';
                }}
              />
            </div>

            <div className="space-y-3 p-4">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <h2 className="text-sm font-semibold text-[#f4f1ec]">
                    {detail.author_name || (detail.author ? `@${detail.author}` : 'Section A · Reel Information')}
                  </h2>
                  <p className="mt-0.5 font-mono text-[11px] text-[#847d73]">{detail.shortcode}</p>
                </div>
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="shrink-0 rounded-lg border border-[#332f29] bg-[#26231f] px-2 py-1 text-[11px] text-[#b9b2a7] hover:text-[#f4f1ec]"
                  title="Upload local video"
                >
                  {detail.video ? 'Replace Video' : 'Upload MP4'}
                </button>
              </div>

              {detail.audio && (
                <div className="rounded-lg border border-[#332f29] bg-[#151412] p-2.5">
                  <p className="mb-1.5 text-[11px] font-medium text-[#847d73]">
                    Extracted Audio Track (FFmpeg 16kHz mono WAV)
                  </p>
                  <audio src={detail.audio} controls className="h-8 w-full" />
                </div>
              )}

              <dl className="grid grid-cols-2 gap-2 border-t border-[#332f29] pt-3 text-xs">
                <div>
                  <dt className="text-[#847d73]">Captured</dt>
                  <dd className="mt-0.5 font-medium text-[#f4f1ec]">{formatDate(detail.saved_at)}</dd>
                </div>
                <div>
                  <dt className="text-[#847d73]">Media</dt>
                  <dd className="mt-0.5 font-medium text-[#f4f1ec]">
                    {detail.has_media ? 'Local copy saved' : 'URL only'}
                  </dd>
                </div>
                {detail.duration != null && (
                  <div>
                    <dt className="text-[#847d73]">Duration</dt>
                    <dd className="mt-0.5 font-mono text-[#f4f1ec]">{formatDuration(detail.duration)}</dd>
                  </div>
                )}
                {detail.width && detail.height && (
                  <div>
                    <dt className="text-[#847d73]">Resolution</dt>
                    <dd className="mt-0.5 font-mono text-[#f4f1ec]">
                      {detail.width}×{detail.height}
                    </dd>
                  </div>
                )}
                {detail.bytes != null && (
                  <div>
                    <dt className="text-[#847d73]">File size</dt>
                    <dd className="mt-0.5 font-mono text-[#f4f1ec]">{formatBytes(detail.bytes)}</dd>
                  </div>
                )}
                {detail.published_at && (
                  <div>
                    <dt className="text-[#847d73]">Published</dt>
                    <dd className="mt-0.5 font-medium text-[#f4f1ec]">{formatDate(detail.published_at)}</dd>
                  </div>
                )}
              </dl>

              <div className="border-t border-[#332f29] pt-3">
                <div className="mb-1.5 flex items-center justify-between">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-[#847d73]">
                    Original Caption
                  </span>
                  <button
                    type="button"
                    onClick={() => setEditingMeta((v) => !v)}
                    className="text-[11px] text-[#e87a3d] hover:underline"
                  >
                    {editingMeta ? 'Cancel' : 'Add / Edit'}
                  </button>
                </div>
                {editingMeta ? (
                  <form onSubmit={saveMeta} className="space-y-2">
                    <input
                      type="text"
                      value={metaAuthor}
                      onChange={(e) => setMetaAuthor(e.target.value)}
                      placeholder="@creator_handle"
                      className="w-full rounded-lg border border-[#332f29] bg-[#151412] px-2.5 py-1.5 text-xs text-[#f4f1ec] outline-none focus:border-[#e87a3d]"
                    />
                    <textarea
                      value={metaCaption}
                      onChange={(e) => setMetaCaption(e.target.value)}
                      placeholder="Paste original reel caption (entities & URLs are extracted deterministically)..."
                      rows={4}
                      className="w-full rounded-lg border border-[#332f29] bg-[#151412] px-2.5 py-1.5 text-xs text-[#f4f1ec] outline-none focus:border-[#e87a3d]"
                    />
                    <button
                      type="submit"
                      className="w-full rounded-lg bg-[#e87a3d] py-1.5 text-xs font-semibold text-[#151412] hover:bg-[#f08b53]"
                    >
                      Save Caption & Re-extract Entities
                    </button>
                  </form>
                ) : detail.caption ? (
                  <p className="whitespace-pre-wrap text-xs leading-relaxed text-[#b9b2a7]">
                    {detail.caption}
                  </p>
                ) : (
                  <p className="text-xs italic text-[#847d73]">
                    No caption captured yet. You can paste one above when Instagram blocks metadata scraping.
                  </p>
                )}
              </div>
            </div>
          </section>
        </aside>

        {/* Right Column: Sections B–F */}
        <div className="space-y-5">
          {/* Section B: AI Overview */}
          <section className="rounded-2xl border border-[#332f29] bg-[#1d1b18] p-5">
            <div className="mb-3 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Sparkles className="h-4 w-4 text-[#e87a3d]" />
                <h3 className="text-sm font-semibold text-[#f4f1ec]">Section B · AI Overview</h3>
              </div>
              {detail.env.local_capabilities?.summary ? (
                <span className="rounded border border-[#4ea876]/40 bg-[#4ea876]/10 px-2 py-0.5 text-[11px] text-[#4ea876]">
                  {detail.env.local_capabilities.summary_provider}
                </span>
              ) : (
                <span className="rounded border border-[#332f29] bg-[#151412] px-2 py-0.5 text-[11px] text-[#847d73]">
                  Local summarizer unavailable
                </span>
              )}
            </div>

            {detail.summary || detail.analysis ? (
              <div className="space-y-3 text-sm">
                {detail.analysis?.title && (
                  <h4 className="text-base font-semibold text-[#f4f1ec]">{detail.analysis.title}</h4>
                )}
                {detail.summary && <p className="text-[#b9b2a7]">{detail.summary}</p>}
                {detail.analysis?.detailed_summary && detail.analysis.detailed_summary !== detail.summary && (
                  <p className="text-xs leading-relaxed text-[#b9b2a7]">{detail.analysis.detailed_summary}</p>
                )}
                {detail.keywords.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 pt-1">
                    {detail.keywords.map((kw) => (
                      <span
                        key={kw}
                        className="rounded border border-[#332f29] bg-[#26231f] px-2 py-0.5 text-[11px] text-[#b9b2a7]"
                      >
                        {kw}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            ) : (
              <p className="text-xs leading-relaxed text-[#847d73]">
                No summary has been generated yet. Hikidashi never fabricates summaries — once caption,
                transcript, or OCR text is available, click <span className="text-[#f4f1ec]">Retry Process</span>{' '}
                to summarize locally using <span className="font-mono text-[#b9b2a7]">{detail.env.local_capabilities?.summary_provider || 'Ollama / Transformers.js'}</span>.
              </p>
            )}
          </section>

          {/* Section C: Transcript */}
          <section className="rounded-2xl border border-[#332f29] bg-[#1d1b18] p-5">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <FileText className="h-4 w-4 text-[#e87a3d]" />
                <h3 className="text-sm font-semibold text-[#f4f1ec]">Section C · Transcript</h3>
                {detail.asr_language && (
                  <span className="rounded border border-[#332f29] bg-[#151412] px-1.5 py-0.5 font-mono text-[10px] uppercase text-[#b9b2a7]">
                    {detail.asr_language}
                  </span>
                )}
              </div>
              {detail.segments.length > 0 && (
                <div className="relative">
                  <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#847d73]" />
                  <input
                    type="text"
                    value={transcriptQuery}
                    onChange={(e) => setTranscriptQuery(e.target.value)}
                    placeholder="Search transcript..."
                    className="rounded-lg border border-[#332f29] bg-[#151412] py-1 pl-8 pr-3 text-xs text-[#f4f1ec] outline-none focus:border-[#e87a3d]"
                  />
                </div>
              )}
            </div>

            {detail.segments.length > 0 ? (
              <div className="max-h-72 space-y-1.5 overflow-y-auto pr-1">
                {filteredSegments.map(([start, , text], idx) => (
                  <button
                    key={`${start}-${idx}`}
                    type="button"
                    onClick={() => seekTo(start)}
                    className="flex w-full items-start gap-3 rounded-lg border border-transparent bg-[#151412]/70 px-3 py-2 text-left text-xs transition hover:border-[#e87a3d]/40"
                  >
                    <span className="shrink-0 font-mono text-[11px] text-[#e87a3d]">
                      {formatTimestampMs(start)}
                    </span>
                    <span className="text-[#b9b2a7]">{text}</span>
                  </button>
                ))}
                {filteredSegments.length === 0 && (
                  <p className="py-3 text-center text-xs text-[#847d73]">No transcript lines match your search.</p>
                )}
              </div>
            ) : detail.transcript ? (
              <p className="whitespace-pre-wrap text-xs leading-relaxed text-[#b9b2a7]">{detail.transcript}</p>
            ) : (
              <p className="text-xs leading-relaxed text-[#847d73]">
                {detail.audio && detail.asr_language
                  ? `Audio analysed with ${detail.env.local_capabilities?.asr_provider || 'local Whisper'} — no clear spoken speech was detected in this WAV file.`
                  : detail.audio
                    ? `Audio track extracted with FFmpeg (16kHz mono WAV). Click Retry Process to transcribe locally with ${detail.env.local_capabilities?.asr_provider || 'Whisper'}.`
                    : 'No transcript available yet. Upload a local video to extract audio with FFmpeg and transcribe locally.'}
              </p>
            )}
          </section>

          {/* Section D: Visual Observations */}
          <section className="rounded-2xl border border-[#332f29] bg-[#1d1b18] p-5">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Eye className="h-4 w-4 text-[#e87a3d]" />
                <h3 className="text-sm font-semibold text-[#f4f1ec]">Section D · Visual Observations</h3>
              </div>
              {detail.env.local_capabilities?.ocr ? (
                <span className="rounded border border-[#4ea876]/40 bg-[#4ea876]/10 px-2 py-0.5 text-[11px] text-[#4ea876]">
                  {detail.env.local_capabilities.ocr_provider}
                </span>
              ) : (
                <span className="rounded border border-[#332f29] bg-[#151412] px-2 py-0.5 text-[11px] text-[#847d73]">
                  OCR unavailable
                </span>
              )}
            </div>

            {detail.ocr_observations.length > 0 ? (
              <div className="space-y-4">
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-5">
                  {detail.ocr_observations.map((obs, idx) => (
                    <button
                      key={`${obs.at_ms}-${idx}`}
                      type="button"
                      onClick={() => seekTo(obs.at_ms)}
                      className="group overflow-hidden rounded-xl border border-[#332f29] bg-[#151412] text-left transition hover:border-[#e87a3d]"
                    >
                      {obs.frame && (
                        <div className="aspect-[9/14] w-full overflow-hidden bg-black">
                          <img
                            src={obs.frame}
                            alt={`Frame at ${formatTimestampMs(obs.at_ms)}`}
                            className="h-full w-full object-cover transition group-hover:scale-105"
                          />
                        </div>
                      )}
                      <div className="px-2 py-1.5">
                        <div className="font-mono text-[10px] text-[#e87a3d]">
                          {formatTimestampMs(obs.at_ms)}
                        </div>
                        {obs.text && (
                          <p className="mt-0.5 line-clamp-2 text-[10px] text-[#b9b2a7]">{obs.text}</p>
                        )}
                      </div>
                    </button>
                  ))}
                </div>
                {detail.ocr_text && (
                  <div className="rounded-lg border border-[#332f29] bg-[#151412] p-3">
                    <div className="mb-1 text-[11px] font-medium text-[#847d73]">Merged On-Screen Text</div>
                    <p className="whitespace-pre-wrap text-xs text-[#b9b2a7]">{detail.ocr_text}</p>
                  </div>
                )}
              </div>
            ) : (
              <p className="text-xs leading-relaxed text-[#847d73]">
                No frames extracted yet. When local video media is uploaded or downloaded, FFmpeg extracts 5
                representative frames with timestamps, and Tesseract extracts burned-in on-screen text and URLs
                when installed.
              </p>
            )}
          </section>

          {/* Section E: Extracted Entities */}
          <section className="rounded-2xl border border-[#332f29] bg-[#1d1b18] p-5">
            <div className="mb-3 flex items-center gap-2">
              <Link2 className="h-4 w-4 text-[#e87a3d]" />
              <h3 className="text-sm font-semibold text-[#f4f1ec]">Section E · Extracted Entities</h3>
            </div>
            {entityGroups.length > 0 ? (
              <div className="grid gap-3 sm:grid-cols-2">
                {entityGroups.map((group) => (
                  <div key={group.label} className="rounded-xl border border-[#332f29] bg-[#151412] p-3">
                    <div className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-[#847d73]">
                      {group.label}
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {group.items.map((item) =>
                        group.isUrl ? (
                          <a
                            key={item}
                            href={item}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex max-w-full items-center gap-1 truncate rounded border border-[#e87a3d]/30 bg-[#e87a3d]/10 px-2 py-0.5 text-[11px] text-[#e87a3d] hover:underline"
                          >
                            <span className="truncate">{item}</span>
                            <ExternalLink className="h-2.5 w-2.5 shrink-0" />
                          </a>
                        ) : (
                          <span
                            key={item}
                            className="rounded border border-[#332f29] bg-[#26231f] px-2 py-0.5 text-[11px] text-[#f4f1ec]"
                          >
                            {item}
                          </span>
                        )
                      )}
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-xs leading-relaxed text-[#847d73]">
                No websites, @mentions, software apps, or hashtags found in the captured text yet. Entities are
                extracted deterministically directly from caption, transcript, and OCR text.
              </p>
            )}
          </section>

          {/* Section F: Tags & Collections */}
          <section className="rounded-2xl border border-[#332f29] bg-[#1d1b18] p-5">
            <div className="mb-4 flex items-center gap-2">
              <Layers className="h-4 w-4 text-[#e87a3d]" />
              <h3 className="text-sm font-semibold text-[#f4f1ec]">Section F · Tags & Collections</h3>
            </div>

            <div className="grid gap-5 sm:grid-cols-2">
              {/* Tags */}
              <div>
                <div className="mb-2 flex items-center gap-1.5 text-xs font-medium text-[#b9b2a7]">
                  <Tag className="h-3.5 w-3.5 text-[#e87a3d]" />
                  Tags
                </div>
                <div className="mb-2.5 flex flex-wrap gap-1.5">
                  {detail.primary_tag && (
                    <button
                      type="button"
                      onClick={() => onFilterTag(detail.primary_tag!)}
                      className="rounded-md bg-[#e87a3d]/15 px-2.5 py-1 text-xs font-medium text-[#e87a3d]"
                    >
                      {detail.primary_tag}
                    </button>
                  )}
                  {detail.user_tags.map((t) => (
                    <span
                      key={t}
                      className="inline-flex items-center gap-1 rounded-md border border-[#332f29] bg-[#26231f] px-2 py-1 text-xs text-[#f4f1ec]"
                    >
                      <button type="button" onClick={() => onFilterTag(t)} className="hover:text-[#e87a3d]">
                        {t}
                      </button>
                      <button
                        type="button"
                        onClick={() => removeTag(t)}
                        className="text-[#847d73] hover:text-[#d45a4f]"
                        title={`Remove ${t}`}
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </span>
                  ))}
                  {!detail.primary_tag && detail.user_tags.length === 0 && (
                    <span className="text-xs text-[#847d73]">No tags yet</span>
                  )}
                </div>
                <form onSubmit={addTag} className="flex gap-1.5">
                  <input
                    type="text"
                    value={tagInput}
                    onChange={(e) => setTagInput(e.target.value)}
                    placeholder="Add tag..."
                    maxLength={64}
                    className="min-w-0 flex-1 rounded-lg border border-[#332f29] bg-[#151412] px-2.5 py-1.5 text-xs text-[#f4f1ec] outline-none focus:border-[#e87a3d]"
                  />
                  <button
                    type="submit"
                    className="inline-flex items-center gap-1 rounded-lg bg-[#26231f] px-2.5 py-1.5 text-xs font-medium text-[#f4f1ec] hover:bg-[#332f29]"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Add
                  </button>
                </form>
              </div>

              {/* Collections */}
              <div>
                <div className="mb-2 flex items-center gap-1.5 text-xs font-medium text-[#b9b2a7]">
                  <FolderPlus className="h-3.5 w-3.5 text-[#e87a3d]" />
                  Collections
                </div>
                <div className="mb-2.5 flex flex-wrap gap-1.5">
                  {detail.collections.map((c) => (
                    <span
                      key={c}
                      className="inline-flex items-center gap-1 rounded-md border border-[#332f29] bg-[#26231f] px-2 py-1 text-xs text-[#f4f1ec]"
                    >
                      <button
                        type="button"
                        onClick={() => onFilterCollection(c)}
                        className="hover:text-[#e87a3d]"
                      >
                        {c}
                      </button>
                      <button
                        type="button"
                        onClick={() => removeCollection(c)}
                        className="text-[#847d73] hover:text-[#d45a4f]"
                        title={`Remove from ${c}`}
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </span>
                  ))}
                  {detail.collections.length === 0 && (
                    <span className="text-xs text-[#847d73]">Not in any collection</span>
                  )}
                </div>
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void addCollection(collectionInput);
                  }}
                  className="flex gap-1.5"
                >
                  <input
                    type="text"
                    list="hikidashi-collections"
                    value={collectionInput}
                    onChange={(e) => setCollectionInput(e.target.value)}
                    placeholder="Add to collection..."
                    maxLength={80}
                    className="min-w-0 flex-1 rounded-lg border border-[#332f29] bg-[#151412] px-2.5 py-1.5 text-xs text-[#f4f1ec] outline-none focus:border-[#e87a3d]"
                  />
                  <datalist id="hikidashi-collections">
                    {allCollections.map((c) => (
                      <option key={c} value={c} />
                    ))}
                  </datalist>
                  <button
                    type="submit"
                    className="inline-flex items-center gap-1 rounded-lg bg-[#26231f] px-2.5 py-1.5 text-xs font-medium text-[#f4f1ec] hover:bg-[#332f29]"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Add
                  </button>
                </form>
              </div>
            </div>
          </section>

          {/* Section G: Discovered Resources (Stage 2) */}
          <DiscoveredResourcesSection
            shortcode={detail.shortcode}
            onSeek={seekTo}
            onOpenResource={(id) => onOpenResource?.(id)}
          />
        </div>
      </div>
    </div>
  );
};
