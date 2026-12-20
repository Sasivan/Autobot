/* What a share sheet sent to /share (the manifest's share_target, #52), as
   one string for /api/items to find the link in. Apps differ: some put the
   link in `url`, Instagram's puts it in `text`, a few only in `title`.
   Also includes offline capture queue helpers so shares sent while offline
   are never lost. */

const QUEUE_KEY = "hikidashi.offline_share_queue.v1";

export function sharedText(params: Pick<URLSearchParams, "get">): string {
  return ["url", "text", "title"]
    .map((k) => params.get(k)?.trim())
    .filter(Boolean)
    .join(" ");
}

export interface QueuedShare {
  text: string;
  queuedAt: number;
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

export function enqueueOfflineShare(text: string): QueuedShare[] {
  const current = loadOfflineQueue();
  if (!current.some((q) => q.text === text)) {
    current.push({ text, queuedAt: Date.now() });
    try {
      localStorage.setItem(QUEUE_KEY, JSON.stringify(current));
    } catch {
      // Storage full or unavailable
    }
  }
  return current;
}

export function removeOfflineShare(text: string): QueuedShare[] {
  const next = loadOfflineQueue().filter((q) => q.text !== text);
  try {
    localStorage.setItem(QUEUE_KEY, JSON.stringify(next));
  } catch {
    // Storage unavailable
  }
  return next;
}
