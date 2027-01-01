// Builds the catalog snapshot the Cloudflare Worker serves live.
// Run on Node (or GitHub Actions): node sports-addon/build-snapshot.js
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getMatches, resetCache } from "./aggregate.js";

const dir = path.dirname(fileURLToPath(import.meta.url));
const outFile = path.join(dir, "data", "snapshot.json");

function sourceCounts(matches) {
  const counts = {};
  for (const m of matches) {
    for (const s of m.sources || []) counts[s.source] = (counts[s.source] || 0) + 1;
  }
  return counts;
}

resetCache();
const matches = await getMatches();
const counts = sourceCounts(matches);
const required = ["bcci", "fullraces", "hinditv", "ipl", "livetv", "youtube"];
for (const source of required) {
  if (!counts[source]) throw new Error(`snapshot: provider "${source}" returned no matches`);
}
if (counts.bcci < 50 || counts.fullraces < 50 || counts.ipl < 50 || counts.hinditv < 20) {
  throw new Error(`snapshot: provider counts too low (${JSON.stringify(counts)})`);
}

fs.mkdirSync(path.dirname(outFile), { recursive: true });
const payload = { generatedAt: new Date().toISOString(), matches };
const tmp = outFile + ".tmp";
fs.writeFileSync(tmp, JSON.stringify(payload));
fs.renameSync(tmp, outFile);
console.log(`snapshot: ${matches.length} matches, ${fs.statSync(outFile).size} bytes`);
console.log("sources:", JSON.stringify(counts));
