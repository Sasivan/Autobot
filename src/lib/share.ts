const QUEUE_KEY = 'hikidashi.offline_share_queue.v1';

export interface QueuedShare {
  text: string;
  title?: string;
  queuedAt: number;
}

export interface SubmitReelOutcome {
  ok: boolean;
  offline?: boolean;
  code?: string;
  error?: string;
  shortcode?: string;
  added?: boolean;
  item?: unknown;
}

export function extractShareText(params: URLSearchParams): { text: string; title: string } {
  const url = params.get('url')?.trim() || '';
  const text = params.get('text')?.trim() || '';
  const title = params.get('title')?.trim() || '';
  const combined = [url, text, title].filter(Boolean).join(' ');
  return { text: combined, title };
}

export function hasInstagramReelPattern(input: string): boolean {
  const cleaned = input.trim().replace(/\\\//g, '/');
  return /(?:instagram\.com|instagr\.am)\/(?:[a-z]{2}(?:[-_][a-zA-Z]{2,4})?\/)?(?:share\/)?(?:p|reel|reels|tv)\/[A-Za-z0-9_-]+/i.test(
    cleaned
  ) || /(?:instagram\.com|instagr\.am)\/share\/(?!reel\b|reels\b|p\b|tv\b)[A-Za-z0-9_-]+/i.test(cleaned);
}

export async function submitReelLink(urlText: string, title = ''): Promise<SubmitReelOutcome> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return {
      ok: false,
      offline: true,
      code: 'network_offline',
      error: 'Network unavailable. This reel will be queued locally and synced when you reconnect.',
    };
  }

  let res: Response;
  try {
    res = await fetch('/api/items', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: urlText, title }),
    });
  } catch (err) {
    return {
      ok: false,
      code: 'backend_unavailable',
      error: `Could not reach the built-in backend API (/api/items): ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  const contentType = res.headers.get('content-type') || '';
  if (!contentType.includes('application/json')) {
    return {
      ok: false,
      code: 'backend_unavailable',
      error: `Backend returned an unexpected response (HTTP ${res.status}). Check that the Hikidashi API server is running.`,
    };
  }

  let data: Record<string, unknown>;
  try {
    data = (await res.json()) as Record<string, unknown>;
  } catch {
    return {
      ok: false,
      code: 'invalid_backend_response',
      error: 'Backend returned an unreadable JSON response.',
    };
  }

  if (!res.ok) {
    const code = typeof data.code === 'string' ? data.code : res.status === 503 ? 'db_locked' : 'backend_error';
    const fallback =
      res.status === 503
        ? 'Database is temporarily locked. Please wait a moment and try again.'
        : res.status === 400
          ? 'That is not a valid Instagram Reel or post URL.'
          : `Failed to save reel (HTTP ${res.status}).`;
    return {
      ok: false,
      code,
      error: typeof data.error === 'string' ? data.error : fallback,
    };
  }

  return {
    ok: true,
    shortcode: typeof data.shortcode === 'string' ? data.shortcode : undefined,
    added: Boolean(data.added),
    item: data.item,
  };
}

export function loadOfflineQueue(): QueuedShare[] {
  try {
    const raw = localStorage.getItem(QUEUE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function enqueueOfflineShare(item: Omit<QueuedShare, 'queuedAt'>): QueuedShare[] {
  const current = loadOfflineQueue();
  if (!current.some((q) => q.text === item.text)) {
    current.push({ ...item, queuedAt: Date.now() });
    try {
      localStorage.setItem(QUEUE_KEY, JSON.stringify(current));
    } catch {
      // ignore storage quota errors
    }
  }
  return current;
}

export function removeOfflineShare(text: string): QueuedShare[] {
  const next = loadOfflineQueue().filter((q) => q.text !== text);
  try {
    localStorage.setItem(QUEUE_KEY, JSON.stringify(next));
  } catch {
    // ignore storage errors
  }
  return next;
}

export function formatDuration(seconds: number | null): string {
  if (seconds == null || !Number.isFinite(seconds) || seconds < 0) return '';
  const total = Math.floor(seconds);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function formatTimestampMs(ms: number): string {
  return formatDuration(Math.floor(ms / 1000)) || '0:00';
}

export function formatDate(unixSeconds: number | null): string {
  if (!unixSeconds) return 'Unknown date';
  return new Date(unixSeconds * 1000).toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

export function formatBytes(bytes: number | null): string {
  if (!bytes) return '';
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
