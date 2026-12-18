import { describe, expect, it, vi } from "vitest";
import type { DashboardData } from "@/lib/types/gnucash";
import {
  localDay,
  loadServerBookDashboard,
  matchDashboardCache,
  type CachedDashboard,
  type ServerBookLoadSteps,
} from "../dashboard-cache";

const fake = (label: string) => ({ label }) as unknown as DashboardData;
const DEC_18 = new Date(2026, 11, 18, 9, 30);
const DEC_19 = new Date(2026, 11, 19, 0, 5);

function entry(overrides: Partial<CachedDashboard["key"]> = {}, label = "cached"): CachedDashboard {
  return {
    key: { build: "b1", etag: '"e1"', day: "2026-12-18", ...overrides },
    data: fake(label),
    savedAt: 0,
  };
}

function steps(cached: CachedDashboard | undefined, over: Partial<ServerBookLoadSteps> = {}) {
  const s = {
    etag: '"e1"',
    build: "b1",
    now: () => DEC_18,
    readCache: vi.fn(async () => cached),
    openBook: vi.fn(async () => '"e1"'),
    compute: vi.fn(async () => fake("computed")),
    show: vi.fn(),
    save: vi.fn(),
    ...over,
  };
  return s;
}

describe("localDay", () => {
  it("formats the local date with zero padding", () => {
    expect(localDay(new Date(2026, 0, 5, 23, 59))).toBe("2026-01-05");
  });
});

describe("matchDashboardCache", () => {
  const want = { build: "b1", etag: '"e1"', day: "2026-12-18" };

  it("is fresh when build, etag and day all match", () => {
    expect(matchDashboardCache(entry(), want)).toBe("fresh");
  });

  it("is stale-day when only the day differs", () => {
    expect(matchDashboardCache(entry({ day: "2026-12-17" }), want)).toBe("stale-day");
  });

  it("misses when the book changed", () => {
    expect(matchDashboardCache(entry({ etag: '"e0"' }), want)).toBe("miss");
  });

  it("misses when the entry came from another build", () => {
    expect(matchDashboardCache(entry({ build: "b0" }), want)).toBe("miss");
  });

  it("misses with no entry, no etag, or no build id (next dev)", () => {
    expect(matchDashboardCache(undefined, want)).toBe("miss");
    expect(matchDashboardCache(entry(), { ...want, etag: "" })).toBe("miss");
    expect(matchDashboardCache(entry({ build: "" }), { ...want, build: "" })).toBe("miss");
  });
});

describe("loadServerBookDashboard", () => {
  it("shows a fresh cache hit without computing, and still opens the book", async () => {
    const s = steps(entry());
    const { fromCache, ready } = await loadServerBookDashboard(s);
    expect(fromCache).toBe(true);
    expect(s.show).toHaveBeenCalledWith(fake("cached"), '"e1"');
    await ready;
    expect(s.openBook).toHaveBeenCalledOnce();
    expect(s.compute).not.toHaveBeenCalled();
    expect(s.save).not.toHaveBeenCalled();
  });

  it("shows the cache before the book has opened", async () => {
    let finishOpen!: (etag: string) => void;
    const s = steps(entry(), {
      openBook: vi.fn(() => new Promise<string>((r) => (finishOpen = r))),
    });
    const { ready } = await loadServerBookDashboard(s);
    expect(s.show).toHaveBeenCalledOnce();
    finishOpen('"e1"');
    await ready;
  });

  it("recomputes in the background when the cache is from an earlier day", async () => {
    const s = steps(entry(), { now: () => DEC_19 });
    const { fromCache, ready } = await loadServerBookDashboard(s);
    expect(fromCache).toBe(true);
    expect(s.show).toHaveBeenNthCalledWith(1, fake("cached"), '"e1"');
    await ready;
    expect(s.compute).toHaveBeenCalledOnce();
    expect(s.show).toHaveBeenNthCalledWith(2, fake("computed"), '"e1"');
    expect(s.save).toHaveBeenCalledWith(
      expect.objectContaining({ key: { build: "b1", etag: '"e1"', day: "2026-12-19" } }),
    );
  });

  it("recomputes when the book changed between the check and the open", async () => {
    const s = steps(entry(), { openBook: vi.fn(async () => '"e2"') });
    const { ready } = await loadServerBookDashboard(s);
    await ready;
    expect(s.compute).toHaveBeenCalledOnce();
    expect(s.show).toHaveBeenLastCalledWith(fake("computed"), '"e2"');
    expect(s.save).toHaveBeenCalledWith(expect.objectContaining({ key: expect.objectContaining({ etag: '"e2"' }) }));
  });

  it("computes and saves when the book changed", async () => {
    const s = steps(entry({ etag: '"e0"' }));
    const { fromCache, ready } = await loadServerBookDashboard(s);
    expect(fromCache).toBe(false);
    await ready;
    expect(s.show).toHaveBeenCalledOnce();
    expect(s.show).toHaveBeenCalledWith(fake("computed"), '"e1"');
    expect(s.save).toHaveBeenCalledWith({
      key: { build: "b1", etag: '"e1"', day: "2026-12-18" },
      data: fake("computed"),
      savedAt: DEC_18.getTime(),
    });
  });

  it("ignores a cache from another build", async () => {
    const s = steps(entry({ build: "b0" }));
    const { fromCache, ready } = await loadServerBookDashboard(s);
    await ready;
    expect(fromCache).toBe(false);
    expect(s.compute).toHaveBeenCalledOnce();
  });

  it("computes when reading the cache fails (no IndexedDB)", async () => {
    const s = steps(undefined, { readCache: vi.fn(async () => { throw new Error("no idb"); }) });
    const { fromCache, ready } = await loadServerBookDashboard(s);
    await ready;
    expect(fromCache).toBe(false);
    expect(s.show).toHaveBeenCalledWith(fake("computed"), '"e1"');
  });

  it("doesn't save without a build id", async () => {
    const s = steps(undefined, { build: "" });
    const { ready } = await loadServerBookDashboard(s);
    await ready;
    expect(s.compute).toHaveBeenCalledOnce();
    expect(s.save).not.toHaveBeenCalled();
  });

  it("rejects ready when opening the book fails, after showing the cache", async () => {
    const s = steps(entry(), { openBook: vi.fn(async () => { throw new Error("offline"); }) });
    const { fromCache, ready } = await loadServerBookDashboard(s);
    expect(fromCache).toBe(true);
    expect(s.show).toHaveBeenCalledOnce();
    await expect(ready).rejects.toThrow("offline");
  });
});
