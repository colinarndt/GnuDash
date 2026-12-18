/**
 * Browser cache of the computed dashboard for the synced server book.
 *
 * Computing every report from the book takes over a second on a desktop and
 * several seconds on a phone, and the result only changes when the book
 * does. So the last result is kept in IndexedDB, keyed by:
 *
 * - `etag`:  the server book's ETag, so a new save in GnuCash recomputes.
 * - `build`: the app build, so an update that changes the shape of
 *            DashboardData never reads an old, incompatible entry.
 * - `day`:   the local calendar day, because some reports depend on today's
 *            date (current month, upcoming bills). An entry from an earlier
 *            day is still shown at once, then recomputed in the background.
 *
 * Only one entry is kept: each save replaces the last. IndexedDB, not
 * sessionStorage, because the data is ~15 MB for a book of a few years,
 * over sessionStorage's quota, and structured clone avoids a JSON round trip.
 */
import type { DashboardData } from "@/lib/types/gnucash";

export interface DashboardCacheKey {
  build: string;
  etag: string;
  day: string;
}

export interface CachedDashboard {
  key: DashboardCacheKey;
  data: DashboardData;
  savedAt: number;
}

/** fresh: use as is. stale-day: show it, then recompute. miss: don't use. */
export type DashboardCacheMatch = "fresh" | "stale-day" | "miss";

export interface DashboardCacheStore {
  get(): Promise<CachedDashboard | undefined>;
  put(entry: CachedDashboard): Promise<void>;
}

/**
 * Identifies the build, so entries written by a different build are ignored.
 * Set by scripts/next-build.mjs. Empty under `next dev`, which turns the cache
 * off there, since code changes between reloads would not change the id.
 */
export const DASHBOARD_CACHE_BUILD =
  process.env.NEXT_PUBLIC_GNUDASH_BUILD_ID ?? "";

/** Local calendar day as YYYY-MM-DD. */
export function localDay(now: Date = new Date()): string {
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${now.getFullYear()}-${m}-${d}`;
}

export function matchDashboardCache(
  entry: CachedDashboard | undefined,
  want: DashboardCacheKey,
): DashboardCacheMatch {
  if (!entry || !entry.data || !entry.key || !want.etag || !want.build) return "miss";
  if (entry.key.build !== want.build || entry.key.etag !== want.etag) return "miss";
  return entry.key.day === want.day ? "fresh" : "stale-day";
}

export interface ServerBookLoadSteps {
  /** The book's ETag from the HEAD check. */
  etag: string;
  readCache(): Promise<CachedDashboard | undefined>;
  /** Open the book in the worker; resolves to the ETag of the book opened. */
  openBook(): Promise<string>;
  compute(): Promise<DashboardData>;
  show(data: DashboardData, etag: string): void;
  save(entry: CachedDashboard): void;
  build?: string;
  now?: () => Date;
}

/**
 * Show the server book's dashboard, from the cache when it matches.
 *
 * On a fresh hit the cached data is shown at once and the book is opened in
 * the background without recomputing. On a hit from an earlier day it is
 * also recomputed in the background. On a miss the dashboard is computed.
 * `ready` settles once the book is open and any recompute is done; on a miss
 * the caller should await it before treating the load as finished.
 */
export async function loadServerBookDashboard(
  steps: ServerBookLoadSteps,
): Promise<{ fromCache: boolean; ready: Promise<void> }> {
  const build = steps.build ?? DASHBOARD_CACHE_BUILD;
  const now = steps.now ?? (() => new Date());
  const cached = await steps.readCache().catch(() => undefined);
  const match = matchDashboardCache(cached, { build, etag: steps.etag, day: localDay(now()) });

  const computeAndSave = async (etag: string) => {
    const data = await steps.compute();
    steps.show(data, etag);
    if (build) steps.save({ key: { build, etag, day: localDay(now()) }, data, savedAt: now().getTime() });
  };

  if (cached && match !== "miss") {
    steps.show(cached.data, steps.etag);
    const ready = (async () => {
      const etag = await steps.openBook();
      if (match === "stale-day" || etag !== steps.etag) await computeAndSave(etag);
    })();
    return { fromCache: true, ready };
  }
  const ready = (async () => computeAndSave(await steps.openBook()))();
  return { fromCache: false, ready };
}

const DB_NAME = "gnudash-cache";
const STORE = "dashboard";
const ENTRY_ID = "server-book";

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) {
        req.result.createObjectStore(STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error("IndexedDB open blocked"));
  });
}

async function withStore<T>(
  mode: IDBTransactionMode,
  fn: (store: IDBObjectStore) => IDBRequest | undefined,
): Promise<T | undefined> {
  const db = await openDb();
  try {
    return await new Promise<T | undefined>((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const req = fn(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(req?.result as T | undefined);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted"));
    });
  } finally {
    db.close();
  }
}

/** The IndexedDB-backed store. Every call rejects if IndexedDB is unavailable. */
export const indexedDbDashboardCache: DashboardCacheStore = {
  get: () => withStore<CachedDashboard>("readonly", (s) => s.get(ENTRY_ID)),
  put: async (entry) => {
    await withStore("readwrite", (s) => s.put(entry, ENTRY_ID));
  },
};
