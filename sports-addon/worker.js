import { handleRequest } from "./core.js";
import { setSnapshot } from "./aggregate.js";
import { UA } from "./http.js";

// Snapshot is refreshed by .github/workflows/sports-snapshot.yml and served from
// GitHub raw; the worker only fetches it when its in-memory copy gets old.
const SNAPSHOT_URL =
  "https://raw.githubusercontent.com/shivam7042263411-coder/Master-Sources/snapshot/snapshot.json";
const SNAPSHOT_TTL_MS = 5 * 60 * 1000;
let loadedAt = 0;
let lastAttempt = 0;

async function loadSnapshot() {
  const now = Date.now();
  if (loadedAt && now - loadedAt < SNAPSHOT_TTL_MS) return;
  if (now - lastAttempt < 30_000) return;
  lastAttempt = now;
  try {
    const res = await fetch(SNAPSHOT_URL, {
      headers: { "User-Agent": "sports-addon-worker" },
      cf: { cacheEverything: true, cacheTtl: 120 },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const matches = Array.isArray(data) ? data : data.matches;
    setSnapshot(matches);
    loadedAt = now;
  } catch (e) {
    console.error("snapshot load failed:", e && e.message);
  }
}

// fullraces.com blocks GitHub Actions runner IPs, so the snapshot workflow
// fetches listing pages through this narrow relay (only fullraces listing pages).
async function fullracesProxy(url) {
  const page = Number(url.searchParams.get("page") || "1");
  if (!Number.isInteger(page) || page < 1 || page > 200) {
    return Response.json({ error: "bad page" }, { status: 400 });
  }
  const target = page === 1 ? "https://fullraces.com/f1-race-replays" : `https://fullraces.com/f1-race-replays?page${page}`;
  try {
    const res = await fetch(target, {
      headers: { "User-Agent": UA, Referer: "https://fullraces.com/" },
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) return new Response(`upstream ${res.status}`, { status: 502 });
    return new Response(await res.text(), {
      headers: { "content-type": "text/html; charset=utf-8" },
    });
  } catch (e) {
    return new Response(`upstream fetch failed: ${e && e.message}`, { status: 502 });
  }
}

export default {
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/proxy/fullraces") return fullracesProxy(url);
    await loadSnapshot();
    return handleRequest(request);
  },
};
