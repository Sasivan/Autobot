import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  HardDriveUpload,
  Link2,
  Loader2,
  Menu,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  SlidersHorizontal,
  Trash2,
  VideoOff,
  X,
  XCircle,
} from 'lucide-react';
import { CaptureView } from './components/CaptureView';
import { CaptureDetailView } from './components/CaptureDetailView';
import { DetailView } from './components/DetailView';
import { ExtractorView } from './components/ExtractorView';
import { ExtractorDetailView } from './components/ExtractorDetailView';
import { RecycleBinView } from './components/RecycleBinView';
import { MediaLabView } from './components/MediaLabView';
import { MetadataView } from './components/MetadataView';
import { OfflineIndicator, PWAInstallButton, useOnlineStatus } from './components/PWAInstallButton';
import { ResourcesView } from './components/ResourcesView';
import { ShareView } from './components/ShareView';
import { SourceTypesView } from './components/SourceTypesView';
import { StagesView } from './components/StagesView';
import { StatusBadge } from './components/StatusBadge';
import { VisualLabView } from './components/VisualLabView';
import { WebLabView } from './components/WebLabView';
import { RepoDocLabView } from './components/RepoDocLabView';
import { UnderstandingLabView } from './components/UnderstandingLabView';
import { PipelineLabView } from './components/PipelineLabView';
import { ErrorObservatoryView } from './components/ErrorObservatoryView';
import { DiscoveryLabView } from './components/DiscoveryLabView';
import { EntityLabView } from './components/EntityLabView';
import { ImplicitLabView } from './components/ImplicitLabView';
import { ResourceClassificationLabView } from './components/ResourceClassificationLabView';
import { ResourceRegistryLabView } from './components/ResourceRegistryLabView';
import { EvidenceLabView } from './components/EvidenceLabView';
import { ResourceManagementLabView } from './components/ResourceManagementLabView';
import { ResearchLabView } from './components/ResearchLabView';
import { RelationshipLabView } from './components/RelationshipLabView';
import { AppSidebar, getActivePageLabel, type AppViewKey } from './components/AppSidebar';
import {
  bootAndReconcileCaptures,
  clearDeletedTombstone,
  clearMirroredTrash,
  mirrorCaptureRecord,
} from './lib/captureStore';
import {
  enqueueOfflineShare,
  formatDate,
  formatDuration,
  hasInstagramReelPattern,
  loadOfflineQueue,
  removeOfflineShare,
  submitReelLink,
} from './lib/share';
import {
  RETRYABLE_STAGES,
  STAGE_META,
  type CaptureSubmitResponse,
  type EnvStatus,
  type Facet,
  type HealthResponse,
  type ProcessingStage,
  type ReelDetail,
  type ReelSummary,
  type RetryResponse,
} from './types';

function parseRoute(pathname: string): {
  view: AppViewKey;
  shortcode?: string;
  resourceId?: number;
  captureId?: number;
} {
  if (pathname === '/recycle-bin' || pathname === '/recycle-bin/' || pathname === '/extractor/trash' || pathname === '/extractor/trash/') {
    return { view: 'recycle-bin' };
  }
  const extractorDetail = pathname.match(/^\/extractor\/(\d+)\/?$/);
  if (extractorDetail) return { view: 'extractor-detail', captureId: Number(extractorDetail[1]) };
  if (pathname === '/extractor' || pathname === '/extractor/') return { view: 'extractor' };
  const capDetail = pathname.match(/^\/(?:captures|capture)\/(\d+)\/?$/);
  if (capDetail) return { view: 'capture-detail', captureId: Number(capDetail[1]) };
  if (pathname === '/capture' || pathname === '/capture/') return { view: 'capture' };
  if (
    pathname === '/sources' ||
    pathname === '/sources/' ||
    pathname === '/source-types' ||
    pathname === '/source-types/'
  ) {
    return { view: 'sources' };
  }
  if (pathname === '/metadata' || pathname === '/metadata/') return { view: 'metadata' };
  if (pathname === '/media-lab' || pathname === '/media-lab/') return { view: 'media-lab' };
  if (pathname === '/visual-lab' || pathname === '/visual-lab/') return { view: 'visual-lab' };
  if (pathname === '/web-lab' || pathname === '/web-lab/') return { view: 'web-lab' };
  if (pathname === '/repo-doc-lab' || pathname === '/repo-doc-lab/') return { view: 'repo-doc-lab' };
  if (pathname === '/understanding-lab' || pathname === '/understanding-lab/') return { view: 'understanding-lab' };
  if (pathname === '/pipeline-lab' || pathname === '/pipeline-lab/') return { view: 'pipeline-lab' };
  if (pathname === '/error-observatory' || pathname === '/error-observatory/') return { view: 'error-observatory' };
  if (pathname === '/discovery-lab' || pathname === '/discovery-lab/') return { view: 'discovery-lab' };
  if (pathname === '/entity-lab' || pathname === '/entity-lab/') return { view: 'entity-lab' };
  if (pathname === '/implicit-lab' || pathname === '/implicit-lab/') return { view: 'implicit-lab' };
  if (pathname === '/classification-lab' || pathname === '/classification-lab/') return { view: 'classification-lab' };
  if (pathname === '/registry-lab' || pathname === '/registry-lab/') return { view: 'registry-lab' };
  if (pathname === '/evidence-lab' || pathname === '/evidence-lab/') return { view: 'evidence-lab' };
  if (pathname === '/management-lab' || pathname === '/management-lab/') return { view: 'management-lab' };
  if (pathname === '/research-lab' || pathname === '/research-lab/') return { view: 'research-lab' };
  if (pathname === '/relationship-lab' || pathname === '/relationship-lab/') return { view: 'relationship-lab' };
  if (pathname === '/share' || pathname === '/share/') return { view: 'share' };
  if (pathname === '/stages' || pathname === '/stages/') return { view: 'stages' };
  const resDetail = pathname.match(/^\/resources\/(\d+)\/?$/);
  if (resDetail) return { view: 'resources', resourceId: Number(resDetail[1]) };
  if (pathname === '/resources' || pathname === '/resources/') return { view: 'resources' };
  const match = pathname.match(/^\/item\/([^/]+)\/?$/);
  if (match) return { view: 'detail', shortcode: decodeURIComponent(match[1]) };
  return { view: 'library' };
}

