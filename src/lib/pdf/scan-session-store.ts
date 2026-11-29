import { SCAN_SESSION_DB_NAME } from "./scan-session-key";

/**
 * Scan to PDF's session safety (audit scan-to-pdf#4, 2026-11-29).
 *
 * THE CEILING. A scan holds at most {@link MAX_SCAN_PAGES} pages, and the
 * runner says so, with the reason (`runner/scan-session-copy.ts`), from
 * {@link SCAN_PAGES_WARN_AT} pages on. Every page of a
 * scan is built into one PDF inside the browser tab, and the finished file
 * is held in the tab's memory until it is saved; on a phone, the browser can
 * close a tab that grows too large, losing the scan. A hundred pages is
 * above the 60-photo run the perf sweep measured (2026-11-18), which the
 * one-page-at-a-time build now finishes; past it the tool asks for a second
 * PDF rather than risk the first.
 *
 * THE SESSION. The photos of a scan in progress are also kept in this
 * browser's IndexedDB ({@link SCAN_SESSION_DB_NAME}), so after a reload or a
 * crashed tab the page can offer them back. They never leave the device, and
 * they are deleted when the PDF is downloaded, when the scan is cleared, or
 * when the offer is declined. Storage is a convenience: every call here
 * resolves, never throws, and reads as empty when IndexedDB is missing or
 * refuses (a private window, a full disk), so the tool works without it.
 *
 * Two stores: `photos` (one record per photo: its id, file and name) and
 * `meta` (the page order and each page's quarter turns, one record). A photo
 * the order does not name is left over from a removed page and is not read.
 */

/** The most pages one scan holds. */
export const MAX_SCAN_PAGES = 100;

/** From this many pages on, the runner shows the ceiling and its reason. */
export const SCAN_PAGES_WARN_AT = 80;

const PHOTOS = "photos";
const META = "meta";
const ORDER_KEY = "order";

export type ScanTurns = 0 | 1 | 2 | 3;

/** One photo of the session, as the runner holds it. */
export interface ScanSessionPhoto {
  id: string;
  file: File;
  turns: ScanTurns;
}

interface StoredPhoto {
  id: string;
  name: string;
  type: string;
  lastModified: number;
  blob: Blob;
}

const browserFactory = (): IDBFactory | undefined =>
  typeof indexedDB === "undefined" ? undefined : indexedDB;

function openDb(factory: IDBFactory | undefined): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    if (!factory) return resolve(null);
    try {
      const request = factory.open(SCAN_SESSION_DB_NAME, 1);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(PHOTOS))
          db.createObjectStore(PHOTOS, { keyPath: "id" });
        if (!db.objectStoreNames.contains(META)) db.createObjectStore(META);
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
      request.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

/** Run `work` in one transaction; true when it committed. */
async function inTransaction(
  factory: IDBFactory | undefined,
  mode: IDBTransactionMode,
  work: (photos: IDBObjectStore, meta: IDBObjectStore) => void,
): Promise<boolean> {
  const db = await openDb(factory);
  if (!db) return false;
  try {
    return await new Promise<boolean>((resolve) => {
      const tx = db.transaction([PHOTOS, META], mode);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
      tx.onabort = () => resolve(false);
      work(tx.objectStore(PHOTOS), tx.objectStore(META));
    });
  } catch {
    return false;
  } finally {
    db.close();
  }
}

/**
 * Write the session as it is now: photos not yet stored (not in `known`)
 * are added, photos no longer in the list are deleted, and the order and
 * turns are written. `known` is updated to what was stored. False when the
 * browser would not store it.
 */
export async function syncScanSession(
  photos: readonly ScanSessionPhoto[],
  known: Set<string>,
  factory: IDBFactory | undefined = browserFactory(),
): Promise<boolean> {
  const live = new Set(photos.map((p) => p.id));
  const added = photos.filter((p) => !known.has(p.id));
  const removed = [...known].filter((id) => !live.has(id));
  const ok = await inTransaction(factory, "readwrite", (store, meta) => {
    for (const p of added) {
      const record: StoredPhoto = {
        id: p.id,
        name: p.file.name,
        type: p.file.type,
        lastModified: p.file.lastModified,
        blob: p.file,
      };
      store.put(record);
    }
    for (const id of removed) store.delete(id);
    meta.put(
      photos.map((p) => ({ id: p.id, turns: p.turns })),
      ORDER_KEY,
    );
  });
  if (ok) {
    for (const p of added) known.add(p.id);
    for (const id of removed) known.delete(id);
  }
  return ok;
}

/** The stored session's photos, in page order; empty when there is none. */
export async function readScanSession(
  factory: IDBFactory | undefined = browserFactory(),
): Promise<ScanSessionPhoto[]> {
  let order: { id: string; turns: ScanTurns }[] = [];
  let records: StoredPhoto[] = [];
  const ok = await inTransaction(factory, "readonly", (store, meta) => {
    const all = store.getAll();
    all.onsuccess = () => {
      records = (all.result as StoredPhoto[]) ?? [];
    };
    const kept = meta.get(ORDER_KEY);
    kept.onsuccess = () => {
      order = Array.isArray(kept.result) ? kept.result : [];
    };
  });
  if (!ok) return [];
  const byId = new Map(records.map((r) => [r.id, r]));
  return order.flatMap(({ id, turns }) => {
    const r = byId.get(id);
    if (!r) return [];
    const file = new File([r.blob], r.name, {
      type: r.type,
      lastModified: r.lastModified,
    });
    return [{ id, file, turns: ([0, 1, 2, 3] as const)[turns & 3]! }];
  });
}

/** Delete every stored photo and the order. False when nothing could be done. */
export async function clearScanSession(
  factory: IDBFactory | undefined = browserFactory(),
): Promise<boolean> {
  return inTransaction(factory, "readwrite", (store, meta) => {
    store.clear();
    meta.clear();
  });
}
