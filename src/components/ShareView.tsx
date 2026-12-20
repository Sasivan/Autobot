import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowRight, CheckCircle2, Circle, Loader2, RefreshCw, Share2, XCircle } from 'lucide-react';
import {
  enqueueOfflineShare,
  extractShareText,
  hasInstagramReelPattern,
  submitReelLink,
} from '../lib/share';
import { RETRYABLE_STAGES, STAGE_META, type ProgressResponse, type ReelDetail, type RetryResponse } from '../types';

interface ShareViewProps {
  search: string;
  onOpenItem: (shortcode: string) => void;
  onBackToLibrary: () => void;
  onQueuedChange: () => void;
  onItemCaptured: (item: ReelDetail) => void;
}

export const ShareView: React.FC<ShareViewProps> = ({
  search,
  onOpenItem,
  onBackToLibrary,
  onQueuedChange,
  onItemCaptured,
}) => {
  const [status, setStatus] = useState<
    'adding' | 'added' | 'had' | 'queued_offline' | 'none' | 'failed'
  >('adding');
  const [shortcode, setShortcode] = useState('');
  const [error, setError] = useState('');
  const [progress, setProgress] = useState<ProgressResponse | null>(null);
  const [item, setItem] = useState<ReelDetail | null>(null);
  const [retrying, setRetrying] = useState(false);
  const [retryError, setRetryError] = useState('');

  // Prevent duplicate POST /api/items calls caused by parent re-renders.
  const submittedSearchRef = useRef<string | null>(null);

  const poll = useCallback(async (code: string) => {
    try {
      const [pRes, iRes] = await Promise.all([
        fetch(`/api/items/${encodeURIComponent(code)}/progress`),
        fetch(`/api/items/${encodeURIComponent(code)}`),
      ]);
      if (pRes.ok && (pRes.headers.get('content-type') || '').includes('application/json')) {
        setProgress((await pRes.json()) as ProgressResponse);
      }
      if (iRes.ok && (iRes.headers.get('content-type') || '').includes('application/json')) {
        const fetched = (await iRes.json()) as ReelDetail;
        setItem(fetched);
        onItemCaptured(fetched);
      }
    } catch {
      // Transient blip; polling will retry.
    }
  }, [onItemCaptured]);

  useEffect(() => {
    if (submittedSearchRef.current === search) return;
    submittedSearchRef.current = search;

    const params = new URLSearchParams(search);
    const { text, title } = extractShareText(params);
    if (!text) {
      setStatus('none');
      return;
    }

    if (!hasInstagramReelPattern(text)) {
      setError(
        'The shared payload did not contain a supported Instagram Reel or post URL (instagram.com/reel/..., /p/..., or instagr.am/...).'
      );
      setStatus('failed');
      return;
    }

    let cancelled = false;
    setStatus('adding');
    setError('');

    (async () => {
      const outcome = await submitReelLink(text, title);
      if (cancelled) return;

      if (!outcome.ok) {
        if (outcome.offline || outcome.code === 'backend_unavailable') {
          enqueueOfflineShare({ text, title });
          onQueuedChange();
          setError(outcome.error || 'Queued offline for sync when the server is reachable.');
          setStatus('queued_offline');
          return;
        }
        setError(outcome.error || 'Could not capture shared link.');
        setStatus('failed');
        return;
      }

      if (outcome.shortcode) {
        setShortcode(outcome.shortcode);
      }
      if (outcome.item) {
        const captured = outcome.item as ReelDetail;
        setItem(captured);
        onItemCaptured(captured);
      }
      setStatus(outcome.added ? 'added' : 'had');
      if (outcome.shortcode) {
        void poll(outcome.shortcode);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [search, onQueuedChange, onItemCaptured, poll]);

  useEffect(() => {
    if (!shortcode) return;
    const busy =
      !progress ||
      Boolean(STAGE_META[progress.processing_stage]?.busy) ||
      progress.job?.status === 'running';
    if (!busy) return;
    const timer = setInterval(() => void poll(shortcode), 1500);
    return () => clearInterval(timer);
  }, [shortcode, progress, poll]);

  const handleRetry = async () => {
    if (!shortcode) return;
    setRetrying(true);
    setRetryError('');
    try {
      const res = await fetch(`/api/items/${encodeURIComponent(shortcode)}/retry`, {
        method: 'POST',
      });
      const isJson = (res.headers.get('content-type') || '').includes('application/json');
      if (!isJson) {
        setRetryError(`Retry failed (HTTP ${res.status}).`);
        return;
      }
      const data = (await res.json()) as RetryResponse;
      if (!res.ok) {
        setRetryError(data.error || `Retry failed (HTTP ${res.status}).`);
        return;
      }
      if (data.blocked_dependency) {
        setRetryError(data.message || data.error || `Missing dependency: ${data.missing_dependency || 'unknown'}.`);
      }
      if (data.item) {
        setItem(data.item);
        onItemCaptured(data.item);
      }
      await poll(shortcode);
    } catch (err) {
      setRetryError(`Could not reach built-in backend to retry: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setRetrying(false);
    }
  };

  return (
    <div className="mx-auto max-w-lg px-4 py-12">
      <div className="rounded-2xl border border-[#332f29] bg-[#1d1b18] p-6 shadow-xl">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#e87a3d]/15 text-[#e87a3d]">
            <Share2 className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-lg font-semibold text-[#f4f1ec]">Instagram Share Capture</h1>
            <p className="text-xs text-[#847d73]">Web Share Target receiver · zero-cost local pipeline</p>
          </div>
        </div>

        <div className="mt-5 rounded-xl border border-[#332f29] bg-[#151412] p-4 text-sm">
          {status === 'adding' && (
            <div className="flex items-center gap-2 text-[#e87a3d]">
              <Loader2 className="h-4 w-4 animate-spin" />
              Saving shared reel link to Hikidashi...
            </div>
          )}
          {status === 'none' && (
            <p className="text-[#b9b2a7]">
              No Instagram URL was included in the share payload. Share a Reel from Instagram or paste a link in the library.
            </p>
          )}
          {status === 'queued_offline' && (
            <div className="space-y-1 text-[#d9a043]">
              <p className="font-medium">Queued offline — not saved to database yet.</p>
              <p className="text-xs text-[#b9b2a7]">{error}</p>
            </div>
          )}
          {status === 'failed' && (
            <div className="space-y-1 text-[#d45a4f]">
              <p className="font-medium">Capture failed</p>
              <p className="text-xs text-[#b9b2a7]">{error}</p>
            </div>
          )}
          {status === 'added' && (
            <div className="space-y-1 text-[#4ea876]">
              <p className="font-medium">Capture successful — reel saved to your library.</p>
              <p className="text-xs text-[#b9b2a7]">
                {progress?.processing_stage === 'media_unavailable'
                  ? 'Media could not be retrieved automatically, but your link is preserved.'
                  : 'Background processing runs independently; you can return to the library now.'}
              </p>
            </div>
          )}
          {status === 'had' && (
            <p className="text-[#b9b2a7]">
              Duplicate reel — this Instagram post is already saved in your library.
            </p>
          )}
        </div>

        {item && (
          <div className="mt-4 flex items-center gap-3 rounded-xl border border-[#332f29] bg-[#26231f]/60 p-3">
            {item.thumb ? (
              <img src={item.thumb} alt="" className="h-14 w-14 rounded-lg object-cover" />
            ) : (
              <div className="flex h-14 w-14 items-center justify-center rounded-lg bg-[#151412] font-mono text-[10px] text-[#847d73]">
                {item.shortcode.slice(0, 6)}
              </div>
            )}
            <div className="min-w-0 flex-1">
              <div className="truncate font-mono text-xs text-[#e87a3d]">{item.shortcode}</div>
              <div className="truncate text-sm font-medium text-[#f4f1ec]">
                {item.title || item.author || item.permalink}
              </div>
            </div>
          </div>
        )}

        {progress && (
          <ol className="mt-5 space-y-2.5">
            {progress.stages.map((s) => (
              <li
                key={s.stage}
                className="flex items-start justify-between gap-3 rounded-lg border border-[#332f29]/70 bg-[#151412]/70 px-3 py-2 text-xs"
              >
                <div className="flex items-center gap-2">
                  {s.state === 'done' && <CheckCircle2 className="h-4 w-4 text-[#4ea876]" />}
                  {s.state === 'running' && <Loader2 className="h-4 w-4 animate-spin text-[#e87a3d]" />}
                  {s.state === 'failed' && <XCircle className="h-4 w-4 text-[#d45a4f]" />}
                  {(s.state === 'waiting' || s.state === 'off') && (
                    <Circle className="h-4 w-4 text-[#847d73]" />
                  )}
                  <span className={s.state === 'off' ? 'text-[#847d73]' : 'text-[#f4f1ec]'}>{s.label}</span>
                </div>
                <span className="max-w-[55%] text-right text-[11px] text-[#847d73]">
                  {s.reason || s.state}
                </span>
              </li>
            ))}
          </ol>
        )}

        {retryError && (
          <div
            role="alert"
            className="mt-4 rounded-lg border border-[#d45a4f]/40 bg-[#d45a4f]/10 px-3 py-2 text-xs text-[#d45a4f]"
          >
            {retryError}
          </div>
        )}

        <div className="mt-6 flex flex-wrap gap-2">
          {shortcode && (
            <button
              type="button"
              onClick={() => onOpenItem(shortcode)}
              className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-[#e87a3d] px-4 py-2 text-sm font-semibold text-[#151412] hover:bg-[#f08b53]"
            >
              Open Detail Page
              <ArrowRight className="h-4 w-4" />
            </button>
          )}
          {progress && RETRYABLE_STAGES.has(progress.processing_stage) && (
            <button
              type="button"
              disabled={retrying || progress.job?.status === 'running'}
              onClick={handleRetry}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#332f29] bg-[#26231f] px-3 py-2 text-sm font-medium text-[#f4f1ec] hover:border-[#e87a3d] disabled:cursor-not-allowed disabled:opacity-60"
            >
              <RefreshCw className={`h-4 w-4 ${retrying || progress.job?.status === 'running' ? 'animate-spin' : ''}`} />
              {retrying || progress.job?.status === 'running' ? 'Retrying...' : 'Retry Process'}
            </button>
          )}
          <button
            type="button"
            onClick={onBackToLibrary}
            className="rounded-lg border border-[#332f29] px-4 py-2 text-sm font-medium text-[#b9b2a7] hover:text-[#f4f1ec]"
          >
            Go to Library
          </button>
        </div>
      </div>
    </div>
  );
};