export default function App() {
  const [route, setRoute] = useState(() => parseRoute(window.location.pathname));
  const [searchQuery, setSearchQuery] = useState(window.location.search);
  const [items, setItems] = useState<ReelSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [env, setEnv] = useState<EnvStatus | null>(null);
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [healthError, setHealthError] = useState<string>('');
  const [checkingHealth, setCheckingHealth] = useState(false);
  const [restoringMedia, setRestoringMedia] = useState(false);
  const [tags, setTags] = useState<Facet[]>([]);
  const [collections, setCollections] = useState<Facet[]>([]);
  const [showEnv, setShowEnv] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [detailTitle, setDetailTitle] = useState<string | null>(null);
  const [extractorRefreshNonce, setExtractorRefreshNonce] = useState(0);

  // Universal navbar live status badges
  const [pipelineActiveCount, setPipelineActiveCount] = useState(0);
  const [unresolvedErrorCount, setUnresolvedErrorCount] = useState(0);
  const [recycleBinCount, setRecycleBinCount] = useState(0);

  // Universal + Add Link modal
  const [addModalOpen, setAddModalOpen] = useState(false);
  const [addUrlsText, setAddUrlsText] = useState('');
  const [addNoteText, setAddNoteText] = useState('');
  const [addTagText, setAddTagText] = useState('');
  const [addSubmitting, setAddSubmitting] = useState(false);
  const [addModalError, setAddModalError] = useState<string | null>(null);

  // Filters
  const [q, setQ] = useState('');
  const [tagFilter, setTagFilter] = useState('');
  const [collectionFilter, setCollectionFilter] = useState('');
  const [stateFilter, setStateFilter] = useState('');

  // Desktop Add Reel form
  const [linkInput, setLinkInput] = useState('');
  const [adding, setAdding] = useState(false);
  const [feedback, setFeedback] = useState<{
    kind: 'added' | 'duplicate' | 'error' | 'offline';
    text: string;
    shortcode?: string;
  } | null>(null);
  const [retryingCards, setRetryingCards] = useState<Set<string>>(() => new Set());

  // Offline queue sync
  const isOnline = useOnlineStatus();
  const [queuedCount, setQueuedCount] = useState(() => loadOfflineQueue().length);

  const navigate = useCallback((to: string) => {
    window.history.pushState({}, '', to);
    const url = new URL(to, window.location.origin);
    setRoute(parseRoute(url.pathname));
    setSearchQuery(url.search);
  }, []);

  useEffect(() => {
    const onPop = () => {
      setRoute(parseRoute(window.location.pathname));
      setSearchQuery(window.location.search);
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  const handleQueuedChange = useCallback(() => {
    setQueuedCount(loadOfflineQueue().length);
  }, []);

  const handleItemCaptured = useCallback((captured: ReelDetail) => {
    setItems((prev) => {
      const idx = prev.findIndex((it) => it.shortcode === captured.shortcode);
      if (idx >= 0) {
        const next = [...prev];
        next[idx] = captured;
        return next;
      }
      return [captured, ...prev];
    });
  }, []);

  const loadLibrary = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const params = new URLSearchParams();
      if (q.trim()) params.set('q', q.trim());
      if (tagFilter) params.set('tag', tagFilter);
      if (collectionFilter) params.set('collection', collectionFilter);
      if (stateFilter) params.set('state', stateFilter);
      const [listRes, facetsRes] = await Promise.all([
        fetch(`/api/items?${params.toString()}`),
        fetch('/api/facets'),
      ]);
      if (listRes.ok && (listRes.headers.get('content-type') || '').includes('application/json')) {
        const data = await listRes.json();
        setItems(data.items || []);
      }
      if (facetsRes.ok && (facetsRes.headers.get('content-type') || '').includes('application/json')) {
        const f = await facetsRes.json();
        setTags(f.tags || []);
        setCollections(f.collections || []);
      }
    } catch {
      // Leave existing items visible on transient poll failure.
    } finally {
      if (!silent) setLoading(false);
    }
  }, [q, tagFilter, collectionFilter, stateFilter]);

  useEffect(() => {
    void loadLibrary();
  }, [loadLibrary]);

  const checkHealth = useCallback(async (refreshEnv = false) => {
    setCheckingHealth(true);
    setHealthError('');
    try {
      const [hRes, eRes] = await Promise.all([
        fetch('/api/health'),
        fetch(refreshEnv ? '/api/env?refresh=true' : '/api/env'),
      ]);
      const hJson = (hRes.headers.get('content-type') || '').includes('application/json');
      if (!hJson) {
        setHealthError(`Health endpoint returned unexpected HTTP ${hRes.status} (non-JSON).`);
      } else {
        const hData = (await hRes.json()) as HealthResponse;
        setHealth(hData);
        if (!hData.ok && hData.errors?.length) {
          setHealthError(hData.errors.join(' · '));
        }
      }
      if (eRes.ok && (eRes.headers.get('content-type') || '').includes('application/json')) {
        setEnv((await eRes.json()) as EnvStatus);
      }
    } catch (err) {
      setHealthError(`Could not reach built-in API (/api/health): ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setCheckingHealth(false);
    }
  }, []);

  const handleRestoreMedia = useCallback(async () => {
    if (restoringMedia) return;
    setRestoringMedia(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/media/restore', { method: 'POST' });
      const data = await res.json();
      if (!res.ok) {
        setFeedback({ kind: 'error', text: data.error || `Media restore failed (HTTP ${res.status}).` });
        return;
      }
      const restoredCount = Array.isArray(data.restored) ? data.restored.length : 0;
      const relinkedCount = Array.isArray(data.relinked) ? data.relinked.length : 0;
      setFeedback({
        kind: 'added',
        text: `Media scan complete: restored ${restoredCount} reel(s), relinked ${relinkedCount}. Processing started automatically for restored videos.`,
      });
      await Promise.all([loadLibrary(true), checkHealth(true)]);
    } catch (err) {
      setFeedback({
        kind: 'error',
        text: `Could not restore orphaned media: ${err instanceof Error ? err.message : String(err)}`,
      });
    } finally {
      setRestoringMedia(false);
    }
  }, [restoringMedia, loadLibrary, checkHealth]);

  useEffect(() => {
    void checkHealth(false);
  }, [checkHealth]);

  const refreshNavbarBadges = useCallback(async () => {
    try {
      const [pipeRes, errRes, trashRes] = await Promise.all([
        fetch('/api/pipeline'),
        fetch('/api/error-observatory?include_synthetic=0&limit=1'),
        fetch('/api/captures?trash=1&limit=1'),
      ]);
      if (pipeRes.ok) {
        const pipeData = await pipeRes.json().catch(() => null);
        if (pipeData) {
          const running = Number(pipeData.summary?.running_runs || 0);
          const activeIds = Array.isArray(pipeData.active_capture_ids) ? pipeData.active_capture_ids.length : 0;
          setPipelineActiveCount(Math.max(running, activeIds));
        }
      }
      if (errRes.ok) {
        const errData = await errRes.json().catch(() => null);
        if (errData?.summary?.production_health) {
          const ph = errData.summary.production_health;
          const unresolved =
            Number(ph.open_operational_failures || 0) + Number(ph.blocked_external_count || 0);
          setUnresolvedErrorCount(unresolved);
        }
      }
      if (trashRes.ok) {
        const trashData = await trashRes.json().catch(() => null);
        if (trashData?.summary && typeof trashData.summary.recycle_bin_count === 'number') {
          setRecycleBinCount(trashData.summary.recycle_bin_count);
        } else if (Array.isArray(trashData?.captures)) {
          setRecycleBinCount(trashData.captures.length);
        }
      }
    } catch {
      // keep last known badge counts on transient error
    }
  }, []);

  // Purge expired recycle bin items, clear their mirrors/tombstones, then reconcile IndexedDB mirror
  useEffect(() => {
    void (async () => {
      try {
        const purgeRes = await fetch('/api/captures/recycle-bin/purge', { method: 'POST' });
        if (purgeRes.ok) {
          const purgeJson = (await purgeRes.json().catch(() => null)) as {
            purged_items?: { id: number; capture_key: string; original_url: string | null }[];
          } | null;
          if (Array.isArray(purgeJson?.purged_items) && purgeJson.purged_items.length > 0) {
            await clearMirroredTrash(purgeJson.purged_items);
          }
        }
      } catch {
        // ignore startup purge errors
      }
      await bootAndReconcileCaptures();
    })();
  }, []);

  // Poll navbar live Pipeline Lab & Error Observatory badges
  useEffect(() => {
    void refreshNavbarBadges();
    const timer = window.setInterval(() => {
      void refreshNavbarBadges();
    }, 6000);
    return () => window.clearInterval(timer);
  }, [refreshNavbarBadges, route.view]);

  const handleOpenAddModal = useCallback(() => {
    setAddModalError(null);
    setAddModalOpen(true);
  }, []);

  const handlePipelineActivity = useCallback(() => {
    void refreshNavbarBadges();
    setExtractorRefreshNonce((n) => n + 1);
  }, [refreshNavbarBadges]);

  const handleOpenExtractorDetail = useCallback((captureId: number) => {
    navigate(`/extractor/${captureId}`);
  }, [navigate]);

  const handleBackToExtractor = useCallback(() => {
    navigate('/extractor');
  }, [navigate]);

  const extractPastedUrls = (raw: string): string[] => {
    const out: string[] = [];
    const seen = new Set<string>();
    const addCandidate = (token: string) => {
      let candidate = token.trim().replace(/^[<("'`\[]+|[>,.;!?)"'`\]]+$/g, '');
      if (!candidate) return;
      if (!/^https?:\/\//i.test(candidate) && /^[a-z0-9.-]+\.[a-z]{2,}(\/|$)/i.test(candidate)) {
        candidate = `https://${candidate}`;
      }
      try {
        const u = new URL(candidate);
        if (u.protocol === 'http:' || u.protocol === 'https:') {
          const normalized = u.toString();
          if (!seen.has(normalized)) {
            seen.add(normalized);
            out.push(normalized);
          }
        }
      } catch {
        // ignore invalid token
      }
    };

    // Split pasted text into lines/whitespace tokens first, and also pull glued http(s):// URLs.
    const explicitMatches = raw.match(/https?:\/\/[^\s<>"'`]+/gi) || [];
    for (const m of explicitMatches) {
      // Handle rare pasted URLs concatenated without a space (e.g. ".../foohttps://...")
      const splitGlued = m.split(/(?=https?:\/\/)/i);
      for (const part of splitGlued) addCandidate(part);
    }

    // Fallback for bare domains without scheme (e.g. "github.com/ollama/ollama")
    const stripped = raw.replace(/https?:\/\/[^\s<>"'`]+/gi, ' ');
    for (const tok of stripped.split(/[\n\r\t,\s]+/)) {
      if (tok.trim()) addCandidate(tok);
    }
    return out;
  };

  const detectedModalUrls = useMemo(() => extractPastedUrls(addUrlsText), [addUrlsText]);

  const handleAddLinksSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (addSubmitting) return;
    const parsedUrls = extractPastedUrls(addUrlsText);

    if (parsedUrls.length === 0) {
      setAddModalError('Enter at least one valid http:// or https:// URL.');
      return;
    }

    setAddSubmitting(true);
    setAddModalError(null);
    const savedIds: number[] = [];
    const failedErrors: string[] = [];

    try {
      const notesVal = addNoteText.trim() || undefined;
      const tagVal = addTagText.trim() || undefined;

      const results = await Promise.allSettled(
        parsedUrls.map(async (targetUrl) => {
          const res = await fetch('/api/captures/url', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              url: targetUrl,
              notes: notesVal,
              tag: tagVal,
              source: 'web_form',
            }),
          });
          const data = (await res.json().catch(() => ({}))) as CaptureSubmitResponse;
          if (!res.ok || !data.capture?.id) {
            throw new Error(data.error || `Failed to save URL (HTTP ${res.status}).`);
          }
          return data.capture;
        })
      );

      for (const outcome of results) {
        if (outcome.status === 'fulfilled') {
          const cap = outcome.value;
          if (!savedIds.includes(cap.id)) {
            savedIds.push(cap.id);
          }
          clearDeletedTombstone(cap);
          void mirrorCaptureRecord({ ...cap, latest_run_status: 'queued' });
        } else {
          failedErrors.push(
            outcome.reason instanceof Error ? outcome.reason.message : String(outcome.reason)
          );
        }
      }

      if (savedIds.length === 0) {
        setAddModalError(failedErrors[0] || 'Failed to save URLs.');
        return;
      }

      // Enqueue all saved captures in one fast 202 request so server runs them in a safe parallel pool
      await fetch('/api/pipeline/run-batch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ capture_ids: savedIds, force: false, trigger: 'manual' }),
      }).catch(() => undefined);

      setAddUrlsText('');
      setAddNoteText('');
      setAddTagText('');
      setAddModalOpen(false);
      setExtractorRefreshNonce((n) => n + 1);
      setPipelineActiveCount((c) => c + savedIds.length);
      void refreshNavbarBadges();
      if (savedIds.length === 1) {
        navigate(`/extractor/${savedIds[0]}`);
      } else {
        navigate('/extractor');
      }
    } catch (err) {
      setAddModalError(err instanceof Error ? err.message : String(err));
    } finally {
      setAddSubmitting(false);
    }
  };

  // Poll automatically when any item is still actively processing
  useEffect(() => {
    const hasBusy = items.some((it) => STAGE_META[it.processing_stage]?.busy);
    if (!hasBusy || route.view !== 'library') return;
    const timer = setInterval(() => void loadLibrary(true), 2000);
    return () => clearInterval(timer);
  }, [items, route.view, loadLibrary]);

  // Flush offline share capture queue when connectivity returns
  useEffect(() => {
    if (!isOnline) return;
    const queued = loadOfflineQueue();
    setQueuedCount(queued.length);
    if (!queued.length) return;
    let cancelled = false;
    (async () => {
      for (const entry of queued) {
        if (cancelled) break;
        const outcome = await submitReelLink(entry.text, entry.title || '');
        if (outcome.ok || outcome.code === 'invalid_url' || outcome.code === 'unsupported_url') {
          removeOfflineShare(entry.text);
        } else if (outcome.offline || outcome.code === 'backend_unavailable') {
          break;
        }
      }
      if (!cancelled) {
        setQueuedCount(loadOfflineQueue().length);
        void loadLibrary(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [isOnline, loadLibrary]);

  const handleAddReel = async (e: React.FormEvent) => {
    e.preventDefault();
    const raw = linkInput.trim();
    if (!raw || adding) return;
    setAdding(true);
    setFeedback(null);

    if (!navigator.onLine) {
      if (!hasInstagramReelPattern(raw)) {
        setFeedback({
          kind: 'error',
          text: 'Only Instagram Reel and post URLs are supported (instagram.com/reel/..., /p/..., or instagr.am/...).',
        });
        setAdding(false);
        return;
      }
      enqueueOfflineShare({ text: raw });
      setQueuedCount(loadOfflineQueue().length);
      setLinkInput('');
      setFeedback({
        kind: 'offline',
        text: 'Network unavailable — reel queued locally and will sync automatically when you reconnect.',
      });
      setAdding(false);
      return;
    }

    try {
      const outcome = await submitReelLink(raw);
      if (!outcome.ok) {
        if (outcome.offline) {
          enqueueOfflineShare({ text: raw });
          setQueuedCount(loadOfflineQueue().length);
          setLinkInput('');
          setFeedback({
            kind: 'offline',
            text: outcome.error || 'Network unavailable — reel queued locally.',
          });
          return;
        }
        setFeedback({ kind: 'error', text: outcome.error || 'Could not add Instagram Reel URL.' });
        return;
      }

      // Clear input only after confirmed backend capture.
      setLinkInput('');

      // Clear active filters so the newly saved reel is immediately visible in the library.
      if (q || tagFilter || collectionFilter || stateFilter) {
        setQ('');
        setTagFilter('');
        setCollectionFilter('');
        setStateFilter('');
      }

      if (outcome.item) {
        handleItemCaptured(outcome.item as ReelDetail);
      }

      if (outcome.added) {
        setFeedback({
          kind: 'added',
          text: `Capture successful — saved ${outcome.shortcode} to your library. Background processing started independently.`,
          shortcode: outcome.shortcode,
        });
      } else {
        setFeedback({
          kind: 'duplicate',
          text: `Already in library (${outcome.shortcode}). Existing record preserved — no duplicate created.`,
          shortcode: outcome.shortcode,
        });
      }
      void loadLibrary(true);
    } finally {
      setAdding(false);
    }
  };

  const handleRetryCard = async (e: React.MouseEvent, shortcode: string) => {
    e.stopPropagation();
    if (retryingCards.has(shortcode)) return;
    setRetryingCards((prev) => new Set(prev).add(shortcode));
    try {
      const res = await fetch(`/api/items/${encodeURIComponent(shortcode)}/retry`, {
        method: 'POST',
      });
      const isJson = (res.headers.get('content-type') || '').includes('application/json');
      if (!isJson) {
        setFeedback({
          kind: 'error',
          text: `Retry failed for ${shortcode} (HTTP ${res.status}).`,
          shortcode,
        });
        return;
      }
      const data = (await res.json()) as RetryResponse;
      if (!res.ok) {
        setFeedback({
          kind: 'error',
          text: data.error || `Retry failed for ${shortcode} (HTTP ${res.status}).`,
          shortcode,
        });
        return;
      }
      if (data.item) {
        handleItemCaptured(data.item);
      }
      if (data.blocked_dependency) {
        setFeedback({
          kind: 'duplicate',
          text: data.message || data.error || `Missing dependency: ${data.missing_dependency || 'unknown'}.`,
          shortcode,
        });
      } else if (data.already_running) {
        setFeedback({
          kind: 'duplicate',
          text: data.message || `Processing is already running for ${shortcode}.`,
          shortcode,
        });
      } else if (data.retry_started) {
        setFeedback({
          kind: 'added',
          text: data.message || `Retry started for ${shortcode}.`,
          shortcode,
        });
      } else if (data.already_completed) {
        setFeedback({
          kind: 'added',
          text: data.message || `${shortcode} is already completed.`,
          shortcode,
        });
      }
      void loadLibrary(true);
    } catch (err) {
      setFeedback({
        kind: 'error',
        text: `Could not retry ${shortcode} via built-in backend: ${err instanceof Error ? err.message : String(err)}. Your record is preserved.`,
        shortcode,
      });
    } finally {
      setRetryingCards((prev) => {
        const next = new Set(prev);
        next.delete(shortcode);
        return next;
      });
    }
  };

  const hasFilters = Boolean(q || tagFilter || collectionFilter || stateFilter);

  const activePageMeta = getActivePageLabel(route.view, detailTitle);

  return (
    <div className="flex min-h-screen bg-[#151412] text-[#f4f1ec]">
      <a
        href="#main-content"
        className="sr-only focus:fixed focus:left-3 focus:top-3 focus:z-[80] focus:not-sr-only focus:rounded-lg focus:bg-[#e87a3d] focus:px-3 focus:py-2 focus:text-xs focus:font-semibold focus:text-[#151412] focus:outline-none"
      >
        Skip to content
      </a>

      {/* Collapsible Left Sidebar + Mobile Drawer */}
      <AppSidebar
        activeView={route.view}
        onNavigate={navigate}
        onToggleHealth={() => {
          const next = !showEnv;
          setShowEnv(next);
          if (next) void checkHealth(true);
        }}
        healthOpen={showEnv}
        mobileOpen={mobileNavOpen}
        onMobileOpenChange={setMobileNavOpen}
        recycleBinCount={recycleBinCount}
      />

      {/* Right Shell Column */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Universal Top Navbar */}
        <header className="sticky top-0 z-30 flex h-14 shrink-0 items-center justify-between gap-3 border-b border-[#2b2722] bg-[#151412]/90 px-3 backdrop-blur-md sm:px-5">
          <div className="flex min-w-0 items-center gap-2.5">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              aria-label="Open navigation menu"
              aria-expanded={mobileNavOpen}
              className="inline-flex shrink-0 items-center justify-center rounded-lg border border-[#332f29] bg-[#1d1b18] p-2 text-[#f4f1ec] transition hover:border-[#e87a3d]/60 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#e87a3d]/70 lg:hidden"
            >
              <Menu className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => navigate('/')}
              className="flex shrink-0 items-center lg:hidden"
              aria-label="Hikidashi Home"
            >
              <img src="/icon.svg" alt="" className="h-6 w-6 rounded-md" />
            </button>
            <div className="min-w-0">
              <div className="truncate text-[10px] font-medium uppercase tracking-wider text-[#847d73]">
                {activePageMeta.section}
              </div>
              <div className="flex min-w-0 items-center gap-1.5 text-sm font-semibold text-[#f4f1ec]">
                {activePageMeta.breadcrumbRoot && activePageMeta.breadcrumbPath ? (
                  <>
                    <button
                      type="button"
                      onClick={() => navigate(activePageMeta.breadcrumbPath!)}
                      className="shrink-0 text-[#9d9589] transition hover:text-[#e87a3d]"
                    >
                      {activePageMeta.breadcrumbRoot}
                    </button>
                    <span className="text-[#5b554d]">/</span>
                    <span className="truncate">{activePageMeta.label}</span>
                  </>
                ) : (
                  <span className="truncate">{activePageMeta.label}</span>
                )}
              </div>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {/* + Add Link CTA */}
            <button
              type="button"
              onClick={handleOpenAddModal}
              className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg bg-[#e87a3d] px-2.5 py-1.5 text-xs font-semibold text-[#151412] transition hover:bg-[#f08b53] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#e87a3d]/70 sm:px-3"
            >
              <Plus className="h-3.5 w-3.5" />
              <span className="sm:hidden">Add</span>
              <span className="hidden sm:inline">Add Link</span>
            </button>

            {/* Pipeline Lab Live Status Button */}
            <button
              type="button"
              onClick={() => navigate('/pipeline-lab')}
              title="Pipeline Lab — Active Extraction Runs"
              aria-label="Pipeline Lab"
              className={`relative inline-flex shrink-0 items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition focus:outline-none focus-visible:ring-2 focus-visible:ring-[#e87a3d]/70 ${
                route.view === 'pipeline-lab'
                  ? 'border-[#6ba4e8] bg-[#6ba4e8]/15 text-[#8fbef2]'
                  : 'border-[#332f29] bg-[#1d1b18] text-[#b9b2a7] hover:border-[#6ba4e8]/60 hover:text-[#f4f1ec]'
              }`}
            >
              <span className="relative flex h-3.5 w-3.5 items-center justify-center">
                <Activity className="h-3.5 w-3.5" />
                {pipelineActiveCount > 0 && (
                  <span className="absolute -right-1 -top-1 flex h-2 w-2">
                    <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-[#60a5fa] opacity-80" />
                    <span className="relative inline-flex h-2 w-2 rounded-full bg-[#60a5fa]" />
                  </span>
                )}
              </span>
              <span className="hidden md:inline">Pipeline</span>
              {pipelineActiveCount > 0 && (
                <span className="rounded bg-[#6ba4e8]/20 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[#8fbef2] tabular-nums">
                  {pipelineActiveCount}
                </span>
              )}
            </button>

            {/* Error Observatory Live Count Button */}
            <button
              type="button"
              onClick={() => navigate('/error-observatory')}
              title="Error Observatory — Diagnostics & Failures"
              aria-label="Error Observatory"
              className={`relative inline-flex shrink-0 items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition focus:outline-none focus-visible:ring-2 focus-visible:ring-[#e87a3d]/70 ${
                route.view === 'error-observatory'
                  ? 'border-[#d45a4f] bg-[#d45a4f]/15 text-[#ef877d]'
                  : 'border-[#332f29] bg-[#1d1b18] text-[#b9b2a7] hover:border-[#d45a4f]/60 hover:text-[#f4f1ec]'
              }`}
            >
              <ShieldAlert className={`h-3.5 w-3.5 ${unresolvedErrorCount > 0 ? 'text-[#ef877d]' : ''}`} />
              <span className="hidden md:inline">Errors</span>
              {unresolvedErrorCount > 0 && (
                <span className="rounded bg-[#d45a4f]/25 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[#ef877d] tabular-nums">
                  {unresolvedErrorCount}
                </span>
              )}
            </button>

            {/* Recycle Bin Button */}
            <button
              type="button"
              onClick={() => navigate('/recycle-bin')}
              title="Recycle Bin — Deleted Captures & Auto-Delete Policy"
              aria-label="Recycle Bin"
              className={`relative inline-flex shrink-0 items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition focus:outline-none focus-visible:ring-2 focus-visible:ring-[#e87a3d]/70 ${
                route.view === 'recycle-bin'
                  ? 'border-[#e87a3d] bg-[#e87a3d]/15 text-[#e87a3d]'
                  : 'border-[#332f29] bg-[#1d1b18] text-[#b9b2a7] hover:border-[#e87a3d]/60 hover:text-[#f4f1ec]'
              }`}
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span className="hidden lg:inline">Bin</span>
              {recycleBinCount > 0 && (
                <span className="rounded bg-[#e87a3d]/20 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[#f3a072] tabular-nums">
                  {recycleBinCount}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => {
                const next = !showEnv;
                setShowEnv(next);
                if (next) void checkHealth(true);
              }}
              aria-expanded={showEnv}
              title="Local Tools & Health Diagnostics"
              className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition focus:outline-none focus-visible:ring-2 focus-visible:ring-[#e87a3d]/70 ${
                showEnv
                  ? 'border-[#e87a3d] bg-[#e87a3d]/15 text-[#e87a3d]'
                  : 'border-[#332f29] bg-[#1d1b18] text-[#b9b2a7] hover:border-[#e87a3d]/60 hover:text-[#f4f1ec]'
              }`}
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
              <span className="hidden xl:inline">Health</span>
            </button>
            <div className="lg:hidden">
              <PWAInstallButton />
            </div>
          </div>
        </header>

      {/* Honest Health Warning Banner (only shown if backend/health actually fails) */}
      {healthError && (
        <div className="border-b border-[#d45a4f]/40 bg-[#d45a4f]/10">
          <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-2 px-4 py-2 text-xs text-[#f4f1ec]">
            <div className="flex items-center gap-2">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-[#d45a4f]" />
              <span>{healthError}</span>
            </div>
            <button
              type="button"
              disabled={checkingHealth}
              onClick={() => void checkHealth(true)}
              className="inline-flex items-center gap-1 rounded border border-[#d45a4f]/50 bg-[#151412] px-2.5 py-1 text-[11px] font-medium text-[#f4f1ec] hover:border-[#e87a3d] disabled:opacity-50"
            >
              <RefreshCw className={`h-3 w-3 ${checkingHealth ? 'animate-spin' : ''}`} />
              Retry Connection
            </button>
          </div>
        </div>
      )}

      {/* Optional Local Dependencies & Health Check Drawer */}
      {showEnv && (
        <div className="border-b border-[#332f29] bg-[#1d1b18]">
          <div className="mx-auto max-w-6xl px-4 py-4">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-xs font-semibold uppercase tracking-wider text-[#f4f1ec]">
                  Built-In Backend Health & Local Runtime Check
                </h2>
                <p className="mt-0.5 font-mono text-[11px] text-[#847d73]">
                  {env ? `DB: ${env.db_path} · Schema: ${env.schema_source} · Python ${env.python}` : 'Checking backend...'}
                </p>
              </div>
              <div className="flex items-center gap-2">
                {health && health.media_storage.orphaned_videos.length > 0 && (
                  <button
                    type="button"
                    disabled={restoringMedia}
                    onClick={() => void handleRestoreMedia()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[#e87a3d] px-2.5 py-1 text-[11px] font-semibold text-[#151412] hover:bg-[#f08b53] disabled:opacity-60"
                  >
                    {restoringMedia ? <Loader2 className="h-3 w-3 animate-spin" /> : <HardDriveUpload className="h-3 w-3" />}
                    Restore {health.media_storage.orphaned_videos.length} Orphaned Video(s)
                  </button>
                )}
                <button
                  type="button"
                  disabled={checkingHealth}
                  onClick={() => void checkHealth(true)}
                  className="inline-flex items-center gap-1 rounded-lg border border-[#332f29] bg-[#151412] px-2.5 py-1 text-[11px] text-[#b9b2a7] hover:border-[#e87a3d] hover:text-[#f4f1ec]"
                >
                  <RefreshCw className={`h-3 w-3 ${checkingHealth ? 'animate-spin' : ''}`} />
                  Retry Check
                </button>
                <button
                  type="button"
                  onClick={() => setShowEnv(false)}
                  className="rounded p-1 text-[#847d73] hover:text-[#f4f1ec]"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            {health && (
              <div className="mb-3 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4 text-[11px]">
                <div className="rounded-lg border border-[#332f29] bg-[#151412] p-2.5">
                  <div className="flex items-center justify-between font-medium text-[#f4f1ec]">
                    <span>Express Backend</span>
                    <span className={health.backend.ok ? 'text-[#4ea876]' : 'text-[#d45a4f]'}>
                      {health.backend.ok ? 'OK' : 'Error'}
                    </span>
                  </div>
                  <div className="mt-1 font-mono text-[#847d73]">{health.backend.runtime} · up {health.backend.uptime_s}s</div>
                </div>
                <div className="rounded-lg border border-[#332f29] bg-[#151412] p-2.5">
                  <div className="flex items-center justify-between font-medium text-[#f4f1ec]">
                    <span>Python Bridge</span>
                    <span className={health.python_bridge.ok ? 'text-[#4ea876]' : 'text-[#d45a4f]'}>
                      {health.python_bridge.ok ? 'OK' : 'Error'}
                    </span>
                  </div>
                  <div className="mt-1 font-mono text-[#847d73]">
                    {health.python_bridge.binary} {health.python_bridge.version || health.python_bridge.error || ''}
                  </div>
                </div>
                <div className="rounded-lg border border-[#332f29] bg-[#151412] p-2.5">
                  <div className="flex items-center justify-between font-medium text-[#f4f1ec]">
                    <span>SQLite DB</span>
                    <span className={health.sqlite.ok ? 'text-[#4ea876]' : 'text-[#d45a4f]'}>
                      {health.sqlite.integrity}
                    </span>
                  </div>
                  <div className="mt-1 font-mono text-[#847d73]">
                    {health.sqlite.counts?.item ?? 0} reels · {health.sqlite.counts?.entities ?? 0} resources · {health.sqlite.journal_mode || ''}
                  </div>
                </div>
                <div className="rounded-lg border border-[#332f29] bg-[#151412] p-2.5">
                  <div className="flex items-center justify-between font-medium text-[#f4f1ec]">
                    <span>Media Storage</span>
                    <span className={health.media_storage.ok ? 'text-[#4ea876]' : 'text-[#d9a043]'}>
                      {health.media_storage.ok ? 'OK' : 'Check'}
                    </span>
                  </div>
                  <div className="mt-1 font-mono text-[#847d73]">
                    {health.media_storage.video_files} mp4 · {health.media_storage.thumb_files} jpg · {health.media_storage.audio_files} wav · {health.media_storage.frame_files} png
                  </div>
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
              {(env?.tools || []).map((dep) => (
                <div
                  key={dep.id}
                  className="rounded-lg border border-[#332f29] bg-[#151412] p-3 text-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 font-semibold text-[#f4f1ec]">
                      {dep.available ? (
                        <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[#4ea876]" />
                      ) : (
                        <XCircle className="h-3.5 w-3.5 shrink-0 text-[#d45a4f]" />
                      )}
                      {dep.name}
                    </div>
                    <span
                      className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${
                        dep.available
                          ? 'border-[#4ea876]/40 bg-[#4ea876]/10 text-[#4ea876]'
                          : 'border-[#d45a4f]/40 bg-[#d45a4f]/10 text-[#d45a4f]'
                      }`}
                    >
                      {dep.available ? 'Available' : 'Unavailable'}
                    </span>
                  </div>
                  <div className="mt-1.5 space-y-1 text-[11px] text-[#b9b2a7]">
                    <div>
                      <span className="text-[#847d73]">Version: </span>
                      <span className="font-mono text-[#f4f1ec]">{dep.version || 'Not detected'}</span>
                    </div>
                    <div>
                      <span className="text-[#847d73]">Stage: </span>
                      {dep.stage}
                    </div>
                    <div>
                      <span className="text-[#847d73]">Provider: </span>
                      {dep.provider}
                    </div>
                    <div>
                      <span className="text-[#847d73]">Health: </span>
                      {dep.health_check}
                    </div>
                    <div>
                      <span className="text-[#847d73]">Install: </span>
                      {dep.install_method} ·{' '}
                      <span className="text-[#f4f1ec]">
                        {dep.installable_here ? 'Supported here' : 'OS-managed'}
                      </span>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Main Content Router */}
      <main id="main-content" className="min-w-0 flex-1">
        {route.view === 'extractor' ? (
          <ExtractorView
            onOpenDetail={handleOpenExtractorDetail}
            onOpenAddLink={handleOpenAddModal}
            onOpenRecycleBin={() => navigate('/recycle-bin')}
            refreshNonce={extractorRefreshNonce}
          />
        ) : route.view === 'recycle-bin' ? (
          <RecycleBinView
            onBackToExtractor={handleBackToExtractor}
            onOpenDetail={handleOpenExtractorDetail}
            onCountChange={setRecycleBinCount}
          />
        ) : route.view === 'extractor-detail' && route.captureId ? (
          <ExtractorDetailView
            captureId={route.captureId}
            onBack={handleBackToExtractor}
            onTitleChange={setDetailTitle}
            onOpenCapture={handleOpenExtractorDetail}
            onPipelineActivity={handlePipelineActivity}
          />
        ) : route.view === 'capture' ? (
          <CaptureView
            onOpenReel={(sc) => navigate(`/item/${encodeURIComponent(sc)}`)}
          />
        ) : route.view === 'sources' ? (
          <SourceTypesView
            onOpenReel={(sc) => navigate(`/item/${encodeURIComponent(sc)}`)}
            onOpenCapture={() => navigate('/capture')}
          />
        ) : route.view === 'metadata' ? (
          <MetadataView
            onOpenReel={(sc) => navigate(`/item/${encodeURIComponent(sc)}`)}
            onOpenSources={() => navigate('/sources')}
          />
        ) : route.view === 'media-lab' ? (
          <MediaLabView
            onOpenReel={(sc) => navigate(`/item/${encodeURIComponent(sc)}`)}
            onOpenCapture={() => navigate('/capture')}
          />
        ) : route.view === 'visual-lab' ? (
          <VisualLabView
            onOpenReel={(sc) => navigate(`/item/${encodeURIComponent(sc)}`)}
            onOpenCapture={() => navigate('/capture')}
          />
        ) : route.view === 'web-lab' ? (
          <WebLabView
            onOpenReel={(sc) => navigate(`/item/${encodeURIComponent(sc)}`)}
            onOpenCapture={() => navigate('/capture')}
          />
        ) : route.view === 'repo-doc-lab' ? (
          <RepoDocLabView
            onOpenReel={(sc) => navigate(`/item/${encodeURIComponent(sc)}`)}
            onOpenCapture={() => navigate('/capture')}
          />
        ) : route.view === 'understanding-lab' ? (
          <UnderstandingLabView
            onOpenReel={(sc) => navigate(`/item/${encodeURIComponent(sc)}`)}
            onOpenCapture={() => navigate('/capture')}
          />
        ) : route.view === 'capture-detail' && route.captureId ? (
          <CaptureDetailView
            captureId={route.captureId}
            onBack={() => navigate('/pipeline-lab')}
            onOpenReel={(sc) => navigate(`/item/${encodeURIComponent(sc)}`)}
          />
        ) : route.view === 'pipeline-lab' ? (
          <PipelineLabView
            onOpenReel={(sc) => navigate(`/item/${encodeURIComponent(sc)}`)}
            onOpenCapture={() => navigate('/capture')}
            onOpenCaptureDetail={(captureId) => navigate(`/captures/${captureId}`)}
          />
        ) : route.view === 'error-observatory' ? (
          <ErrorObservatoryView />
        ) : route.view === 'discovery-lab' ? (
          <DiscoveryLabView
            onOpenReel={(sc) => navigate(`/item/${encodeURIComponent(sc)}`)}
            onOpenCapture={() => navigate('/capture')}
          />
        ) : route.view === 'entity-lab' ? (
          <EntityLabView
            onOpenReel={(sc) => navigate(`/item/${encodeURIComponent(sc)}`)}
            onOpenCapture={() => navigate('/capture')}
          />
        ) : route.view === 'implicit-lab' ? (
          <ImplicitLabView
            onOpenReel={(sc) => navigate(`/item/${encodeURIComponent(sc)}`)}
            onOpenCapture={() => navigate('/capture')}
          />
        ) : route.view === 'classification-lab' ? (
          <ResourceClassificationLabView
            onOpenReel={(sc) => navigate(`/item/${encodeURIComponent(sc)}`)}
            onOpenCapture={() => navigate('/capture')}
          />
        ) : route.view === 'registry-lab' ? (
          <ResourceRegistryLabView
            onOpenReel={(sc) => navigate(`/item/${encodeURIComponent(sc)}`)}
            onOpenCapture={() => navigate('/capture')}
          />
        ) : route.view === 'evidence-lab' ? (
          <EvidenceLabView
            onOpenReel={(sc) => navigate(`/item/${encodeURIComponent(sc)}`)}
            onOpenCapture={() => navigate('/capture')}
          />
        ) : route.view === 'management-lab' ? (
          <ResourceManagementLabView
            onOpenReel={(sc) => navigate(`/item/${encodeURIComponent(sc)}`)}
          />
        ) : route.view === 'research-lab' ? (
          <ResearchLabView
            initialTab={new URLSearchParams(searchQuery).get('tab') || '3a'}
          />
        ) : route.view === 'relationship-lab' ? (
          <RelationshipLabView
            initialTab={new URLSearchParams(searchQuery).get('tab') || '4a'}
          />
        ) : route.view === 'share' ? (
          <ShareView
            search={searchQuery}
            onOpenItem={(sc) => navigate(`/item/${encodeURIComponent(sc)}`)}
            onBackToLibrary={() => navigate('/')}
            onQueuedChange={handleQueuedChange}
            onItemCaptured={handleItemCaptured}
          />
        ) : route.view === 'stages' ? (
          <StagesView />
        ) : route.view === 'resources' ? (
          <ResourcesView
            selectedId={route.resourceId}
            onSelectResource={(id) => navigate(id ? `/resources/${id}` : '/resources')}
            onOpenReel={(sc) => navigate(`/item/${encodeURIComponent(sc)}`)}
          />
        ) : route.view === 'detail' && route.shortcode ? (
          <DetailView
            shortcode={route.shortcode}
            allCollections={collections.map((c) => c.name)}
            onBack={() => navigate('/')}
            onChanged={() => void loadLibrary(true)}
            onFilterTag={(t) => {
              setTagFilter(t);
              navigate('/');
            }}
            onFilterCollection={(c) => {
              setCollectionFilter(c);
              navigate('/');
            }}
            onOpenResource={(id) => navigate(`/resources/${id}`)}
          />
        ) : (
          <div className="mx-auto max-w-6xl px-4 py-6">
            {/* Desktop Add Reel Capture Panel */}
            <section className="mb-6 rounded-2xl border border-[#332f29] bg-[#1d1b18] p-4 sm:p-5">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h1 className="text-base font-semibold text-[#f4f1ec]">Add Instagram Reel</h1>
                  <p className="text-xs text-[#847d73]">
                    Paste a reel URL or full Instagram share message. Stored directly in Hikidashi&apos;s SQLite library.
                  </p>
                </div>
                <span className="font-mono text-[11px] text-[#847d73]">
                  {items.length} {items.length === 1 ? 'reel' : 'reels'}
                </span>
              </div>

              <form onSubmit={handleAddReel} className="flex flex-col gap-2 sm:flex-row">
                <div className="relative flex-1">
                  <Link2 className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#847d73]" />
                  <input
                    type="text"
                    value={linkInput}
                    onChange={(e) => setLinkInput(e.target.value)}
                    placeholder="https://www.instagram.com/reel/... or pasted share text"
                    maxLength={2000}
                    className="w-full rounded-xl border border-[#332f29] bg-[#151412] py-2.5 pl-9 pr-3 text-sm text-[#f4f1ec] placeholder:text-[#847d73]/80 outline-none transition focus:border-[#e87a3d]"
                  />
                </div>
                <button
                  type="submit"
                  disabled={adding || !linkInput.trim()}
                  className="inline-flex items-center justify-center gap-2 rounded-xl bg-[#e87a3d] px-5 py-2.5 text-sm font-semibold text-[#151412] transition hover:bg-[#f08b53] disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {adding && <Loader2 className="h-4 w-4 animate-spin" />}
                  {adding ? 'Adding...' : 'Add Reel'}
                </button>
              </form>

              {feedback && (
                <div
                  role="status"
                  className={`mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs ${
                    feedback.kind === 'added'
                      ? 'border-[#4ea876]/40 bg-[#4ea876]/10 text-[#4ea876]'
                      : feedback.kind === 'duplicate'
                        ? 'border-[#d9a043]/40 bg-[#d9a043]/10 text-[#d9a043]'
                        : feedback.kind === 'offline'
                          ? 'border-[#d9a043]/40 bg-[#d9a043]/10 text-[#d9a043]'
                          : 'border-[#d45a4f]/40 bg-[#d45a4f]/10 text-[#d45a4f]'
                  }`}
                >
                  <span>{feedback.text}</span>
                  {feedback.shortcode && (
                    <button
                      type="button"
                      onClick={() => navigate(`/item/${encodeURIComponent(feedback.shortcode!)}`)}
                      className="font-semibold underline"
                    >
                      Open Detail Page
                    </button>
                  )}
                </div>
              )}
            </section>

            {/* Search & Filters */}
            <div className="mb-5 flex flex-wrap items-center gap-2">
              <div className="relative min-w-[220px] flex-1">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#847d73]" />
                <input
                  type="text"
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                  placeholder="Search caption, creator, shortcode, tags, collections..."
                  className="w-full rounded-xl border border-[#332f29] bg-[#1d1b18] py-2 pl-9 pr-3 text-xs text-[#f4f1ec] placeholder:text-[#847d73] outline-none focus:border-[#e87a3d]"
                />
              </div>

              <select
                value={stateFilter}
                onChange={(e) => setStateFilter(e.target.value)}
                className="rounded-xl border border-[#332f29] bg-[#1d1b18] px-3 py-2 text-xs text-[#f4f1ec] outline-none focus:border-[#e87a3d]"
              >
                <option value="">All statuses</option>
                {(Object.keys(STAGE_META) as ProcessingStage[]).map((st) => (
                  <option key={st} value={st}>
                    {STAGE_META[st].label}
                  </option>
                ))}
              </select>

              {tags.length > 0 && (
                <select
                  value={tagFilter}
                  onChange={(e) => setTagFilter(e.target.value)}
                  className="rounded-xl border border-[#332f29] bg-[#1d1b18] px-3 py-2 text-xs text-[#f4f1ec] outline-none focus:border-[#e87a3d]"
                >
                  <option value="">All tags</option>
                  {tags.map((t) => (
                    <option key={t.name} value={t.name}>
                      {t.name} ({t.count})
                    </option>
                  ))}
                </select>
              )}

              {collections.length > 0 && (
                <select
                  value={collectionFilter}
                  onChange={(e) => setCollectionFilter(e.target.value)}
                  className="rounded-xl border border-[#332f29] bg-[#1d1b18] px-3 py-2 text-xs text-[#f4f1ec] outline-none focus:border-[#e87a3d]"
                >
                  <option value="">All collections</option>
                  {collections.map((c) => (
                    <option key={c.name} value={c.name}>
                      {c.name} ({c.count})
                    </option>
                  ))}
                </select>
              )}

              {hasFilters && (
                <button
                  type="button"
                  onClick={() => {
                    setQ('');
                    setTagFilter('');
                    setCollectionFilter('');
                    setStateFilter('');
                  }}
                  className="inline-flex items-center gap-1 rounded-xl border border-[#332f29] px-3 py-2 text-xs text-[#b9b2a7] hover:text-[#f4f1ec]"
                >
                  <X className="h-3.5 w-3.5" />
                  Clear
                </button>
              )}
            </div>

            {/* Library Grid */}
            {loading ? (
              <div className="flex items-center justify-center py-20 text-sm text-[#847d73]">
                <Loader2 className="mr-2 h-4 w-4 animate-spin text-[#e87a3d]" />
                Loading Hikidashi library...
              </div>
            ) : items.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-[#332f29] bg-[#1d1b18]/50 px-6 py-16 text-center">
                <p className="text-sm font-medium text-[#f4f1ec]">
                  {hasFilters ? 'No reels match your current filters.' : 'Your Hikidashi library is empty.'}
                </p>
                <p className="mx-auto mt-1.5 max-w-md text-xs leading-relaxed text-[#847d73]">
                  Paste an Instagram Reel URL above (or share a reel from Instagram on Android after installing the app).
                  Captured reels appear immediately and are stored in <span className="font-mono text-[#b9b2a7]">data/hikidashi.db</span>.
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                {items.map((item) => (
                  <article
                    key={item.shortcode}
                    onClick={() => navigate(`/item/${encodeURIComponent(item.shortcode)}`)}
                    className="group flex cursor-pointer flex-col overflow-hidden rounded-2xl border border-[#332f29] bg-[#1d1b18] transition hover:border-[#e87a3d]/70"
                  >
                    <div className="relative aspect-[4/5] w-full overflow-hidden bg-[#151412]">
                      {item.thumb ? (
                        <img
                          src={item.thumb}
                          alt=""
                          className="h-full w-full object-cover transition duration-300 group-hover:scale-[1.02]"
                        />
                      ) : (
                        <div className="flex h-full flex-col items-center justify-center gap-2 p-4 text-center">
                          <VideoOff className="h-6 w-6 text-[#847d73]" />
                          <span className="font-mono text-[11px] text-[#847d73]">{item.shortcode}</span>
                        </div>
                      )}
                      <div className="absolute left-2.5 top-2.5">
                        <StatusBadge stage={item.processing_stage} />
                      </div>
                      {item.duration != null && (
                        <span className="absolute bottom-2 right-2 rounded bg-black/75 px-1.5 py-0.5 font-mono text-[10px] text-white">
                          {formatDuration(item.duration)}
                        </span>
                      )}
                    </div>

                    <div className="flex flex-1 flex-col gap-2 p-3.5">
                      <div className="flex items-start justify-between gap-2">
                        <h3 className="line-clamp-2 text-sm font-semibold text-[#f4f1ec]">
                          {item.title || item.shortcode}
                        </h3>
                        <a
                          href={item.permalink}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={(e) => e.stopPropagation()}
                          className="shrink-0 text-[#847d73] hover:text-[#e87a3d]"
                          title="Open on Instagram"
                        >
                          <ExternalLink className="h-3.5 w-3.5" />
                        </a>
                      </div>

                      <div className="flex items-center justify-between text-[11px] text-[#847d73]">
                        <span>{item.author ? `@${item.author}` : 'Unknown creator'}</span>
                        <span>{formatDate(item.saved_at)}</span>
                      </div>

                      {item.caption && (
                        <p className="line-clamp-2 text-xs leading-relaxed text-[#b9b2a7]">{item.caption}</p>
                      )}

                      {(item.primary_tag || item.user_tags.length > 0 || item.collections.length > 0) && (
                        <div className="mt-auto flex flex-wrap gap-1 pt-1">
                          {item.primary_tag && (
                            <span className="rounded bg-[#e87a3d]/15 px-1.5 py-0.5 text-[10px] font-medium text-[#e87a3d]">
                              {item.primary_tag}
                            </span>
                          )}
                          {item.user_tags.slice(0, 3).map((t) => (
                            <span
                              key={t}
                              className="rounded border border-[#332f29] bg-[#26231f] px-1.5 py-0.5 text-[10px] text-[#b9b2a7]"
                            >
                              {t}
                            </span>
                          ))}
                          {item.collections.slice(0, 2).map((c) => (
                            <span
                              key={c}
                              className="rounded border border-[#332f29] bg-[#151412] px-1.5 py-0.5 text-[10px] text-[#847d73]"
                            >
                              {c}
                            </span>
                          ))}
                        </div>
                      )}

                      {RETRYABLE_STAGES.has(item.processing_stage) && (
                        <button
                          type="button"
                          disabled={retryingCards.has(item.shortcode)}
                          onClick={(e) => void handleRetryCard(e, item.shortcode)}
                          className="mt-1 inline-flex items-center justify-center gap-1.5 rounded-lg border border-[#332f29] bg-[#26231f] py-1.5 text-[11px] font-medium text-[#f4f1ec] hover:border-[#e87a3d] disabled:cursor-not-allowed disabled:opacity-60"
                        >
                          <RefreshCw
                            className={`h-3 w-3 ${retryingCards.has(item.shortcode) ? 'animate-spin' : ''}`}
                          />
                          {retryingCards.has(item.shortcode) ? 'Retrying...' : 'Retry Process'}
                        </button>
                      )}
                    </div>
                  </article>
                ))}
              </div>
            )}
          </div>
        )}
      </main>
      </div>

      {/* Universal + Add Link Modal */}
      {addModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="add-link-modal-title"
          onClick={() => !addSubmitting && setAddModalOpen(false)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg rounded-2xl border border-[#332f29] bg-[#1d1b18] p-5 shadow-2xl sm:p-6"
          >
            <div className="mb-4 flex items-center justify-between gap-2">
              <div>
                <h2 id="add-link-modal-title" className="text-base font-semibold text-[#f4f1ec]">
                  Add Link to Extractor
                </h2>
                <p className="mt-0.5 text-xs text-[#847d73]">
                  Paste one or more URLs (articles, Reddit, social posts, products, GitHub, videos). Extraction begins immediately.
                </p>
              </div>
              <button
                type="button"
                disabled={addSubmitting}
                onClick={() => setAddModalOpen(false)}
                className="rounded-lg p-1 text-[#847d73] hover:bg-[#151412] hover:text-[#f4f1ec]"
                aria-label="Close modal"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={(e) => void handleAddLinksSubmit(e)} className="space-y-3.5">
              <div>
                <div className="mb-1.5 flex items-center justify-between gap-2">
                  <label className="block text-xs font-medium text-[#d8d1c7]">
                    URL(s) — paste one or many
                  </label>
                  {detectedModalUrls.length > 0 && (
                    <span className="text-[11px] font-medium text-[#e87a3d]">
                      {detectedModalUrls.length} URL{detectedModalUrls.length === 1 ? '' : 's'} detected
                      {detectedModalUrls.length > 1 ? ' · parallel queue' : ''}
                    </span>
                  )}
                </div>
                <textarea
                  rows={4}
                  autoFocus
                  value={addUrlsText}
                  onChange={(e) => setAddUrlsText(e.target.value)}
                  placeholder="https://www.reddit.com/r/...&#10;https://example.com/article"
                  className="w-full rounded-xl border border-[#332f29] bg-[#151412] p-3 font-mono text-xs text-[#f4f1ec] placeholder:text-[#6f685f] outline-none transition focus:border-[#e87a3d]"
                />
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-medium text-[#b9b2a7]">
                    Tag (optional)
                  </label>
                  <input
                    type="text"
                    value={addTagText}
                    onChange={(e) => setAddTagText(e.target.value)}
                    placeholder="e.g. research, shopping"
                    className="w-full rounded-xl border border-[#332f29] bg-[#151412] px-3 py-2 text-xs text-[#f4f1ec] placeholder:text-[#6f685f] outline-none focus:border-[#e87a3d]"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-[#b9b2a7]">
                    Note (optional)
                  </label>
                  <input
                    type="text"
                    value={addNoteText}
                    onChange={(e) => setAddNoteText(e.target.value)}
                    placeholder="Why you saved this"
                    className="w-full rounded-xl border border-[#332f29] bg-[#151412] px-3 py-2 text-xs text-[#f4f1ec] placeholder:text-[#6f685f] outline-none focus:border-[#e87a3d]"
                  />
                </div>
              </div>

              {addModalError && (
                <div className="rounded-xl border border-[#d45a4f]/40 bg-[#d45a4f]/10 px-3 py-2 text-xs text-[#ef877d]">
                  {addModalError}
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  disabled={addSubmitting}
                  onClick={() => setAddModalOpen(false)}
                  className="rounded-xl border border-[#332f29] bg-[#151412] px-4 py-2 text-xs font-medium text-[#b9b2a7] hover:text-[#f4f1ec]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={addSubmitting || detectedModalUrls.length === 0}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-[#e87a3d] px-4 py-2 text-xs font-semibold text-[#151412] transition hover:bg-[#f08b53] disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {addSubmitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  {addSubmitting
                    ? 'Saving & Queueing...'
                    : detectedModalUrls.length > 1
                      ? `Save & Extract All (${detectedModalUrls.length})`
                      : 'Save & Extract'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <OfflineIndicator queuedCount={queuedCount} />
    </div>
  );
}
