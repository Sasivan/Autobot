import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArchiveRestore,
  CheckCircle2,
  Clock,
  Download,
  ExternalLink,
  FileCode2,
  FileText,
  Film,
  Globe,
  Headphones,
  Image as ImageIcon,
  LayoutGrid,
  Link2,
  List,
  Loader2,
  MessageSquare,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  ShoppingBag,
  SlidersHorizontal,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  bootAndReconcileCaptures,
  clearMirroredTrash,
  exportCapturesBackupJson,
  importCapturesBackupJson,
  loadMirroredCaptures,
  mirrorCaptureRecord,
  removeMirroredCapture,
  restoreMirroredCapture,
  softDeleteMirroredCapture,
} from '../lib/captureStore';
import type { CaptureRecord, DetectedModality } from '../types';

interface ExtractorViewProps {
  onOpenDetail: (captureId: number) => void;
  onOpenAddLink: () => void;
  onOpenRecycleBin?: () => void;
  refreshNonce?: number;
}

type FilterKey =
  | 'all'
  | 'articles'
  | 'video'
  | 'images'
  | 'products'
  | 'social'
  | 'running'
  | 'attention'
  | 'trash';

type ViewMode = 'grid' | 'list';

const VIEW_MODE_STORAGE_KEY = 'hikidashi.extractor.viewMode';

const MODALITY_META: Record<
  DetectedModality,
  { label: string; icon: React.ComponentType<{ className?: string }>; cls: string }
> = {
  article: {
    label: 'Article',
    icon: FileText,
    cls: 'border-[#3a342c] bg-[#181613] text-[#d8d1c7]',
  },
  social_post: {
    label: 'Social',
    icon: MessageSquare,
    cls: 'border-[#e87a3d]/35 bg-[#e87a3d]/10 text-[#f3a072]',
  },
  product: {
    label: 'Product',
    icon: ShoppingBag,
    cls: 'border-[#d9a043]/35 bg-[#d9a043]/10 text-[#e7bb6f]',
  },
  video: {
    label: 'Video',
    icon: Film,
    cls: 'border-[#4ea876]/35 bg-[#4ea876]/10 text-[#72c697]',
  },
  audio: {
    label: 'Audio',
    icon: Headphones,
    cls: 'border-[#4ea876]/35 bg-[#4ea876]/10 text-[#72c697]',
  },
  images: {
    label: 'Images',
    icon: ImageIcon,
    cls: 'border-[#6ba4e8]/35 bg-[#6ba4e8]/10 text-[#8fbef2]',
  },
  document: {
    label: 'Document',
    icon: FileText,
    cls: 'border-[#b9b2a7]/30 bg-[#24211d] text-[#d8d1c7]',
  },
  repo: {
    label: 'Repository',
    icon: FileCode2,
    cls: 'border-[#b9b2a7]/30 bg-[#24211d] text-[#d8d1c7]',
  },
  links: {
    label: 'Links',
    icon: Link2,
    cls: 'border-[#3a342c] bg-[#181613] text-[#9d9589]',
  },
};

function extractDomain(capture: CaptureRecord): string {
  if (capture.domain && capture.domain.trim()) return capture.domain.trim().replace(/^www\./i, '');
  if (capture.original_url) {
    try {
      return new URL(capture.original_url).hostname.replace(/^www\./i, '');
    } catch {
      // fall through
    }
  }
  return capture.input_kind === 'file' ? 'Local File' : 'Saved Link';
}

function safeHttpUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  if (raw.startsWith('/')) return raw;
  try {
    const u = new URL(raw);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.toString() : null;
  } catch {
    return null;
  }
}

