// Builds the catalog snapshot the Cloudflare Worker serves live.
// Run on Node (or GitHub Actions): node sports-addon/build-snapshot.js
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getMatches, resetCache } from "./aggregate.js";

const dir = path.dirname(fileURLToPath(import.meta.url));
const outFile = path.join(dir, "data", "snapshot.json");
const PREVIOUS_URL =
  "https://raw.githubusercontent.com/shivam7042263411-coder/Master-Sources/snapshot/snapshot.json";
const MIN_COUNTS = { bcci: 50, fullraces: 50, ipl: 50, hinditv: 20, livetv: 1, youtube: 10 };

function sourceCounts(matches) {
  const counts = {};
  for (const m of matches) {
    for (const s of m.sources || []) counts[s.source] = (counts[s.source] || 0) + 1;
  }
  return counts;
}

async function previousMatches() {
  try {
    const res = await fetch(PREVIOUS_URL, { signal: AbortSignal.timeout(15000) });
    if (!res.ok) return [];
    const data = await res.json();
    return Array.isArray(data.matches) ? data.matches : [];
  } catch {
    return [];
  }
}

resetCache();
let matches = await getMatches();
const freshCounts = sourceCounts(matches);

// Some upstreams (fullraces.com) block GitHub-hosted runners. Keep the last
// good matches for those providers instead of dropping them from the catalog.
const missing = Object.keys(MIN_COUNTS).filter((s) => (freshCounts[s] || 0) < MIN_COUNTS[s]);
if (missing.length) {
  const prev = await previousMatches();
  const extra = prev.filter((m) => (m.sources || []).some((s) => missing.includes(s.source)));
  const seen = new Set(matches.map((m) => m.id));
  for (const m of extra) {
    if (!seen.has(m.id)) {
      matches.push(m);
      seen.add(m.id);
    }
  }
}

const counts = sourceCounts(matches);
for (const [source, min] of Object.entries(MIN_COUNTS)) {
  if ((counts[source] || 0) < min) {
    throw new Error(`snapshot: provider "${source}" has ${counts[source] || 0} matches (need ${min})`);
  }
}

fs.mkdirSync(path.dirname(outFile), { recursive: true });
const payload = { generatedAt: new Date().toISOString(), matches };
const tmp = outFile + ".tmp";
fs.writeFileSync(tmp, JSON.stringify(payload));
fs.renameSync(tmp, outFile);
console.log(`snapshot: ${matches.length} matches, ${fs.statSync(outFile).size} bytes`);
console.log("fresh:", JSON.stringify(freshCounts), "carried:", JSON.stringify(missing));
console.log("sources:", JSON.stringify(counts));
