import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Clock,
  ExternalLink,
  Film,
  Globe,
  Image as ImageIcon,
  Loader2,
  RefreshCw,
  RotateCcw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import type { CaptureRecord } from '../types';
import {
  clearMirroredTrash,
  removeMirroredCapture,
  restoreMirroredCapture,
} from '../lib/captureStore';

interface RecycleBinViewProps {
  onBackToExtractor: () => void;
  onOpenDetail: (captureId: number) => void;
  onCountChange?: (count: number) => void;
}

function formatDeletedAt(ts: number | null | undefined): string {
  if (!ts) return 'Unknown date';
  const ms = ts > 1e12 ? ts : ts * 1000;
  try {
    return new Date(ms).toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return 'Unknown date';
  }
}

function getDaysRemaining(deletedAt: number | null | undefined, retentionDays: number): number {
  if (!deletedAt) return retentionDays;
  const delSec = deletedAt > 1e12 ? Math.floor(deletedAt / 1000) : Math.floor(deletedAt);
  const remSec = delSec + retentionDays * 86400 - Math.floor(Date.now() / 1000);
  if (remSec <= 0) return 0;
  return Math.ceil(remSec / 86400);
}

const RETENTION_PRESETS = [1, 7, 14, 30, 60, 90];

export const RecycleBinView: React.FC<RecycleBinViewProps> = ({
  onBackToExtractor,
  onOpenDetail,
  onCountChange,
}) => {
  const [items, setItems] = useState<CaptureRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [query, setQuery] = useState('');
  const [autoDeleteDays, setAutoDeleteDays] = useState(30);
  const [draftDays, setDraftDays] = useState(30);
  const [savingPolicy, setSavingPolicy] = useState(false);
  const [purging, setPurging] = useState(false);
  const [confirmEmpty, setConfirmEmpty] = useState(false);
  const [emptying, setEmptying] = useState(false);
  const [busyIds, setBusyIds] = useState<Set<number>>(new Set());
  const [banner, setBanner] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [failedImages, setFailedImages] = useState<Set<string>>(new Set());

  const loadData = useCallback(async (isRefresh = false) => {
    if (isRefresh) setRefreshing(true);
    else setLoading(true);
    try {
      const [trashRes, settingsRes] = await Promise.all([
        fetch('/api/captures?trash=1&limit=500'),
        fetch('/api/captures/recycle-bin/settings'),
      ]);
      if (trashRes.ok) {
        const data = (await trashRes.json()) as { captures?: CaptureRecord[] };
        const rows = Array.isArray(data.captures) ? data.captures : [];
        setItems(rows);
        onCountChange?.(rows.length);
      }
      if (settingsRes.ok) {
        const s = (await settingsRes.json()) as { auto_delete_days?: number };
        if (typeof s.auto_delete_days === 'number' && s.auto_delete_days >= 1 && s.auto_delete_days <= 90) {
          setAutoDeleteDays(s.auto_delete_days);
          setDraftDays(s.auto_delete_days);
        }
      }
    } catch {
      setBanner({ kind: 'err', text: 'Could not load Recycle Bin data.' });
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [onCountChange]);

  useEffect(() => {
    void loadData(false);
  }, [loadData]);

  const handleSavePolicy = async (daysOverride?: number) => {
    const raw = typeof daysOverride === 'number' ? daysOverride : draftDays;
    const clamped = Math.max(1, Math.min(90, Math.round(Number(raw) || 30)));
    setDraftDays(clamped);
    setSavingPolicy(true);
    setBanner(null);
    try {
      const res = await fetch('/api/captures/recycle-bin/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ auto_delete_days: clamped }),
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        setBanner({ kind: 'err', text: err.error || 'Could not update retention policy.' });
        return;
      }
      const data = (await res.json()) as { auto_delete_days?: number };
      const saved = typeof data.auto_delete_days === 'number' ? data.auto_delete_days : clamped;
      setAutoDeleteDays(saved);
      setDraftDays(saved);
      setBanner({
        kind: 'ok',
        text: `Auto-delete policy saved: deleted items are permanently removed after ${saved} day${saved === 1 ? '' : 's'}.`,
      });
    } catch {
      setBanner({ kind: 'err', text: 'Network error saving retention policy.' });
    } finally {
      setSavingPolicy(false);
    }
  };

  const handlePurgeExpired = async () => {
    setPurging(true);
    setBanner(null);
    try {
      const res = await fetch('/api/captures/recycle-bin/purge', { method: 'POST' });
      const data = (await res.json().catch(() => ({}))) as {
        purged_count?: number;
        purged_items?: { id: number; capture_key: string; original_url: string | null }[];
        error?: string;
      };
      if (!res.ok) {
        setBanner({ kind: 'err', text: data.error || 'Failed to purge expired items.' });
        return;
      }
      if (Array.isArray(data.purged_items) && data.purged_items.length > 0) {
        await clearMirroredTrash(data.purged_items);
      }
      const count = data.purged_count ?? 0;
      setBanner({
        kind: 'ok',
        text:
          count > 0
            ? `Purged ${count} expired item${count === 1 ? '' : 's'} older than ${autoDeleteDays} day${autoDeleteDays === 1 ? '' : 's'}.`
            : `No expired items found (policy: ${autoDeleteDays} day${autoDeleteDays === 1 ? '' : 's'}).`,
      });
      await loadData(true);
    } catch {
      setBanner({ kind: 'err', text: 'Network error purging expired items.' });
    } finally {
      setPurging(false);
    }
  };

  const handleRestore = async (cap: CaptureRecord) => {
    if (busyIds.has(cap.id)) return;
    setBusyIds((prev) => new Set(prev).add(cap.id));
    setBanner(null);
    try {
      const res = await fetch(`/api/captures/${cap.id}/restore`, { method: 'POST' });
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        setBanner({ kind: 'err', text: err.error || 'Could not restore item.' });
        return;
      }
      await restoreMirroredCapture(cap.id, cap);
      setItems((prev) => {
        const next = prev.filter((r) => r.id !== cap.id);
        onCountChange?.(next.length);
        return next;
      });
      setBanner({ kind: 'ok', text: `Restored "${cap.display_title || cap.title || cap.original_url || `Item #${cap.id}`}" to Extractor.` });
    } catch {
      setBanner({ kind: 'err', text: 'Network error restoring item.' });
    } finally {
      setBusyIds((prev) => {
        const next = new Set(prev);
        next.delete(cap.id);
        return next;
      });
    }
  };

  const handlePermanentDelete = async (cap: CaptureRecord) => {
    if (busyIds.has(cap.id)) return;
    setBusyIds((prev) => new Set(prev).add(cap.id));
    setBanner(null);
    try {
      const res = await fetch(`/api/captures/${cap.id}?permanent=true`, { method: 'DELETE' });
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        setBanner({ kind: 'err', text: err.error || 'Could not permanently delete item.' });
        return;
      }
      await removeMirroredCapture(cap);
      setItems((prev) => {
        const next = prev.filter((r) => r.id !== cap.id);
        onCountChange?.(next.length);
        return next;
      });
      setBanner({ kind: 'ok', text: 'Item and its extracted files were permanently deleted.' });
    } catch {
      setBanner({ kind: 'err', text: 'Network error deleting item permanently.' });
    } finally {
      setBusyIds((prev) => {
        const next = new Set(prev);
        next.delete(cap.id);
        return next;
      });
    }
  };

  const handleEmptyAll = async () => {
    setConfirmEmpty(false);
    setEmptying(true);
    setBanner(null);
    try {
      const res = await fetch('/api/captures/recycle-bin', { method: 'DELETE' });
      const data = (await res.json().catch(() => ({}))) as {
        deleted_count?: number;
        deleted_items?: { id: number; capture_key: string; original_url: string | null }[];
        error?: string;
      };
      if (!res.ok) {
        setBanner({ kind: 'err', text: data.error || 'Failed to empty Recycle Bin.' });
        return;
      }
      await clearMirroredTrash([...items, ...(data.deleted_items || [])]);
      setItems([]);
      onCountChange?.(0);
      setBanner({
        kind: 'ok',
        text: `Emptied Recycle Bin (${data.deleted_count ?? items.length} item${(data.deleted_count ?? items.length) === 1 ? '' : 's'} permanently removed).`,
      });
    } catch {
      setBanner({ kind: 'err', text: 'Network error emptying Recycle Bin.' });
    } finally {
      setEmptying(false);
    }
  };

  const filteredItems = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items;
    return items.filter((c) => {
      const hay = [
        c.display_title,
        c.title,
        c.original_url,
        c.domain,
        c.platform,
        c.original_filename,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });
  }, [items, query]);

  const soonestExpiry = useMemo(() => {
    if (items.length === 0) return null;
    return Math.min(...items.map((it) => getDaysRemaining(it.deleted_at, autoDeleteDays)));
  }, [items, autoDeleteDays]);

  const dueNowCount = useMemo(
    () => items.filter((it) => getDaysRemaining(it.deleted_at, autoDeleteDays) === 0).length,
    [items, autoDeleteDays]
  );

  return (
    <div className="mx-auto max-w-6xl px-4 py-6 sm:px-6">
      {/* Header */}
      <div className="mb-6 flex flex-col gap-4 border-b border-[#2b2722] pb-5 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <button
            type="button"
            onClick={onBackToExtractor}
            className="mb-2 inline-flex items-center gap-1.5 text-xs font-medium text-[#9d9589] transition hover:text-[#e87a3d]"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Back to Extractor
          </button>
          <div className="flex items-center gap-2.5">
            <Trash2 className="h-5 w-5 text-[#e87a3d]" />
            <h1 className="text-2xl font-bold tracking-tight text-[#f4f1ec]">Recycle Bin</h1>
            <span className="rounded-md border border-[#332f29] bg-[#1d1b18] px-2 py-0.5 font-mono text-xs text-[#b9b2a7] tabular-nums">
              {items.length} {items.length === 1 ? 'item' : 'items'}
            </span>
          </div>
          <p className="mt-1 text-sm text-[#847d73]">
            Restore deleted captures or remove them permanently. Auto-delete runs automatically using your retention window below.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void loadData(true)}
            disabled={refreshing}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-[#332f29] bg-[#1d1b18] px-3 py-2 text-xs font-medium text-[#b9b2a7] transition hover:border-[#e87a3d]/60 hover:text-[#f4f1ec] disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          <button
            type="button"
            onClick={() => void handlePurgeExpired()}
            disabled={purging || items.length === 0}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-[#332f29] bg-[#1d1b18] px-3 py-2 text-xs font-medium text-[#f4f1ec] transition hover:border-[#e87a3d]/60 disabled:opacity-40"
          >
            {purging ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Clock className="h-3.5 w-3.5 text-[#e87a3d]" />}
            Purge Expired Now
          </button>
          <button
            type="button"
            onClick={() => setConfirmEmpty(true)}
            disabled={emptying || items.length === 0}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-[#d45a4f]/50 bg-[#d45a4f]/15 px-3 py-2 text-xs font-semibold text-[#ef877d] transition hover:bg-[#d45a4f]/25 disabled:opacity-40"
          >
            {emptying ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
            Empty Recycle Bin
          </button>
        </div>
      </div>

      {/* Inline Banner */}
      {banner && (
        <div
          className={`mb-5 flex items-center justify-between gap-3 rounded-xl border px-4 py-2.5 text-xs ${
            banner.kind === 'ok'
              ? 'border-[#4ea876]/40 bg-[#4ea876]/10 text-[#b7e4c7]'
              : 'border-[#d45a4f]/40 bg-[#d45a4f]/10 text-[#f3a69e]'
          }`}
        >
          <div className="flex items-center gap-2">
            {banner.kind === 'ok' ? (
              <CheckCircle2 className="h-4 w-4 shrink-0 text-[#4ea876]" />
            ) : (
              <AlertTriangle className="h-4 w-4 shrink-0 text-[#d45a4f]" />
            )}
            <span>{banner.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setBanner(null)}
            className="rounded p-0.5 text-[#9d9589] hover:text-[#f4f1ec]"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Inline Empty Confirmation */}
      {confirmEmpty && (
        <div className="mb-5 flex flex-col gap-3 rounded-xl border border-[#d45a4f]/50 bg-[#d45a4f]/10 p-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[#ef877d]" />
            <div className="text-xs text-[#f4f1ec]">
              <div className="font-semibold">Permanently delete all {items.length} item{items.length === 1 ? '' : 's'} in Recycle Bin?</div>
              <p className="mt-0.5 text-[#c8bfb4]">This removes records and extracted files from disk and cannot be undone.</p>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={() => setConfirmEmpty(false)}
              className="rounded-lg border border-[#332f29] bg-[#1d1b18] px-3 py-1.5 text-xs font-medium text-[#b9b2a7] hover:text-[#f4f1ec]"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => void handleEmptyAll()}
              className="rounded-lg bg-[#d45a4f] px-3 py-1.5 text-xs font-semibold text-[#151412] hover:bg-[#e06d62]"
            >
              Yes, Delete Forever
            </button>
          </div>
        </div>
      )}

      {/* Always-visible Summary Metrics */}
      <div className="mb-5 grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div className="rounded-xl border border-[#332f29] bg-[#1d1b18] px-4 py-3.5">
          <div className="text-[11px] font-medium uppercase tracking-wider text-[#847d73]">Items in Bin</div>
          <div className="mt-1 flex items-baseline gap-2">
            <span className="font-mono text-2xl font-bold text-[#f4f1ec] tabular-nums">{items.length}</span>
            {dueNowCount > 0 && (
              <span className="text-xs text-[#ef877d]">{dueNowCount} due for auto-delete</span>
            )}
          </div>
        </div>
        <div className="rounded-xl border border-[#332f29] bg-[#1d1b18] px-4 py-3.5">
          <div className="text-[11px] font-medium uppercase tracking-wider text-[#847d73]">Auto-Delete Window</div>
          <div className="mt-1 font-mono text-2xl font-bold text-[#e87a3d] tabular-nums">
            {autoDeleteDays} <span className="text-sm font-normal text-[#9d9589]">day{autoDeleteDays === 1 ? '' : 's'}</span>
          </div>
        </div>
        <div className="rounded-xl border border-[#332f29] bg-[#1d1b18] px-4 py-3.5">
          <div className="text-[11px] font-medium uppercase tracking-wider text-[#847d73]">Next Scheduled Purge</div>
          <div className="mt-1 font-mono text-2xl font-bold text-[#f4f1ec] tabular-nums">
            {soonestExpiry === null
              ? '—'
              : soonestExpiry === 0
                ? 'Due now'
                : `In ${soonestExpiry}d`}
          </div>
        </div>
      </div>

      {/* Always-visible Auto-Delete Retention Policy Card */}
      <section className="mb-6 rounded-2xl border border-[#332f29] bg-[#1d1b18] p-4 sm:p-5">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div className="max-w-xl">
            <h2 className="text-sm font-semibold text-[#f4f1ec]">Auto-Delete Retention Policy</h2>
            <p className="mt-0.5 text-xs text-[#847d73]">
              Choose how many days (1–90) deleted captures remain in the Recycle Bin before being automatically and permanently deleted.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {RETENTION_PRESETS.map((preset) => (
              <button
                key={preset}
                type="button"
                onClick={() => void handleSavePolicy(preset)}
                className={`rounded-md border px-2.5 py-1 font-mono text-xs transition ${
                  draftDays === preset && autoDeleteDays === preset
                    ? 'border-[#e87a3d] bg-[#e87a3d]/15 font-semibold text-[#e87a3d]'
                    : 'border-[#332f29] bg-[#151412] text-[#b9b2a7] hover:border-[#e87a3d]/50 hover:text-[#f4f1ec]'
                }`}
              >
                {preset}d
              </button>
            ))}
          </div>
        </div>

        <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-center">
          <div className="flex flex-1 items-center gap-3">
            <span className="font-mono text-[11px] text-[#847d73]">1d</span>
            <input
              type="range"
              min={1}
              max={90}
              value={draftDays}
              onChange={(e) => setDraftDays(Number(e.target.value))}
              aria-label="Auto-delete retention days"
              className="h-1.5 flex-1 cursor-pointer appearance-none rounded-lg bg-[#332f29] accent-[#e87a3d]"
            />
            <span className="font-mono text-[11px] text-[#847d73]">90d</span>
          </div>

          <div className="flex items-center gap-2">
            <label className="flex items-center gap-1.5 rounded-lg border border-[#332f29] bg-[#151412] px-2.5 py-1.5 text-xs text-[#b9b2a7]">
              <input
                type="number"
                min={1}
                max={90}
                value={draftDays}
                onChange={(e) => {
                  const v = Math.max(1, Math.min(90, Number(e.target.value) || 1));
                  setDraftDays(v);
                }}
                className="w-12 bg-transparent font-mono text-xs font-semibold text-[#f4f1ec] focus:outline-none"
              />
              <span>days</span>
            </label>
            <button
              type="button"
              onClick={() => void handleSavePolicy()}
              disabled={savingPolicy || draftDays === autoDeleteDays}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-[#e87a3d] px-3.5 py-1.5 text-xs font-semibold text-[#151412] transition hover:bg-[#f08b53] disabled:opacity-40"
            >
              {savingPolicy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              Save Policy
            </button>
          </div>
        </div>
      </section>

      {/* Search */}
      <div className="mb-4 flex items-center gap-3">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#847d73]" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search deleted items by title, URL, domain, or platform…"
            className="w-full rounded-xl border border-[#332f29] bg-[#1d1b18] py-2 pl-9 pr-9 text-xs text-[#f4f1ec] placeholder-[#716a60] focus:border-[#e87a3d]/70 focus:outline-none"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#847d73] hover:text-[#f4f1ec]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Deleted Items List */}
      {loading ? (
        <div className="flex items-center justify-center gap-2 rounded-2xl border border-[#332f29] bg-[#1d1b18] py-16 text-xs text-[#9d9589]">
          <Loader2 className="h-4 w-4 animate-spin text-[#e87a3d]" />
          Loading Recycle Bin…
        </div>
      ) : filteredItems.length === 0 ? (
        <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-[#332f29] bg-[#1d1b18]/50 px-6 py-16 text-center">
          <Trash2 className="h-8 w-8 text-[#5b554d]" />
          <h3 className="mt-3 text-sm font-semibold text-[#f4f1ec]">
            {items.length === 0 ? 'Recycle Bin is empty' : 'No matching deleted items'}
          </h3>
          <p className="mt-1 max-w-sm text-xs text-[#847d73]">
            {items.length === 0
              ? `Deleted captures appear here and are kept for ${autoDeleteDays} day${autoDeleteDays === 1 ? '' : 's'} before automatic permanent removal.`
              : 'Try clearing your search query to see all deleted items.'}
          </p>
          {items.length === 0 && (
            <button
              type="button"
              onClick={onBackToExtractor}
              className="mt-4 inline-flex items-center gap-1.5 rounded-lg border border-[#332f29] bg-[#1d1b18] px-3.5 py-2 text-xs font-medium text-[#f4f1ec] hover:border-[#e87a3d]/60"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              Return to Extractor
            </button>
          )}
        </div>
      ) : (
        <div className="space-y-2.5">
          {filteredItems.map((cap) => {
            const busy = busyIds.has(cap.id);
            const remDays = getDaysRemaining(cap.deleted_at, autoDeleteDays);
            const thumb = cap.thumbnail_url && !failedImages.has(cap.thumbnail_url) ? cap.thumbnail_url : null;
            const title = cap.display_title || cap.title || cap.original_filename || cap.original_url || `Capture #${cap.id}`;
            return (
              <div
                key={cap.id}
                onClick={() => onOpenDetail(cap.id)}
                className="group flex cursor-pointer flex-col gap-3 rounded-xl border border-[#332f29] bg-[#1d1b18] p-3.5 transition hover:border-[#4b443b] sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="flex min-w-0 items-center gap-3.5">
                  <div className="flex h-14 w-20 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-[#332f29] bg-[#151412]">
                    {thumb ? (
                      <img
                        src={thumb}
                        alt=""
                        className="h-full w-full object-cover opacity-80"
                        onError={() => setFailedImages((prev) => new Set(prev).add(thumb))}
                      />
                    ) : cap.has_video ? (
                      <Film className="h-5 w-5 text-[#716a60]" />
                    ) : (cap.kept_frames_count ?? 0) > 0 ? (
                      <ImageIcon className="h-5 w-5 text-[#716a60]" />
                    ) : (
                      <Globe className="h-5 w-5 text-[#716a60]" />
                    )}
                  </div>

                  <div className="min-w-0">
                    <div className="truncate text-sm font-semibold text-[#f4f1ec] group-hover:text-[#e87a3d]">
                      {title}
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] text-[#847d73]">
                      {cap.domain && <span className="font-mono text-[#b9b2a7]">{cap.domain}</span>}
                      {cap.platform && <span>{cap.platform}</span>}
                      <span>Deleted {formatDeletedAt(cap.deleted_at)}</span>
                    </div>
                    <div className="mt-1 flex items-center gap-2 text-[11px]">
                      <span
                        className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 font-mono text-[10px] ${
                          remDays === 0
                            ? 'border-[#d45a4f]/50 bg-[#d45a4f]/15 text-[#ef877d]'
                            : remDays <= 3
                              ? 'border-[#e87a3d]/50 bg-[#e87a3d]/15 text-[#f0a274]'
                              : 'border-[#332f29] bg-[#151412] text-[#9d9589]'
                        }`}
                      >
                        <Clock className="h-2.5 w-2.5" />
                        {remDays === 0 ? 'Due for auto-delete' : `Auto-deletes in ${remDays}d`}
                      </span>
                      {cap.original_url && (
                        <a
                          href={cap.original_url}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={(e) => e.stopPropagation()}
                          className="inline-flex items-center gap-1 text-[#847d73] hover:text-[#f4f1ec]"
                        >
                          <ExternalLink className="h-3 w-3" />
                          Source
                        </a>
                      )}
                    </div>
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-2 sm:pl-3">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={(e) => {
                      e.stopPropagation();
                      void handleRestore(cap);
                    }}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[#4ea876]/50 bg-[#4ea876]/15 px-3 py-1.5 text-xs font-semibold text-[#8ed8ac] transition hover:bg-[#4ea876]/25 disabled:opacity-40"
                  >
                    {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RotateCcw className="h-3.5 w-3.5" />}
                    Restore
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={(e) => {
                      e.stopPropagation();
                      void handlePermanentDelete(cap);
                    }}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[#d45a4f]/50 bg-[#d45a4f]/10 px-3 py-1.5 text-xs font-medium text-[#ef877d] transition hover:bg-[#d45a4f]/25 disabled:opacity-40"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    Delete Forever
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