function formatRelativeTime(ts: number | null | undefined): string {
  if (!ts) return 'Just now';
  const sec = ts > 1e12 ? Math.floor(ts / 1000) : Math.floor(ts);
  const diff = Math.max(0, Math.floor(Date.now() / 1000) - sec);
  if (diff < 45) return 'Just now';
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  if (diff < 86400 * 7) return `${Math.floor(diff / 86400)}d ago`;
  const d = new Date(sec * 1000);
  return d.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

function inferModalities(cap: CaptureRecord): DetectedModality[] {
  if (Array.isArray(cap.detected_modalities) && cap.detected_modalities.length > 0) {
    const seen = new Set<DetectedModality>();
    const out: DetectedModality[] = [];
    for (const raw of cap.detected_modalities) {
      const normalized = (String(raw) === 'text' ? 'article' : raw) as DetectedModality;
      if (normalized in MODALITY_META && !seen.has(normalized)) {
        seen.add(normalized);
        out.push(normalized);
      }
    }
    if (out.length > 0) return out;
  }
  const mods: DetectedModality[] = [];
  if (cap.has_product) mods.push('product');
  if (cap.has_video || cap.source_type === 'video') mods.push('video');
  if (cap.has_audio || cap.source_type === 'audio') mods.push('audio');
  if ((cap.kept_frames_count ?? 0) > 0 || cap.source_type === 'image' || cap.thumbnail_url) {
    mods.push('images');
  }
  if (cap.source_type === 'social_post' || cap.source_type === 'social_profile') mods.push('social_post');
  else if (cap.source_type === 'repository') mods.push('repo');
  else if (cap.source_type === 'document') mods.push('document');
  else if (cap.source_type === 'article' || cap.source_type === 'website') mods.push('article');
  return mods;
}

function statusMeta(cap: CaptureRecord, isRetrying: boolean): {
  kind: 'running' | 'ready' | 'partial' | 'failed' | 'idle';
  label: string;
  cls: string;
} {
  if (isRetrying || cap.latest_run_status === 'running' || cap.latest_run_status === 'queued') {
    return {
      kind: 'running',
      label: 'Processing...',
      cls: 'border-[#e87a3d]/50 bg-[#151412]/90 text-[#f3a072]',
    };
  }
  if (cap.latest_run_status === 'completed') {
    return {
      kind: 'ready',
      label: 'Ready',
      cls: 'border-[#4ea876]/45 bg-[#151412]/90 text-[#72c697]',
    };
  }
  if (cap.latest_run_status === 'partial') {
    return {
      kind: 'partial',
      label: 'Partial',
      cls: 'border-[#d9a043]/45 bg-[#151412]/90 text-[#e7bb6f]',
    };
  }
  if (cap.latest_run_status === 'failed' || cap.latest_run_status === 'blocked') {
    return {
      kind: 'failed',
      label: 'Failed',
      cls: 'border-[#d45a4f]/50 bg-[#151412]/90 text-[#ef877d]',
    };
  }
  return {
    kind: 'idle',
    label: 'Queued',
    cls: 'border-[#332f29] bg-[#151412]/90 text-[#b9b2a7]',
  };
}

function domainAccentColor(domain: string): string {
  let hash = 0;
  for (let i = 0; i < domain.length; i += 1) {
    hash = (hash * 31 + domain.charCodeAt(i)) | 0;
  }
  const palette = ['#e87a3d', '#4ea876', '#d9a043', '#6ba4e8', '#c979a8', '#7fb5b5'];
  return palette[Math.abs(hash) % palette.length];
}

export const ExtractorView: React.FC<ExtractorViewProps> = ({
  onOpenDetail,
  onOpenAddLink,
  onOpenRecycleBin,
  refreshNonce = 0,
}) => {
  const [captures, setCaptures] = useState<CaptureRecord[]>([]);
  const [trashedCaptures, setTrashedCaptures] = useState<CaptureRecord[]>([]);
  const [recycleBinCount, setRecycleBinCount] = useState<number>(0);
  const [autoDeleteDays, setAutoDeleteDays] = useState<number>(30);
  const [draftAutoDeleteDays, setDraftAutoDeleteDays] = useState<number>(30);
  const [savingRetention, setSavingRetention] = useState(false);
  const [showTrashSettings, setShowTrashSettings] = useState(false);
  const [confirmEmptyBin, setConfirmEmptyBin] = useState(false);
  const [busyIds, setBusyIds] = useState<Set<number>>(() => new Set());
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [query, setQuery] = useState('');
  const [activeFilter, setActiveFilter] = useState<FilterKey>('all');
  const [viewMode, setViewMode] = useState<ViewMode>(() => {
    try {
      return window.localStorage.getItem(VIEW_MODE_STORAGE_KEY) === 'list' ? 'list' : 'grid';
    } catch {
      return 'grid';
    }
  });
  const [failedImages, setFailedImages] = useState<Set<string>>(() => new Set());
  const [retryingIds, setRetryingIds] = useState<Set<number>>(() => new Set());
  const [banner, setBanner] = useState<{ kind: 'info' | 'ok' | 'err'; text: string } | null>(null);
  const importInputRef = useRef<HTMLInputElement | null>(null);
  const hasLoadedRef = useRef(false);

  const loadTrashSettings = useCallback(async () => {
    try {
      const res = await fetch('/api/captures/recycle-bin/settings');
      if (res.ok) {
        const json = (await res.json()) as { auto_delete_days?: number };
        const d = Number(json.auto_delete_days);
        if (Number.isFinite(d) && d >= 1 && d <= 90) {
          setAutoDeleteDays(d);
          setDraftAutoDeleteDays(d);
        }
      }
    } catch {
      // ignore settings fetch failure
    }
  }, []);

  const loadTrash = useCallback(async () => {
    try {
      const { captures: trashRows, summary } = await bootAndReconcileCaptures({ trash: true });
      setTrashedCaptures(trashRows);
      setRecycleBinCount(summary?.recycle_bin_count ?? trashRows.length);
    } catch {
      const cachedTrash = await loadMirroredCaptures(true);
      setTrashedCaptures(cachedTrash);
      setRecycleBinCount(cachedTrash.length);
    }
  }, []);

  const loadAll = useCallback(async (silent = false) => {
    if (!silent) setRefreshing(true);
    try {
      if (!hasLoadedRef.current) {
        const cached = await loadMirroredCaptures(false);
        if (cached.length > 0) {
          setCaptures(cached);
          setLoading(false);
        }
      }
      const { captures: merged, summary, restoredCount } = await bootAndReconcileCaptures({ trash: false });
      hasLoadedRef.current = true;
      setCaptures(merged);
      if (typeof summary?.recycle_bin_count === 'number') {
        setRecycleBinCount(summary.recycle_bin_count);
      }
      if (restoredCount > 0) {
        setBanner({
          kind: 'info',
          text: `Restored ${restoredCount} saved item${restoredCount === 1 ? '' : 's'} from local browser cache.`,
        });
      }
    } catch {
      // keep currently rendered captures if network fails
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void loadAll(false);
    void loadTrashSettings();
  }, [refreshNonce, loadAll, loadTrashSettings]);

  useEffect(() => {
    if (activeFilter === 'trash') {
      void loadTrash();
    }
  }, [activeFilter, loadTrash]);

  const hasActiveRuns = useMemo(
    () =>
      captures.some(
        (c) => c.latest_run_status === 'running' || c.latest_run_status === 'queued' || retryingIds.has(c.id)
      ),
    [captures, retryingIds]
  );

  useEffect(() => {
    if (!hasActiveRuns) return;
    const timer = window.setInterval(() => {
      void loadAll(true);
    }, 2500);
    return () => window.clearInterval(timer);
  }, [hasActiveRuns, loadAll]);

  const changeViewMode = (mode: ViewMode) => {
    setViewMode(mode);
    try {
      window.localStorage.setItem(VIEW_MODE_STORAGE_KEY, mode);
    } catch {
      // ignore storage errors
    }
  };

  const handleRetry = async (e: React.MouseEvent, cap: CaptureRecord) => {
    e.stopPropagation();
    if (retryingIds.has(cap.id)) return;
    setRetryingIds((prev) => new Set(prev).add(cap.id));
    setCaptures((prev) =>
      prev.map((row) =>
        row.id === cap.id ? { ...row, latest_run_status: 'running' } : row
      )
    );
    void mirrorCaptureRecord({ ...cap, latest_run_status: 'running' });

    try {
      await fetch(`/api/pipeline/run/${cap.id}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ force: true, trigger: 'manual_retry' }),
      });
    } catch {
      // status polling / refresh will pick up actual outcome
    } finally {
      setRetryingIds((prev) => {
        const next = new Set(prev);
        next.delete(cap.id);
        return next;
      });
      void loadAll(true);
    }
  };

  const handleSoftDelete = async (e: React.MouseEvent, cap: CaptureRecord) => {
    e.stopPropagation();
    if (busyIds.has(cap.id)) return;
    setBusyIds((prev) => new Set(prev).add(cap.id));
    const nowSec = Math.floor(Date.now() / 1000);
    setCaptures((prev) => prev.filter((r) => r.id !== cap.id));
    setTrashedCaptures((prev) => [{ ...cap, deleted_at: nowSec }, ...prev.filter((r) => r.id !== cap.id)]);
    setRecycleBinCount((n) => n + 1);
    try {
      const res = await fetch(`/api/captures/${cap.id}`, { method: 'DELETE' });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        setBanner({ kind: 'err', text: err.error || `Could not move item to Recycle Bin.` });
        await loadAll(true);
        return;
      }
      await softDeleteMirroredCapture(cap.id, nowSec);
      setBanner({
        kind: 'ok',
        text: `Moved to Recycle Bin. Auto-deletes after ${autoDeleteDays} day${autoDeleteDays === 1 ? '' : 's'}.`,
      });
    } catch {
      setBanner({ kind: 'err', text: 'Network error moving item to Recycle Bin.' });
      await loadAll(true);
    } finally {
      setBusyIds((prev) => {
        const next = new Set(prev);
        next.delete(cap.id);
        return next;
      });
    }
  };

  const handleRestore = async (e: React.MouseEvent, cap: CaptureRecord) => {
    e.stopPropagation();
    if (busyIds.has(cap.id)) return;
    setBusyIds((prev) => new Set(prev).add(cap.id));
    try {
      const res = await fetch(`/api/captures/${cap.id}/restore`, { method: 'POST' });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        setBanner({ kind: 'err', text: err.error || 'Could not restore item.' });
        return;
      }
      await restoreMirroredCapture(cap.id, cap);
      setTrashedCaptures((prev) => prev.filter((r) => r.id !== cap.id));
      setRecycleBinCount((n) => Math.max(0, n - 1));
      setBanner({ kind: 'ok', text: 'Restored item back to Extractor.' });
      void loadAll(true);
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

  const handlePermanentDelete = async (e: React.MouseEvent, cap: CaptureRecord) => {
    e.stopPropagation();
    if (busyIds.has(cap.id)) return;
    setBusyIds((prev) => new Set(prev).add(cap.id));
    try {
      const res = await fetch(`/api/captures/${cap.id}?permanent=true`, { method: 'DELETE' });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        setBanner({ kind: 'err', text: err.error || 'Could not delete item permanently.' });
        return;
      }
      await removeMirroredCapture(cap);
      setTrashedCaptures((prev) => prev.filter((r) => r.id !== cap.id));
      setRecycleBinCount((n) => Math.max(0, n - 1));
      setBanner({ kind: 'ok', text: 'Permanently deleted item and extracted files.' });
    } catch {
      setBanner({ kind: 'err', text: 'Network error deleting item.' });
    } finally {
      setBusyIds((prev) => {
        const next = new Set(prev);
        next.delete(cap.id);
        return next;
      });
    }
  };

  const handleEmptyRecycleBin = async () => {
    setConfirmEmptyBin(false);
    setRefreshing(true);
    try {
      const res = await fetch('/api/captures/recycle-bin', { method: 'DELETE' });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        setBanner({ kind: 'err', text: err.error || 'Failed to empty Recycle Bin.' });
        return;
      }
      const data = (await res.json().catch(() => ({}))) as {
        deleted_count?: number;
        deleted_items?: { id: number; capture_key: string; original_url: string | null }[];
      };
      await clearMirroredTrash([...trashedCaptures, ...(data.deleted_items || [])]);
      setTrashedCaptures([]);
      setRecycleBinCount(0);
      setBanner({
        kind: 'ok',
        text: `Emptied Recycle Bin (${data.deleted_count ?? trashedCaptures.length} deleted).`,
      });
    } catch {
      setBanner({ kind: 'err', text: 'Network error emptying Recycle Bin.' });
    } finally {
      setRefreshing(false);
    }
  };

  const handleSaveAutoDeleteDays = async (daysVal: number) => {
    const clamped = Math.max(1, Math.min(90, Math.round(daysVal)));
    setSavingRetention(true);
    try {
      const res = await fetch('/api/captures/recycle-bin/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ auto_delete_days: clamped }),
      });
      if (!res.ok) {
        setBanner({ kind: 'err', text: 'Retention must be between 1 and 90 days.' });
        return;
      }
      const data = (await res.json()) as { auto_delete_days: number };
      setAutoDeleteDays(data.auto_delete_days);
      setDraftAutoDeleteDays(data.auto_delete_days);
      setBanner({
        kind: 'ok',
        text: `Recycle Bin auto-delete set to ${data.auto_delete_days} day${data.auto_delete_days === 1 ? '' : 's'}.`,
      });
    } catch {
      setBanner({ kind: 'err', text: 'Could not save auto-delete setting.' });
    } finally {
      setSavingRetention(false);
    }
  };

  const handlePurgeExpiredNow = async () => {
    setSavingRetention(true);
    try {
      const res = await fetch('/api/captures/recycle-bin/purge', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ days: autoDeleteDays }),
      });
      if (res.ok) {
        const data = (await res.json()) as {
          purged_count?: number;
          purged_items?: { id: number; capture_key: string; original_url: string | null }[];
        };
        if (Array.isArray(data.purged_items) && data.purged_items.length > 0) {
          await clearMirroredTrash(data.purged_items);
        }
        setBanner({
          kind: 'ok',
          text:
            (data.purged_count || 0) > 0
              ? `Purged ${data.purged_count} expired item${data.purged_count === 1 ? '' : 's'}.`
              : `No items older than ${autoDeleteDays} day${autoDeleteDays === 1 ? '' : 's'} to purge.`,
        });
        await loadTrash();
      }
    } finally {
      setSavingRetention(false);
    }
  };

  const handleExport = async () => {
    try {
      const jsonText = await exportCapturesBackupJson();
      const blob = new Blob([jsonText], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      const stamp = new Date().toISOString().slice(0, 10);
      a.href = url;
      a.download = `hikidashi-extractor-backup-${stamp}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setBanner({ kind: 'ok', text: 'Backup exported cleanly.' });
    } catch (err) {
      setBanner({
        kind: 'err',
        text: `Export failed: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const { imported, skipped } = await importCapturesBackupJson(text);
      setBanner({
        kind: 'ok',
        text: `Backup imported: ${imported} added, ${skipped} already present.`,
      });
      await loadAll(false);
    } catch (err) {
      setBanner({
        kind: 'err',
        text: `Import failed: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  };

  const filterCounts = useMemo(() => {
    const counts: Record<FilterKey, number> = {
      all: captures.length,
      articles: 0,
      video: 0,
      images: 0,
      products: 0,
      social: 0,
      running: 0,
      attention: 0,
      trash: recycleBinCount,
    };
    for (const c of captures) {
      const mods = inferModalities(c);
      if (mods.includes('article') || c.source_type === 'article' || c.source_type === 'website') {
        counts.articles += 1;
      }
      if (c.has_video || mods.includes('video') || c.source_type === 'video') {
        counts.video += 1;
      }
      if (
        (c.kept_frames_count ?? 0) > 0 ||
        Boolean(c.thumbnail_url) ||
        mods.includes('images') ||
        c.source_type === 'image'
      ) {
        counts.images += 1;
      }
      if (c.has_product || mods.includes('product')) {
        counts.products += 1;
      }
      if (
        mods.includes('social_post') ||
        c.source_type === 'social_post' ||
        c.source_type === 'social_profile'
      ) {
        counts.social += 1;
      }
      if (c.latest_run_status === 'running' || c.latest_run_status === 'queued' || retryingIds.has(c.id)) {
        counts.running += 1;
      }
      if (
        c.latest_run_status === 'failed' ||
        c.latest_run_status === 'blocked' ||
        c.latest_run_status === 'partial' ||
        (c.unresolved_errors_count ?? 0) > 0
      ) {
        counts.attention += 1;
      }
    }
    return counts;
  }, [captures, retryingIds, recycleBinCount]);

  const filteredCaptures = useMemo(() => {
    const q = query.trim().toLowerCase();
    const pool = activeFilter === 'trash' ? trashedCaptures : captures;
    return pool.filter((c) => {
      const mods = inferModalities(c);
      if (activeFilter === 'articles') {
        if (!(mods.includes('article') || c.source_type === 'article' || c.source_type === 'website')) {
          return false;
        }
      } else if (activeFilter === 'video') {
        if (!(c.has_video || mods.includes('video') || c.source_type === 'video')) return false;
      } else if (activeFilter === 'images') {
        if (
          !(
            (c.kept_frames_count ?? 0) > 0 ||
            Boolean(c.thumbnail_url) ||
            mods.includes('images') ||
            c.source_type === 'image'
          )
        ) {
          return false;
        }
      } else if (activeFilter === 'products') {
        if (!(c.has_product || mods.includes('product'))) return false;
      } else if (activeFilter === 'social') {
        if (
          !(
            mods.includes('social_post') ||
            c.source_type === 'social_post' ||
            c.source_type === 'social_profile'
          )
        ) {
          return false;
        }
      } else if (activeFilter === 'running') {
        if (!(c.latest_run_status === 'running' || c.latest_run_status === 'queued' || retryingIds.has(c.id))) {
          return false;
        }
      } else if (activeFilter === 'attention') {
        if (
          !(
            c.latest_run_status === 'failed' ||
            c.latest_run_status === 'blocked' ||
            c.latest_run_status === 'partial' ||
            (c.unresolved_errors_count ?? 0) > 0
          )
        ) {
          return false;
        }
      }

      if (!q) return true;
      const haystack = [
        c.display_title,
        c.title,
        c.original_url,
        c.original_filename,
        c.domain,
        c.platform,
        c.summary,
        c.notes,
        ...mods,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [captures, trashedCaptures, activeFilter, query, retryingIds]);

  const filterOptions: { key: FilterKey; label: string }[] = [
    { key: 'all', label: 'All' },
    { key: 'articles', label: 'Articles' },
    { key: 'video', label: 'With Video' },
    { key: 'images', label: 'With Images' },
    { key: 'products', label: 'Products' },
    { key: 'social', label: 'Social' },
    { key: 'running', label: 'Running' },
    { key: 'attention', label: 'Needs Attention' },
  ];

  const daysUntilPurge = (deletedAt: number | null | undefined): string => {
    if (!deletedAt) return `Auto-deletes in ${autoDeleteDays}d`;
    const delSec = deletedAt > 1e12 ? Math.floor(deletedAt / 1000) : Math.floor(deletedAt);
    const expiresSec = delSec + autoDeleteDays * 86400;
    const remSec = expiresSec - Math.floor(Date.now() / 1000);
    if (remSec <= 0) return 'Due for auto-delete';
    const remDays = Math.ceil(remSec / 86400);
    return `Auto-deletes in ${remDays}d`;
  };

  const markImageFailed = (src: string) => {
    setFailedImages((prev) => {
      if (prev.has(src)) return prev;
      const next = new Set(prev);
      next.add(src);
      return next;
    });
  };

  return (
    <div className="mx-auto max-w-7xl px-4 py-6 sm:px-6">
      {/* Header */}
      <div className="mb-6 flex flex-col gap-4 border-b border-[#2b2722] pb-5 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <div className="flex items-center gap-2.5">
            <h1 className="text-2xl font-bold tracking-tight text-[#f4f1ec]">Extractor</h1>
            <span className="rounded-md border border-[#332f29] bg-[#1d1b18] px-2 py-0.5 font-mono text-xs text-[#b9b2a7] tabular-nums">
              {captures.length} {captures.length === 1 ? 'item' : 'items'}
            </span>
          </div>
          <p className="mt-1 text-sm text-[#847d73]">
            Captured links, pages, social posts, products, videos, and files — automatically extracted and preserved.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            ref={importInputRef}
            type="file"
            accept=".json,application/json"
            className="hidden"
            onChange={(e) => void handleImportFile(e)}
          />
          <button
            type="button"
            onClick={() => void handleExport()}
            className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#332f29] bg-[#1d1b18] px-3 py-2 text-xs font-medium text-[#b9b2a7] transition hover:border-[#e87a3d]/60 hover:text-[#f4f1ec]"
          >
            <Download className="h-3.5 w-3.5" />
            Export JSON
          </button>
          <button
            type="button"
            onClick={() => importInputRef.current?.click()}
            className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#332f29] bg-[#1d1b18] px-3 py-2 text-xs font-medium text-[#b9b2a7] transition hover:border-[#e87a3d]/60 hover:text-[#f4f1ec]"
          >
            <Upload className="h-3.5 w-3.5" />
            Import JSON
          </button>
          <button
            type="button"
            disabled={refreshing}
            onClick={() => void loadAll(false)}
            title="Refresh list"
            className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#332f29] bg-[#1d1b18] px-3 py-2 text-xs font-medium text-[#b9b2a7] transition hover:border-[#e87a3d]/60 hover:text-[#f4f1ec] disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          <button
            type="button"
            onClick={() => (onOpenRecycleBin ? onOpenRecycleBin() : setActiveFilter('trash'))}
            title="Open Recycle Bin page (restore or manage 1–90 day auto-delete)"
            className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#332f29] bg-[#1d1b18] px-3 py-2 text-xs font-medium text-[#b9b2a7] transition hover:border-[#e87a3d]/60 hover:text-[#f4f1ec]"
          >
            <Trash2 className="h-3.5 w-3.5 text-[#e87a3d]" />
            Recycle Bin
            {recycleBinCount > 0 && (
              <span className="rounded bg-[#e87a3d]/20 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[#f3a072] tabular-nums">
                {recycleBinCount}
              </span>
            )}
          </button>
          <button
            type="button"
            onClick={onOpenAddLink}
            className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg bg-[#e87a3d] px-3.5 py-2 text-xs font-semibold text-[#151412] transition hover:bg-[#f08b53]"
          >
            <Plus className="h-3.5 w-3.5" />
            Add Link
          </button>
        </div>
      </div>

      {/* Feedback Banner */}
      {banner && (
        <div
          role="status"
          className={`mb-5 flex items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-xs ${
            banner.kind === 'ok'
              ? 'border-[#4ea876]/40 bg-[#4ea876]/10 text-[#72c697]'
              : banner.kind === 'err'
                ? 'border-[#d45a4f]/40 bg-[#d45a4f]/10 text-[#ef877d]'
                : 'border-[#6ba4e8]/40 bg-[#6ba4e8]/10 text-[#9ac6f5]'
          }`}
        >
          <div className="flex items-center gap-2">
            {banner.kind === 'ok' ? (
              <CheckCircle2 className="h-4 w-4 shrink-0" />
            ) : (
              <AlertTriangle className="h-4 w-4 shrink-0" />
            )}
            <span>{banner.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setBanner(null)}
            className="rounded p-1 opacity-75 hover:opacity-100"
            aria-label="Dismiss"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Search + Filter Bar + Grid/List Toggle */}
      <div className="mb-6 space-y-3">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#847d73]" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search title, URL, domain, summary, or tags..."
              className="w-full rounded-xl border border-[#332f29] bg-[#1d1b18] py-2.5 pl-9 pr-9 text-sm text-[#f4f1ec] placeholder:text-[#847d73] outline-none transition focus:border-[#e87a3d]"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-1 text-[#847d73] hover:text-[#f4f1ec]"
                aria-label="Clear search"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          <div className="inline-flex shrink-0 items-center self-start rounded-xl border border-[#332f29] bg-[#1d1b18] p-1 sm:self-auto">
            <button
              type="button"
              onClick={() => changeViewMode('grid')}
              aria-pressed={viewMode === 'grid'}
              className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition ${
                viewMode === 'grid'
                  ? 'bg-[#e87a3d]/15 text-[#e87a3d]'
                  : 'text-[#847d73] hover:text-[#f4f1ec]'
              }`}
            >
              <LayoutGrid className="h-3.5 w-3.5" />
              Grid
            </button>
            <button
              type="button"
              onClick={() => changeViewMode('list')}
              aria-pressed={viewMode === 'list'}
              className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition ${
                viewMode === 'list'
                  ? 'bg-[#e87a3d]/15 text-[#e87a3d]'
                  : 'text-[#847d73] hover:text-[#f4f1ec]'
              }`}
            >
              <List className="h-3.5 w-3.5" />
              List
            </button>
          </div>
        </div>

        {/* Modality / Status Filters + Recycle Bin */}
        <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
          {filterOptions.map((opt) => {
            const count = filterCounts[opt.key];
            const active = activeFilter === opt.key;
            return (
              <button
                key={opt.key}
                type="button"
                onClick={() => setActiveFilter(opt.key)}
                className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
                  active
                    ? 'border-[#e87a3d] bg-[#e87a3d]/15 text-[#f4f1ec]'
                    : 'border-[#332f29] bg-[#1d1b18] text-[#9d9589] hover:border-[#4b453c] hover:text-[#f4f1ec]'
                }`}
              >
                <span>{opt.label}</span>
                <span
                  className={`font-mono text-[10px] tabular-nums ${
                    active ? 'text-[#e87a3d]' : 'text-[#6f685f]'
                  }`}
                >
                  {count}
                </span>
              </button>
            );
          })}

          <div className="mx-1 h-5 w-px shrink-0 bg-[#332f29]" />

          <button
            type="button"
            onClick={() => setActiveFilter('trash')}
            className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
              activeFilter === 'trash'
                ? 'border-[#d45a4f] bg-[#d45a4f]/15 text-[#f4f1ec]'
                : 'border-[#332f29] bg-[#1d1b18] text-[#9d9589] hover:border-[#d45a4f]/60 hover:text-[#ef877d]'
            }`}
          >
            <Trash2 className="h-3.5 w-3.5" />
            <span>Recycle Bin</span>
            <span
              className={`font-mono text-[10px] tabular-nums ${
                activeFilter === 'trash' ? 'text-[#ef877d]' : 'text-[#6f685f]'
              }`}
            >
              {recycleBinCount}
            </span>
          </button>
        </div>

        {/* Recycle Bin Management & Auto-Delete Settings Bar */}
        {activeFilter === 'trash' && (
          <div className="rounded-2xl border border-[#d45a4f]/30 bg-[#1d1b18] p-4">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex items-start gap-2.5">
                <Trash2 className="mt-0.5 h-4 w-4 shrink-0 text-[#ef877d]" />
                <div>
                  <div className="text-xs font-semibold text-[#f4f1ec]">
                    Recycle Bin ({trashedCaptures.length})
                  </div>
                  <p className="mt-0.5 text-[11px] text-[#9d9589]">
                    Deleted items stay recoverable here and automatically delete permanently after{' '}
                    <span className="font-semibold text-[#f4f1ec]">{autoDeleteDays}</span>{' '}
                    day{autoDeleteDays === 1 ? '' : 's'}.
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowTrashSettings((v) => !v)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[#332f29] bg-[#151412] px-3 py-1.5 text-xs font-medium text-[#b9b2a7] hover:border-[#e87a3d]/60 hover:text-[#f4f1ec]"
                >
                  <SlidersHorizontal className="h-3.5 w-3.5" />
                  Auto-delete: {autoDeleteDays}d
                </button>
                {trashedCaptures.length > 0 && !confirmEmptyBin && (
                  <button
                    type="button"
                    onClick={() => setConfirmEmptyBin(true)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[#d45a4f]/45 bg-[#d45a4f]/10 px-3 py-1.5 text-xs font-medium text-[#ef877d] hover:bg-[#d45a4f]/20"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    Empty Recycle Bin
                  </button>
                )}
                {confirmEmptyBin && (
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setConfirmEmptyBin(false)}
                      className="rounded-lg border border-[#332f29] bg-[#151412] px-2.5 py-1.5 text-xs text-[#b9b2a7]"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleEmptyRecycleBin()}
                      className="rounded-lg bg-[#d45a4f] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#e16b60]"
                    >
                      Confirm Empty
                    </button>
                  </div>
                )}
              </div>
            </div>

            {showTrashSettings && (
              <div className="mt-3 flex flex-col gap-3 border-t border-[#2b2722] pt-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex flex-1 flex-wrap items-center gap-3 text-xs">
                  <label htmlFor="recycle-retention-range" className="font-medium text-[#d8d1c7]">
                    Auto-delete after (1–90 days):
                  </label>
                  <input
                    id="recycle-retention-range"
                    type="range"
                    min={1}
                    max={90}
                    value={draftAutoDeleteDays}
                    onChange={(e) => setDraftAutoDeleteDays(Number(e.target.value))}
                    className="w-40 accent-[#e87a3d]"
                  />
                  <input
                    type="number"
                    min={1}
                    max={90}
                    value={draftAutoDeleteDays}
                    onChange={(e) => {
                      const v = Number(e.target.value);
                      if (Number.isFinite(v)) {
                        setDraftAutoDeleteDays(Math.max(1, Math.min(90, Math.round(v))));
                      }
                    }}
                    className="w-16 rounded-lg border border-[#332f29] bg-[#151412] px-2 py-1 text-center font-mono text-xs text-[#f4f1ec] outline-none focus:border-[#e87a3d]"
                  />
                  <span className="text-[#847d73]">days</span>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={savingRetention}
                    onClick={() => void handlePurgeExpiredNow()}
                    className="rounded-lg border border-[#332f29] bg-[#151412] px-3 py-1.5 text-xs font-medium text-[#b9b2a7] hover:text-[#f4f1ec] disabled:opacity-50"
                  >
                    Purge Expired Now
                  </button>
                  <button
                    type="button"
                    disabled={savingRetention || draftAutoDeleteDays === autoDeleteDays}
                    onClick={() => void handleSaveAutoDeleteDays(draftAutoDeleteDays)}
                    className="rounded-lg bg-[#e87a3d] px-3 py-1.5 text-xs font-semibold text-[#151412] hover:bg-[#f08b53] disabled:opacity-50"
                  >
                    Save Retention
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Empty / Loading / Content */}
      {loading ? (
        <div className="flex items-center justify-center py-24 text-sm text-[#847d73]">
          <Loader2 className="mr-2 h-4 w-4 animate-spin text-[#e87a3d]" />
          Loading extracted captures...
        </div>
      ) : filteredCaptures.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-[#332f29] bg-[#1d1b18]/50 px-6 py-16 text-center">
          <div className="mx-auto mb-3 flex h-11 w-11 items-center justify-center rounded-xl border border-[#332f29] bg-[#151412] text-[#e87a3d]">
            {activeFilter === 'trash' ? <Trash2 className="h-5 w-5 text-[#ef877d]" /> : <Globe className="h-5 w-5" />}
          </div>
          <p className="text-sm font-semibold text-[#f4f1ec]">
            {activeFilter === 'trash'
              ? 'Recycle Bin is empty'
              : captures.length === 0
                ? 'No extracted pages yet'
                : 'No items match your search or filter'}
          </p>
          <p className="mx-auto mt-1.5 max-w-md text-xs leading-relaxed text-[#847d73]">
            {activeFilter === 'trash'
              ? `Items you delete move here first and stay recoverable for ${autoDeleteDays} day${autoDeleteDays === 1 ? '' : 's'} before auto-deletion.`
              : captures.length === 0
                ? 'Add any article, Reddit thread, Instagram post, product page, GitHub repo, or video URL to extract clean content, media, and visual signals.'
                : 'Try clearing the search query or switching to All to see every saved capture.'}
          </p>
          {activeFilter === 'trash' ? (
            <button
              type="button"
              onClick={() => setActiveFilter('all')}
              className="mt-4 inline-flex items-center gap-1.5 rounded-lg border border-[#332f29] bg-[#151412] px-3.5 py-2 text-xs font-medium text-[#b9b2a7] hover:text-[#f4f1ec]"
            >
              Back to All Captures
            </button>
          ) : captures.length === 0 ? (
            <button
              type="button"
              onClick={onOpenAddLink}
              className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-[#e87a3d] px-4 py-2 text-xs font-semibold text-[#151412] transition hover:bg-[#f08b53]"
            >
              <Plus className="h-3.5 w-3.5" />
              Add Your First Link
            </button>
          ) : (
            <button
              type="button"
              onClick={() => {
                setQuery('');
                setActiveFilter('all');
              }}
              className="mt-4 inline-flex items-center gap-1.5 rounded-lg border border-[#332f29] bg-[#151412] px-3.5 py-2 text-xs font-medium text-[#b9b2a7] hover:text-[#f4f1ec]"
            >
              Reset Filters
            </button>
          )}
        </div>
      ) : viewMode === 'grid' ? (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {filteredCaptures.map((cap) => {
            const domain = extractDomain(cap);
            const title =
              cap.display_title ||
              cap.title ||
              cap.original_filename ||
              cap.original_url ||
              `Capture #${cap.id}`;
            const thumb = safeHttpUrl(cap.thumbnail_url);
            const showThumb = Boolean(thumb && !failedImages.has(thumb));
            const favicon = safeHttpUrl(cap.favicon_url);
            const showFavicon = Boolean(favicon && !failedImages.has(favicon));
            const mods = inferModalities(cap);
            const visibleMods = mods.slice(0, 3);
            const extraModCount = Math.max(0, mods.length - visibleMods.length);
            const st = statusMeta(cap, retryingIds.has(cap.id));
            const extUrl = safeHttpUrl(cap.original_url);
            const accent = domainAccentColor(domain);

            return (
              <article
                key={cap.id}
                onClick={() => onOpenDetail(cap.id)}
                className="group flex cursor-pointer flex-col overflow-hidden rounded-2xl border border-[#332f29] bg-[#1d1b18] transition hover:border-[#e87a3d]/70"
              >
                {/* Cover / Domain Fallback */}
                <div className="relative aspect-[16/9] w-full overflow-hidden border-b border-[#2b2722] bg-[#151412]">
                  {showThumb ? (
                    <img
                      src={thumb!}
                      alt=""
                      referrerPolicy="no-referrer"
                      onError={() => markImageFailed(thumb!)}
                      className="h-full w-full object-cover transition duration-300 group-hover:scale-[1.02]"
                    />
                  ) : (
                    <div className="flex h-full w-full items-center justify-between px-5 py-4">
                      <div className="flex items-center gap-3">
                        <div
                          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-[#332f29] bg-[#1d1b18] text-sm font-bold uppercase"
                          style={{ color: accent }}
                        >
                          {domain.slice(0, 2)}
                        </div>
                        <div className="min-w-0">
                          <div className="truncate text-xs font-semibold text-[#b9b2a7]">{domain}</div>
                          <div className="mt-0.5 text-[11px] text-[#6f685f]">
                            {cap.input_kind === 'file' ? 'Uploaded File' : 'Captured Webpage'}
                          </div>
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Status Pill */}
                  <div className="absolute left-3 top-3">
                    <span
                      className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-[11px] font-medium backdrop-blur-sm ${st.cls}`}
                    >
                      {st.kind === 'running' && <Loader2 className="h-3 w-3 animate-spin" />}
                      {st.kind === 'ready' && <CheckCircle2 className="h-3 w-3" />}
                      {(st.kind === 'failed' || st.kind === 'partial') && (
                        <AlertTriangle className="h-3 w-3" />
                      )}
                      {st.label}
                    </span>
                  </div>

                  {/* Quick Retry for Failed / Partial or Quick Trash */}
                  <div className="absolute right-3 top-3 flex items-center gap-1.5">
                    {activeFilter !== 'trash' && (st.kind === 'failed' || st.kind === 'partial') && (
                      <button
                        type="button"
                        onClick={(e) => void handleRetry(e, cap)}
                        className="inline-flex items-center gap-1 rounded-md border border-[#3a342c] bg-[#151412]/90 px-2 py-1 text-[11px] font-medium text-[#f4f1ec] backdrop-blur-sm transition hover:border-[#e87a3d] hover:text-[#e87a3d]"
                        title="Retry extraction"
                      >
                        <RotateCcw className="h-3 w-3" />
                        Retry
                      </button>
                    )}
                    {activeFilter !== 'trash' && (
                      <button
                        type="button"
                        disabled={busyIds.has(cap.id)}
                        onClick={(e) => void handleSoftDelete(e, cap)}
                        className="rounded-md border border-[#3a342c] bg-[#151412]/85 p-1.5 text-[#9d9589] opacity-0 backdrop-blur-sm transition hover:border-[#d45a4f] hover:text-[#ef877d] group-hover:opacity-100 focus:opacity-100"
                        title="Move to Recycle Bin"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    )}
                  </div>
                </div>

                {/* Card Body */}
                <div className="flex flex-1 flex-col gap-2.5 p-4">
                  <div className="flex items-start justify-between gap-2">
                    <h2 className="line-clamp-2 text-sm font-semibold leading-snug text-[#f4f1ec] group-hover:text-[#f3a072] transition">
                      {title}
                    </h2>
                    {extUrl && (
                      <a
                        href={extUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={(e) => e.stopPropagation()}
                        title="Open original page"
                        className="shrink-0 rounded p-1 text-[#6f685f] transition hover:bg-[#151412] hover:text-[#e87a3d]"
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                      </a>
                    )}
                  </div>

                  {/* Domain + Time */}
                  <div className="flex items-center justify-between gap-2 text-xs text-[#847d73]">
                    <span className="flex min-w-0 items-center gap-1.5">
                      {showFavicon ? (
                        <img
                          src={favicon!}
                          alt=""
                          referrerPolicy="no-referrer"
                          onError={() => markImageFailed(favicon!)}
                          className="h-3.5 w-3.5 shrink-0 rounded-sm"
                        />
                      ) : (
                        <Globe className="h-3.5 w-3.5 shrink-0 text-[#6f685f]" />
                      )}
                      <span className="truncate">{domain}</span>
                    </span>
                    <span className="shrink-0 text-[11px] tabular-nums">
                      {formatRelativeTime(cap.created_at)}
                    </span>
                  </div>

                  {cap.summary && (
                    <p className="line-clamp-2 text-xs leading-relaxed text-[#9d9589]">
                      {cap.summary}
                    </p>
                  )}

                  {/* Modality Tags or Trash Actions */}
                  {activeFilter === 'trash' ? (
                    <div className="mt-auto space-y-2 border-t border-[#2b2722] pt-2.5">
                      <div className="flex items-center gap-1.5 text-[11px] text-[#9d9589]">
                        <Clock className="h-3 w-3 text-[#ef877d]" />
                        <span>Deleted {formatRelativeTime(cap.deleted_at)}</span>
                        <span>·</span>
                        <span className="text-[#ef877d]">{daysUntilPurge(cap.deleted_at)}</span>
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={busyIds.has(cap.id)}
                          onClick={(e) => void handleRestore(e, cap)}
                          className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-[#4ea876]/45 bg-[#4ea876]/12 px-2.5 py-1.5 text-xs font-medium text-[#72c697] hover:bg-[#4ea876]/20 disabled:opacity-50"
                        >
                          <ArchiveRestore className="h-3.5 w-3.5" />
                          Restore
                        </button>
                        <button
                          type="button"
                          disabled={busyIds.has(cap.id)}
                          onClick={(e) => void handlePermanentDelete(e, cap)}
                          className="inline-flex items-center justify-center gap-1 rounded-lg border border-[#d45a4f]/45 bg-[#d45a4f]/10 px-2.5 py-1.5 text-xs font-medium text-[#ef877d] hover:bg-[#d45a4f]/20 disabled:opacity-50"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          Delete
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="mt-auto flex flex-wrap items-center gap-1.5 pt-1">
                      {visibleMods.map((mod) => {
                        const m = MODALITY_META[mod];
                        if (!m) return null;
                        const MIcon = m.icon;
                        return (
                          <span
                            key={mod}
                            className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium ${m.cls}`}
                          >
                            <MIcon className="h-3 w-3" />
                            {m.label}
                          </span>
                        );
                      })}
                      {extraModCount > 0 && (
                        <span className="rounded-md border border-[#332f29] bg-[#151412] px-1.5 py-0.5 text-[11px] text-[#847d73] tabular-nums">
                          +{extraModCount}
                        </span>
                      )}
                      {(cap.word_count ?? 0) > 0 && (
                        <span className="ml-auto font-mono text-[10px] text-[#6f685f] tabular-nums">
                          {cap.word_count?.toLocaleString()}w
                        </span>
                      )}
                    </div>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      ) : (
        /* List View */
        <div className="divide-y divide-[#2b2722] overflow-hidden rounded-2xl border border-[#332f29] bg-[#1d1b18]">
          {filteredCaptures.map((cap) => {
            const domain = extractDomain(cap);
            const title =
              cap.display_title ||
              cap.title ||
              cap.original_filename ||
              cap.original_url ||
              `Capture #${cap.id}`;
            const thumb = safeHttpUrl(cap.thumbnail_url);
            const showThumb = Boolean(thumb && !failedImages.has(thumb));
            const mods = inferModalities(cap);
            const visibleMods = mods.slice(0, 3);
            const st = statusMeta(cap, retryingIds.has(cap.id));
            const extUrl = safeHttpUrl(cap.original_url);
            const accent = domainAccentColor(domain);

            return (
              <div
                key={cap.id}
                onClick={() => onOpenDetail(cap.id)}
                className="group flex cursor-pointer flex-col gap-3 px-4 py-3.5 transition hover:bg-[#23201c] sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="flex min-w-0 flex-1 items-center gap-3.5">
                  <div className="relative h-14 w-24 shrink-0 overflow-hidden rounded-lg border border-[#332f29] bg-[#151412]">
                    {showThumb ? (
                      <img
                        src={thumb!}
                        alt=""
                        referrerPolicy="no-referrer"
                        onError={() => markImageFailed(thumb!)}
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <div className="flex h-full w-full items-center justify-center text-xs font-bold uppercase" style={{ color: accent }}>
                        {domain.slice(0, 2)}
                      </div>
                    )}
                  </div>

                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <h2 className="truncate text-sm font-semibold text-[#f4f1ec] group-hover:text-[#f3a072]">
                        {title}
                      </h2>
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-[#847d73]">
                      <span>{domain}</span>
                      <span>·</span>
                      <span className="tabular-nums">{formatRelativeTime(cap.created_at)}</span>
                      {visibleMods.map((mod) => {
                        const m = MODALITY_META[mod];
                        if (!m) return null;
                        return (
                          <span
                            key={mod}
                            className={`inline-flex items-center rounded border px-1.5 py-0.5 text-[10px] font-medium ${m.cls}`}
                          >
                            {m.label}
                          </span>
                        );
                      })}
                    </div>
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-2 self-end sm:self-auto">
                  {activeFilter === 'trash' ? (
                    <>
                      <span className="text-[11px] text-[#ef877d]">{daysUntilPurge(cap.deleted_at)}</span>
                      <button
                        type="button"
                        disabled={busyIds.has(cap.id)}
                        onClick={(e) => void handleRestore(e, cap)}
                        className="inline-flex items-center gap-1 rounded-lg border border-[#4ea876]/45 bg-[#4ea876]/12 px-2.5 py-1 text-xs font-medium text-[#72c697] hover:bg-[#4ea876]/20 disabled:opacity-50"
                      >
                        <ArchiveRestore className="h-3.5 w-3.5" />
                        Restore
                      </button>
                      <button
                        type="button"
                        disabled={busyIds.has(cap.id)}
                        onClick={(e) => void handlePermanentDelete(e, cap)}
                        className="inline-flex items-center gap-1 rounded-lg border border-[#d45a4f]/45 bg-[#d45a4f]/10 px-2.5 py-1 text-xs font-medium text-[#ef877d] hover:bg-[#d45a4f]/20 disabled:opacity-50"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        Delete Forever
                      </button>
                    </>
                  ) : (
                    <>
                      <span
                        className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-[11px] font-medium ${st.cls}`}
                      >
                        {st.kind === 'running' && <Loader2 className="h-3 w-3 animate-spin" />}
                        {st.kind === 'ready' && <CheckCircle2 className="h-3 w-3" />}
                        {(st.kind === 'failed' || st.kind === 'partial') && (
                          <AlertTriangle className="h-3 w-3" />
                        )}
                        {st.label}
                      </span>

                      {(st.kind === 'failed' || st.kind === 'partial') && (
                        <button
                          type="button"
                          onClick={(e) => void handleRetry(e, cap)}
                          className="inline-flex items-center gap-1 rounded-lg border border-[#3a342c] bg-[#151412] px-2.5 py-1 text-xs font-medium text-[#f4f1ec] hover:border-[#e87a3d] hover:text-[#e87a3d]"
                        >
                          <RotateCcw className="h-3 w-3" />
                          Retry
                        </button>
                      )}

                      {extUrl && (
                        <a
                          href={extUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={(e) => e.stopPropagation()}
                          className="rounded-lg border border-[#332f29] bg-[#151412] p-1.5 text-[#847d73] hover:border-[#e87a3d] hover:text-[#e87a3d]"
                          title="Open original page"
                        >
                          <ExternalLink className="h-3.5 w-3.5" />
                        </a>
                      )}

                      <button
                        type="button"
                        disabled={busyIds.has(cap.id)}
                        onClick={(e) => void handleSoftDelete(e, cap)}
                        className="rounded-lg border border-[#332f29] bg-[#151412] p-1.5 text-[#847d73] hover:border-[#d45a4f] hover:text-[#ef877d]"
                        title="Move to Recycle Bin"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
