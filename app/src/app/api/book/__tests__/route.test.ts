import { mkdtempSync, writeFileSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import { GET, HEAD } from "../route";
import { _resetGzipCache, acceptsGzip } from "../gzip";

const req = (headers: Record<string, string> = {}) =>
  new Request("http://localhost/api/book", { headers });

function book(contents = "SQLite format 3\0fake") {
  const dir = mkdtempSync(path.join(tmpdir(), "gnudash-book-"));
  const file = path.join(dir, "Books.gnucash");
  writeFileSync(file, contents);
  return file;
}

describe("/api/book", () => {
  afterEach(() => {
    delete process.env.GNUDASH_BOOK_PATH;
    _resetGzipCache();
  });

  it("is off unless GNUDASH_BOOK_PATH is set", async () => {
    expect((await HEAD(req())).status).toBe(404);
    expect((await GET(req())).status).toBe(404);
  });

  it("reports a configured but missing book as unavailable", async () => {
    process.env.GNUDASH_BOOK_PATH = "/nonexistent/Books.gnucash";
    expect((await HEAD(req())).status).toBe(503);
  });

  it("serves the book with a version tag and its file name", async () => {
    process.env.GNUDASH_BOOK_PATH = book("hello");
    const head = await HEAD(req());
    expect(head.status).toBe(200);
    expect(head.headers.get("X-Book-Name")).toBe("Books.gnucash");
    const res = await GET(req());
    expect(await res.text()).toBe("hello");
    expect(res.headers.get("ETag")).toBe(head.headers.get("ETag"));
    expect(res.headers.get("Cache-Control")).toBe("no-store");
  });

  it("answers 304 for an unchanged book and a new tag after it changes", async () => {
    const file = book("v1");
    process.env.GNUDASH_BOOK_PATH = file;
    const etag = (await HEAD(req())).headers.get("ETag")!;
    expect((await GET(req({ "If-None-Match": etag }))).status).toBe(304);

    writeFileSync(file, "version two");
    const later = new Date(Date.now() + 60_000);
    utimesSync(file, later, later);
    const changed = await GET(req({ "If-None-Match": etag }));
    expect(changed.status).toBe(200);
    expect(changed.headers.get("ETag")).not.toBe(etag);
  });

  it("gzips the book when the browser accepts it", async () => {
    const contents = "SQLite format 3\0" + "repetitive row ".repeat(2000);
    process.env.GNUDASH_BOOK_PATH = book(contents);
    const res = await GET(req({ "Accept-Encoding": "gzip, deflate, br" }));
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Encoding")).toBe("gzip");
    expect(res.headers.get("Vary")).toBe("Accept-Encoding");
    const bytes = Buffer.from(await res.arrayBuffer());
    expect(Number(res.headers.get("Content-Length"))).toBe(bytes.length);
    expect(bytes.length).toBeLessThan(contents.length / 10);
    expect(gunzipSync(bytes).toString()).toBe(contents);
    const head = await HEAD(req({ "Accept-Encoding": "gzip" }));
    expect(head.headers.get("ETag")).toBe(res.headers.get("ETag"));
  });

  it("serves plain bytes without Accept-Encoding: gzip", async () => {
    process.env.GNUDASH_BOOK_PATH = book("plain");
    for (const accept of [undefined, "identity", "gzip;q=0, br"]) {
      const res = await GET(req(accept ? { "Accept-Encoding": accept } : {}));
      expect(res.headers.get("Content-Encoding")).toBeNull();
      expect(await res.text()).toBe("plain");
    }
  });

  it("serves the new version gzipped after the book changes", async () => {
    const file = book("first version");
    process.env.GNUDASH_BOOK_PATH = file;
    const gz = { "Accept-Encoding": "gzip" };
    const first = await GET(req(gz));
    expect(gunzipSync(Buffer.from(await first.arrayBuffer())).toString()).toBe("first version");
    writeFileSync(file, "second version!");
    const later = new Date(Date.now() + 60_000);
    utimesSync(file, later, later);
    const second = await GET(req(gz));
    expect(gunzipSync(Buffer.from(await second.arrayBuffer())).toString()).toBe("second version!");
  });
});

describe("acceptsGzip", () => {
  it("reads Accept-Encoding", () => {
    expect(acceptsGzip("gzip, deflate, br, zstd")).toBe(true);
    expect(acceptsGzip("GZIP")).toBe(true);
    expect(acceptsGzip("br;q=1.0, gzip;q=0.8")).toBe(true);
    expect(acceptsGzip("*")).toBe(true);
    expect(acceptsGzip("gzip;q=0")).toBe(false);
    expect(acceptsGzip("*, gzip;q=0")).toBe(false);
    expect(acceptsGzip("br, deflate")).toBe(false);
    expect(acceptsGzip("identity")).toBe(false);
    expect(acceptsGzip(null)).toBe(false);
  });
});
