import type { CaptureFullPayload, CaptureRecord, CapturesListResponse } from '../types';

const DB_NAME = 'hikidashi_captures_v1';
const DB_VERSION = 1;
const CAPTURES_STORE = 'captures';
const DETAILS_STORE = 'capture_details';
const TOMBSTONE_STORAGE_KEY = 'hikidashi.deletedTombstones.v1';
const MAX_TOMBSTONES = 500;

export interface DeletedTombstone {
  capture_key: string;
  original_url: string;
  deleted_at: number;
}

export type TombstoneItemLike = Partial<Pick<CaptureRecord, 'id' | 'capture_key' | 'original_url'>>;

export interface StoredCaptureSnapshot {
  key: string;
  capture: CaptureRecord;
  detail?: CaptureFullPayload | null;
  mirrored_at: number;
}

function normUrl(raw: string | null | undefined): string {
  return (raw || '').trim().toLowerCase();
}

export function loadDeletedTombstones(): DeletedTombstone[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(TOMBSTONE_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const out: DeletedTombstone[] = [];
    for (const row of parsed) {
      if (!row || typeof row !== 'object') continue;
      const obj = row as Record<string, unknown>;
      const ck = typeof obj.capture_key === 'string' ? obj.capture_key.trim() : '';
      const url = typeof obj.original_url === 'string' ? normUrl(obj.original_url) : '';
      const deletedAt = Number(obj.deleted_at || 0);
      if (ck || url) {
        out.push({
          capture_key: ck,
          original_url: url,
          deleted_at: Number.isFinite(deletedAt) && deletedAt > 0 ? deletedAt : Math.floor(Date.now() / 1000),
        });
      }
    }
    return out;
  } catch {
    return [];
  }
}

function saveDeletedTombstones(entries: DeletedTombstone[]): void {
  if (typeof window === 'undefined') return;
  try {
    const sorted = [...entries]
      .sort((a, b) => b.deleted_at - a.deleted_at)
      .slice(0, MAX_TOMBSTONES);
    window.localStorage.setItem(TOMBSTONE_STORAGE_KEY, JSON.stringify(sorted));
  } catch {
    // ignore localStorage quota errors
  }
}

export function recordDeletedTombstones(items: TombstoneItemLike[]): void {
  if (!Array.isArray(items) || items.length === 0) return;
  const now = Math.floor(Date.now() / 1000);
  const existing = loadDeletedTombstones();
  const byKey = new Map<string, DeletedTombstone>();

  for (const t of existing) {
    const mapKey = `${t.capture_key}||${t.original_url}`;
    byKey.set(mapKey, t);
  }

  for (const item of items) {
    if (!item) continue;
    const ck = (item.capture_key || '').trim();
    const url = normUrl(item.original_url);
    if (!ck && !url) continue;
    const mapKey = `${ck}||${url}`;
    byKey.set(mapKey, {
      capture_key: ck,
      original_url: url,
      deleted_at: now,
    });
  }

  saveDeletedTombstones(Array.from(byKey.values()));
}

export function clearDeletedTombstone(item: TombstoneItemLike | null | undefined): void {
  if (!item) return;
  const ck = (item.capture_key || '').trim();
  const url = normUrl(item.original_url);
  if (!ck && !url) return;
  const existing = loadDeletedTombstones();
  if (existing.length === 0) return;
  const filtered = existing.filter((t) => {
    if (ck && t.capture_key && t.capture_key === ck) return false;
    if (url && t.original_url && t.original_url === url) return false;
    return true;
  });
  if (filtered.length !== existing.length) {
    saveDeletedTombstones(filtered);
  }
}

function isTombstoned(
  item: TombstoneItemLike | null | undefined,
  tombstones: DeletedTombstone[]
): boolean {
  if (!item || tombstones.length === 0) return false;
  const ck = (item.capture_key || '').trim();
  const url = normUrl(item.original_url);
  for (const t of tombstones) {
    if (ck && t.capture_key && t.capture_key === ck) return true;
    if (url && t.original_url && t.original_url === url) return true;
  }
  return false;
}

