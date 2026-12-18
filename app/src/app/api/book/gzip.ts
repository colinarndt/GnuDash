/**
 * Gzip support for /api/book. Kept out of route.ts because Next.js only
 * allows HTTP handlers and route config to be exported from a route file.
 */
import { promisify } from "node:util";
import { gzip as gzipCb } from "node:zlib";

const gzip = promisify(gzipCb);

/** True when Accept-Encoding allows gzip (and doesn't set its q to 0). */
export function acceptsGzip(header: string | null): boolean {
  if (!header) return false;
  let star = false;
  for (const part of header.split(",")) {
    const [name, ...params] = part.trim().toLowerCase().split(";");
    const q = params.map((p) => p.trim()).find((p) => p.startsWith("q="));
    const allowed = !q || Number(q.slice(2)) > 0;
    if (name === "gzip") return allowed;
    if (name === "*") star = allowed;
  }
  return star;
}

// Gzipped copy of the current book version. One entry: a new save replaces it.
// Holding the promise lets concurrent requests share one compression.
let gzipped: { key: string; body: Promise<Buffer> } | null = null;

// Level 4: within 2% of level 6's size for a GnuCash book, about a third faster.
export function gzipBook(raw: Buffer): Promise<Buffer> {
  return gzip(raw, { level: 4 });
}

/** The gzipped book for `key` (file + version tag), compressing on first use. */
export function gzippedBook(key: string, raw: Buffer): Promise<Buffer> {
  if (gzipped?.key === key) return gzipped.body;
  const body = gzipBook(raw);
  const entry = { key, body };
  gzipped = entry;
  body.catch(() => {
    if (gzipped === entry) gzipped = null;
  });
  return body;
}

/** Test hook: forget the gzipped copy. */
export function _resetGzipCache() {
  gzipped = null;
}
