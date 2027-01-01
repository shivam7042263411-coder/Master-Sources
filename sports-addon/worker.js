import { handleRequest } from "./core.js";
import { setSnapshot } from "./aggregate.js";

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

export default {
  async fetch(request) {
    await loadSnapshot();
    return handleRequest(request);
  },
};