function getIndexedDB(): IDBFactory | null {
  if (typeof window === 'undefined' || !('indexedDB' in window)) return null;
  return window.indexedDB;
}

function openCaptureDb(): Promise<IDBDatabase | null> {
  const idb = getIndexedDB();
  if (!idb) return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = idb.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(CAPTURES_STORE)) {
          db.createObjectStore(CAPTURES_STORE, { keyPath: 'key' });
        }
        if (!db.objectStoreNames.contains(DETAILS_STORE)) {
          db.createObjectStore(DETAILS_STORE, { keyPath: 'key' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function snapshotKey(capture: Pick<CaptureRecord, 'capture_key' | 'original_url' | 'id'>): string {
  if (capture.capture_key) return capture.capture_key;
  if (capture.original_url) return `url:${capture.original_url.trim().toLowerCase()}`;
  return `id:${capture.id}`;
}

export async function loadMirroredCaptures(includeDeleted = false): Promise<CaptureRecord[]> {
  const db = await openCaptureDb();
  if (!db) return [];
  const tombstones = loadDeletedTombstones();
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(CAPTURES_STORE, 'readonly');
      const store = tx.objectStore(CAPTURES_STORE);
      const req = store.getAll();
      req.onsuccess = () => {
        const rows = (Array.isArray(req.result) ? req.result : []) as StoredCaptureSnapshot[];
        const captures = rows
          .map((r) => r.capture)
          .filter(
            (c) =>
              Boolean(c) &&
              !isTombstoned(c, tombstones) &&
              (includeDeleted ? Boolean(c.deleted_at) : !c.deleted_at)
          )
          .sort((a, b) => (b.created_at - a.created_at) || (b.id - a.id));
        resolve(captures);
      };
      req.onerror = () => resolve([]);
    } catch {
      resolve([]);
    }
  });
}

export async function softDeleteMirroredCapture(captureId: number, deletedAt = Math.floor(Date.now() / 1000)): Promise<void> {
  const db = await openCaptureDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction([CAPTURES_STORE, DETAILS_STORE], 'readwrite');
      const cStore = tx.objectStore(CAPTURES_STORE);
      const dStore = tx.objectStore(DETAILS_STORE);
      const req = cStore.getAll();
      req.onsuccess = () => {
        const rows = (Array.isArray(req.result) ? req.result : []) as StoredCaptureSnapshot[];
        for (const row of rows) {
          if (row.capture?.id === captureId) {
            row.capture.deleted_at = deletedAt;
            cStore.put(row);
          }
        }
      };
      const dReq = dStore.getAll();
      dReq.onsuccess = () => {
        const rows = (Array.isArray(dReq.result) ? dReq.result : []) as { key: string; capture_id?: number; detail?: CaptureFullPayload }[];
        for (const row of rows) {
          if ((row.capture_id === captureId || row.detail?.capture?.id === captureId) && row.detail?.capture) {
            row.detail.capture.deleted_at = deletedAt;
            dStore.put(row);
          }
        }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function restoreMirroredCapture(
  captureId: number,
  captureHint?: TombstoneItemLike | null
): Promise<void> {
  if (captureHint) {
    clearDeletedTombstone(captureHint);
  }
  const db = await openCaptureDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction([CAPTURES_STORE, DETAILS_STORE], 'readwrite');
      const cStore = tx.objectStore(CAPTURES_STORE);
      const dStore = tx.objectStore(DETAILS_STORE);
      const req = cStore.getAll();
      req.onsuccess = () => {
        const rows = (Array.isArray(req.result) ? req.result : []) as StoredCaptureSnapshot[];
        for (const row of rows) {
          if (row.capture?.id === captureId) {
            clearDeletedTombstone(row.capture);
            row.capture.deleted_at = null;
            cStore.put(row);
          }
        }
      };
      const dReq = dStore.getAll();
      dReq.onsuccess = () => {
        const rows = (Array.isArray(dReq.result) ? dReq.result : []) as { key: string; capture_id?: number; detail?: CaptureFullPayload }[];
        for (const row of rows) {
          if ((row.capture_id === captureId || row.detail?.capture?.id === captureId) && row.detail?.capture) {
            clearDeletedTombstone(row.detail.capture);
            row.detail.capture.deleted_at = null;
            dStore.put(row);
          }
        }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function loadMirroredSnapshots(): Promise<StoredCaptureSnapshot[]> {
  const db = await openCaptureDb();
  if (!db) return [];
  return new Promise((resolve) => {
    try {
      const tx = db.transaction([CAPTURES_STORE, DETAILS_STORE], 'readonly');
      const cReq = tx.objectStore(CAPTURES_STORE).getAll();
      const dReq = tx.objectStore(DETAILS_STORE).getAll();
      let capRows: StoredCaptureSnapshot[] = [];
      let detRows: { key: string; detail: CaptureFullPayload }[] = [];
      tx.oncomplete = () => {
        const detMap = new Map<string, CaptureFullPayload>();
        for (const d of detRows) {
          if (d?.key && d.detail) detMap.set(d.key, d.detail);
        }
        resolve(
          capRows.map((c) => ({
            ...c,
            detail: detMap.get(c.key) || c.detail || null,
          }))
        );
      };
      cReq.onsuccess = () => {
        capRows = Array.isArray(cReq.result) ? cReq.result : [];
      };
      dReq.onsuccess = () => {
        detRows = Array.isArray(dReq.result) ? dReq.result : [];
      };
      tx.onerror = () => resolve([]);
    } catch {
      resolve([]);
    }
  });
}

export async function mirrorCaptureList(captures: CaptureRecord[]): Promise<void> {
  const db = await openCaptureDb();
  if (!db || !Array.isArray(captures) || captures.length === 0) return;
  const tombstones = loadDeletedTombstones();
  const now = Math.floor(Date.now() / 1000);
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(CAPTURES_STORE, 'readwrite');
      const store = tx.objectStore(CAPTURES_STORE);
      for (const cap of captures) {
        if (!cap || !cap.id || isTombstoned(cap, tombstones)) continue;
        store.put({
          key: snapshotKey(cap),
          capture: cap,
          mirrored_at: now,
        } satisfies StoredCaptureSnapshot);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function mirrorCaptureRecord(capture: CaptureRecord): Promise<void> {
  await mirrorCaptureList([capture]);
}

export async function mirrorCaptureDetail(detail: CaptureFullPayload): Promise<void> {
  if (!detail?.capture) return;
  if (isTombstoned(detail.capture, loadDeletedTombstones())) return;
  const db = await openCaptureDb();
  if (!db) return;
  const key = snapshotKey(detail.capture);
  const now = Math.floor(Date.now() / 1000);
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction([CAPTURES_STORE, DETAILS_STORE], 'readwrite');
      const latestRun = Array.isArray(detail.pipeline_runs) && detail.pipeline_runs.length > 0
        ? detail.pipeline_runs[0]
        : null;
      const enrichedCap: CaptureRecord = {
        ...detail.capture,
        platform: detail.source?.platform ?? detail.capture.platform ?? null,
        source_type: detail.source?.source_type ?? detail.capture.source_type ?? null,
        display_title:
          detail.understanding?.headline ||
          detail.metadata?.title ||
          detail.web?.title ||
          detail.capture.title ||
          detail.capture.original_filename ||
          detail.capture.original_url,
        summary:
          detail.understanding?.brief_summary ||
          detail.web?.excerpt ||
          detail.metadata?.description ||
          detail.capture.summary ||
          null,
        thumbnail_url: detail.metadata?.thumbnail_url ?? detail.capture.thumbnail_url ?? null,
        favicon_url: detail.metadata?.favicon_url ?? detail.capture.favicon_url ?? null,
        detected_modalities: detail.detected_modalities ?? detail.capture.detected_modalities ?? [],
        external_media_links: detail.external_media_links ?? detail.capture.external_media_links ?? [],
        word_count: detail.web?.word_count ?? detail.capture.word_count ?? 0,
        kept_frames_count: detail.visual?.kept_frames_count ?? detail.capture.kept_frames_count ?? 0,
        has_audio: detail.media?.has_audio ?? detail.capture.has_audio ?? false,
        has_video: detail.media?.has_video ?? detail.capture.has_video ?? false,
        has_transcript: Boolean(detail.media?.transcript?.trim()),
        latest_run_id: latestRun?.id ?? detail.capture.latest_run_id ?? null,
        latest_run_status: latestRun?.status ?? detail.capture.latest_run_status ?? null,
        latest_run_stage: latestRun?.current_stage ?? detail.capture.latest_run_stage ?? null,
        latest_run_at: latestRun?.updated_at ?? detail.capture.latest_run_at ?? null,
      };
      tx.objectStore(CAPTURES_STORE).put({
        key,
        capture: enrichedCap,
        mirrored_at: now,
      } satisfies StoredCaptureSnapshot);
      tx.objectStore(DETAILS_STORE).put({
        key,
        detail,
        capture_id: detail.capture.id,
        mirrored_at: now,
      });
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function loadMirroredCaptureDetail(captureId: number): Promise<CaptureFullPayload | null> {
  const db = await openCaptureDb();
  if (!db) return null;
  const tombstones = loadDeletedTombstones();
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(DETAILS_STORE, 'readonly');
      const req = tx.objectStore(DETAILS_STORE).getAll();
      req.onsuccess = () => {
        const rows = (Array.isArray(req.result) ? req.result : []) as { capture_id?: number; detail?: CaptureFullPayload }[];
        const found = rows.find((r) => r.capture_id === captureId || r.detail?.capture?.id === captureId);
        if (found?.detail?.capture && isTombstoned(found.detail.capture, tombstones)) {
          resolve(null);
          return;
        }
        resolve(found?.detail || null);
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function matchesTarget(
  candidate: TombstoneItemLike | null | undefined,
  rowKey: string,
  targets: TombstoneItemLike[]
): boolean {
  const ck = (candidate?.capture_key || '').trim();
  const url = normUrl(candidate?.original_url);
  const cid = candidate?.id;
  for (const t of targets) {
    if (typeof t.id === 'number' && typeof cid === 'number' && t.id === cid) return true;
    const tck = (t.capture_key || '').trim();
    const turl = normUrl(t.original_url);
    if (tck && (ck === tck || rowKey === tck)) return true;
    if (turl && (url === turl || rowKey === `url:${turl}`)) return true;
  }
  return false;
}

async function deleteMatchingFromIndexedDb(
  targets: TombstoneItemLike[],
  alsoDeleteTrashed = false
): Promise<TombstoneItemLike[]> {
  const db = await openCaptureDb();
  if (!db) return [];
  const discovered: TombstoneItemLike[] = [];
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction([CAPTURES_STORE, DETAILS_STORE], 'readwrite');
      const cStore = tx.objectStore(CAPTURES_STORE);
      const dStore = tx.objectStore(DETAILS_STORE);
      const cReq = cStore.getAll();
      cReq.onsuccess = () => {
        const rows = (Array.isArray(cReq.result) ? cReq.result : []) as StoredCaptureSnapshot[];
        for (const row of rows) {
          const cap = row.capture;
          const isTrashed = alsoDeleteTrashed && Boolean(cap?.deleted_at);
          if (isTrashed || matchesTarget(cap, row.key, targets)) {
            if (cap) discovered.push(cap);
            cStore.delete(row.key);
          }
        }
      };
      const dReq = dStore.getAll();
      dReq.onsuccess = () => {
        const rows = (Array.isArray(dReq.result) ? dReq.result : []) as {
          key: string;
          capture_id?: number;
          detail?: CaptureFullPayload;
        }[];
        for (const row of rows) {
          const cap = row.detail?.capture || (typeof row.capture_id === 'number' ? { id: row.capture_id } : undefined);
          const isTrashed = alsoDeleteTrashed && Boolean(row.detail?.capture?.deleted_at);
          if (isTrashed || matchesTarget(cap, row.key, targets)) {
            if (row.detail?.capture) discovered.push(row.detail.capture);
            dStore.delete(row.key);
          }
        }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
  return discovered;
}

export async function removeMirroredCapture(capture: TombstoneItemLike): Promise<void> {
  if (!capture) return;
  recordDeletedTombstones([capture]);
  const removed = await deleteMatchingFromIndexedDb([capture], false);
  if (removed.length > 0) {
    recordDeletedTombstones(removed);
  }
}

export async function clearMirroredTrash(extraItems: TombstoneItemLike[] = []): Promise<void> {
  if (extraItems.length > 0) {
    recordDeletedTombstones(extraItems);
  }
  const removed = await deleteMatchingFromIndexedDb(extraItems, true);
  if (removed.length > 0) {
    recordDeletedTombstones(removed);
  }
}

async function pruneTombstonedMirrors(tombstones: DeletedTombstone[]): Promise<void> {
  if (tombstones.length === 0) return;
  await deleteMatchingFromIndexedDb(tombstones, false);
}

let inFlightActiveBootPromise: Promise<{
  captures: CaptureRecord[];
  summary: CapturesListResponse['summary'] | null;
  restoredCount: number;
}> | null = null;

async function runBootAndReconcile(params?: {
  q?: string;
  input_kind?: string;
  trash?: boolean;
}): Promise<{ captures: CaptureRecord[]; summary: CapturesListResponse['summary'] | null; restoredCount: number }> {
  const localSnapshots = await loadMirroredSnapshots();
  const isUnfilteredActive = !params?.q && !params?.input_kind && !params?.trash;
  const qs = new URLSearchParams();
  if (params?.q?.trim()) qs.set('q', params.q.trim());
  if (params?.input_kind?.trim()) qs.set('input_kind', params.input_kind.trim());
  if (params?.trash) qs.set('trash', '1');
  if (isUnfilteredActive || params?.trash) {
    qs.set('limit', '500');
  }
  const url = `/api/captures${qs.toString() ? `?${qs.toString()}` : ''}`;

  try {
    const tombstones = loadDeletedTombstones();
    const res = await fetch(url);
    if (!res.ok) {
      return {
        captures: localSnapshots
          .map((s) => s.capture)
          .filter(
            (c) =>
              Boolean(c) &&
              !isTombstoned(c, tombstones) &&
              (params?.trash ? Boolean(c.deleted_at) : !c.deleted_at)
          ),
        summary: null,
        restoredCount: 0,
      };
    }
    const data = (await res.json()) as CapturesListResponse;
    let serverCaptures = Array.isArray(data.captures) ? data.captures : [];
    let summary = data.summary || null;
    let restoredCount = 0;

    // Fetch trash list during unfiltered active boot so we never mistake trashed items for missing ones,
    // and so we can detect any locally tombstoned captures restored by a server DB snapshot reset.
    let trashCaptures: CaptureRecord[] = [];
    if (isUnfilteredActive) {
      try {
        const trashRes = await fetch('/api/captures?trash=1&limit=500');
        if (trashRes.ok) {
          const trashJson = (await trashRes.json()) as CapturesListResponse;
          trashCaptures = Array.isArray(trashJson.captures) ? trashJson.captures : [];
          if (trashJson.summary) {
            summary = { ...summary, ...trashJson.summary };
          }
        }
      } catch {
        // ignore transient trash fetch error
      }
    }

    // Reconcile deletion tombstones against server if any returned item matches a local permanent delete
    if (tombstones.length > 0 && !params?.q && !params?.input_kind) {
      const hasTombstonedOnServer =
        serverCaptures.some((c) => isTombstoned(c, tombstones)) ||
        trashCaptures.some((c) => isTombstoned(c, tombstones));

      if (hasTombstonedOnServer) {
        try {
          const recRes = await fetch('/api/captures/tombstones/reconcile', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ tombstones }),
          });
          if (recRes.ok) {
            const recJson = (await recRes.json()) as { deleted_count?: number };
            if (Number(recJson.deleted_count || 0) > 0) {
              const refetch = await fetch(url);
              if (refetch.ok) {
                const refJson = (await refetch.json()) as CapturesListResponse;
                serverCaptures = Array.isArray(refJson.captures) ? refJson.captures : serverCaptures;
                summary = refJson.summary || summary;
              }
              if (isUnfilteredActive) {
                const trashRefetch = await fetch('/api/captures?trash=1&limit=500');
                if (trashRefetch.ok) {
                  const trJson = (await trashRefetch.json()) as CapturesListResponse;
                  trashCaptures = Array.isArray(trJson.captures) ? trJson.captures : trashCaptures;
                  if (trJson.summary) summary = { ...summary, ...trJson.summary };
                }
              }
            }
          }
        } catch {
          // filter client-side below as fallback
        }
      }
      await pruneTombstonedMirrors(tombstones);
      serverCaptures = serverCaptures.filter((c) => !isTombstoned(c, tombstones));
      trashCaptures = trashCaptures.filter((c) => !isTombstoned(c, tombstones));
    }

    // Keep local IndexedDB trashed copies aligned with server trash so stale active copies never resurrect
    if (trashCaptures.length > 0) {
      await mirrorCaptureList(trashCaptures);
    }

    // Only auto-sync when fetching the unfiltered active capture list
    if (isUnfilteredActive && localSnapshots.length > 0) {
      const serverKeys = new Set(serverCaptures.map((c) => c.capture_key));
      const serverUrls = new Set(
        serverCaptures.map((c) => normUrl(c.original_url)).filter(Boolean)
      );
      const trashKeys = new Set(trashCaptures.map((c) => c.capture_key));
      const trashUrls = new Set(
        trashCaptures.map((c) => normUrl(c.original_url)).filter(Boolean)
      );

      const missing = localSnapshots.filter((snap) => {
        if (!snap.capture || snap.capture.deleted_at) return false;
        if (isTombstoned(snap.capture, tombstones)) return false;
        const ck = snap.capture.capture_key;
        const origUrl = normUrl(snap.capture.original_url);
        if (ck && (serverKeys.has(ck) || trashKeys.has(ck))) return false;
        if (origUrl && (serverUrls.has(origUrl) || trashUrls.has(origUrl))) return false;
        return Boolean(ck || origUrl);
      });

      if (missing.length > 0) {
        const syncPayload = missing.map((m) => ({
          capture: m.capture,
          source: m.detail?.source || null,
          metadata: m.detail?.metadata || null,
          web: m.detail?.web || null,
          understanding: m.detail?.understanding || null,
        }));
        const syncRes = await fetch('/api/captures/sync', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ captures: syncPayload }),
        });
        if (syncRes.ok) {
          const syncJson = (await syncRes.json()) as { inserted_count?: number };
          restoredCount = Number(syncJson.inserted_count || 0);
          if (restoredCount > 0) {
            const refetch = await fetch('/api/captures?limit=500');
            if (refetch.ok) {
              const refJson = (await refetch.json()) as CapturesListResponse;
              serverCaptures = (Array.isArray(refJson.captures) ? refJson.captures : serverCaptures).filter(
                (c) => !isTombstoned(c, tombstones)
              );
              summary = refJson.summary || summary;
            }
          }
        }
      }
    }

    if (serverCaptures.length > 0 && !params?.q && !params?.input_kind) {
      await mirrorCaptureList(serverCaptures);
    }

    return {
      captures: serverCaptures,
      summary,
      restoredCount,
    };
  } catch {
    const tombstones = loadDeletedTombstones();
    return {
      captures: localSnapshots
        .map((s) => s.capture)
        .filter(
          (c) =>
            Boolean(c) &&
            !isTombstoned(c, tombstones) &&
            (params?.trash ? Boolean(c.deleted_at) : !c.deleted_at)
        ),
      summary: null,
      restoredCount: 0,
    };
  }
}

/**
 * Reconciles IndexedDB mirror against /api/captures on boot or refresh.
 * If server DB was restarted/rebuilt and lost captures that exist in IndexedDB,
 * automatically POSTs missing records to /api/captures/sync and reloads merged list,
 * while respecting permanent-delete tombstones and Recycle Bin items.
 */
export async function bootAndReconcileCaptures(params?: {
  q?: string;
  input_kind?: string;
  trash?: boolean;
}): Promise<{ captures: CaptureRecord[]; summary: CapturesListResponse['summary'] | null; restoredCount: number }> {
  const isUnfilteredActive = !params?.q && !params?.input_kind && !params?.trash;
  if (isUnfilteredActive) {
    if (!inFlightActiveBootPromise) {
      inFlightActiveBootPromise = runBootAndReconcile(params).finally(() => {
        inFlightActiveBootPromise = null;
      });
    }
    return inFlightActiveBootPromise;
  }
  return runBootAndReconcile(params);
}

export async function exportCapturesBackupJson(): Promise<string> {
  const snapshots = await loadMirroredSnapshots();
  const tombstones = loadDeletedTombstones();
  let serverCaptures: CaptureRecord[] = [];
  try {
    const res = await fetch('/api/captures?limit=500');
    if (res.ok) {
      const data = (await res.json()) as CapturesListResponse;
      serverCaptures = data.captures || [];
    }
  } catch {
    // fallback to IndexedDB snapshots
  }

  const byKey = new Map<string, Record<string, unknown>>();
  for (const s of snapshots) {
    if (!s.capture || s.capture.deleted_at || isTombstoned(s.capture, tombstones)) continue;
    byKey.set(s.key, {
      capture: s.capture,
      source: s.detail?.source || null,
      metadata: s.detail?.metadata || null,
      web: s.detail?.web || null,
      understanding: s.detail?.understanding || null,
    });
  }
  for (const c of serverCaptures) {
    if (isTombstoned(c, tombstones)) continue;
    const k = snapshotKey(c);
    if (!byKey.has(k)) {
      byKey.set(k, { capture: c });
    }
  }

  return JSON.stringify(
    {
      format: 'hikidashi_extractor_backup_v1',
      exported_at: new Date().toISOString(),
      count: byKey.size,
      records: Array.from(byKey.values()),
    },
    null,
    2
  );
}

export async function importCapturesBackupJson(rawText: string): Promise<{ imported: number; skipped: number }> {
  const parsed = JSON.parse(rawText) as { records?: unknown[]; captures?: unknown[] };
  const records = Array.isArray(parsed.records)
    ? parsed.records
    : Array.isArray(parsed.captures)
      ? parsed.captures
      : [];
  if (records.length === 0) {
    return { imported: 0, skipped: 0 };
  }

  // Clear local tombstones for explicitly imported records so the user can re-import previously deleted backups
  for (const rec of records) {
    if (!rec || typeof rec !== 'object') continue;
    const obj = rec as Record<string, unknown>;
    const cap = (obj.capture && typeof obj.capture === 'object' ? obj.capture : obj) as TombstoneItemLike;
    clearDeletedTombstone(cap);
  }

  const res = await fetch('/api/captures/sync', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ captures: records }),
  });
  if (!res.ok) {
    throw new Error(`Import failed (HTTP ${res.status}).`);
  }
  const data = (await res.json()) as { inserted_count?: number; skipped_count?: number; captures?: CaptureRecord[] };
  if (Array.isArray(data.captures) && data.captures.length > 0) {
    for (const c of data.captures) clearDeletedTombstone(c);
    await mirrorCaptureList(data.captures);
  }
  return {
    imported: Number(data.inserted_count || 0),
    skipped: Number(data.skipped_count || 0),
  };
}
