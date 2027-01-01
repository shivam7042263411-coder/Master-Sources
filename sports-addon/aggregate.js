import { mergeMatches } from "./model.js";
import * as bcci from "./providers/bcci.js";
import * as fullraces from "./providers/fullraces.js";
import * as hinditv from "./providers/hinditv.js";
import * as ipl from "./providers/ipl.js";
import * as livetv from "./providers/livetv.js";
import * as youtube from "./providers/youtube.js";

const PROVIDERS = [bcci, fullraces, hinditv, ipl, livetv, youtube];
const ALLOWED_CATEGORIES = new Set([
  "cricket",
  "motorsport",
  "sports",
  "news",
  "movies",
  "entertainment",
  "music",
  "kids",
  "documentary",
  "religious",
  "lifestyle",
  "business",
  "education",
  "culture",
  "general",
]);
const PROVIDER_BY_ID = new Map(PROVIDERS.map((p) => [p.id, p]));

const CACHE_TTL_MS = 60_000;
let cache = null;
let snapshot = null;

export function resetCache() {
  cache = null;
}

// Cloudflare Workers cannot fan out the hundreds of scrapes a cold build needs,
// so the worker loads a snapshot built on Node/GitHub Actions.
export function setSnapshot(matches) {
  if (Array.isArray(matches) && matches.length) snapshot = matches;
}

export async function getMatches() {
  if (snapshot) return snapshot;
  const now = Date.now();
  if (cache && now - cache.at < CACHE_TTL_MS) return cache.matches;

  const results = await Promise.allSettled(PROVIDERS.map((p) => p.getMatches()));
  const raw = [];
  for (const r of results) {
    if (r.status === "fulfilled" && Array.isArray(r.value)) raw.push(...r.value);
    else if (r.status === "rejected") console.error("sports provider failed:", r.reason && r.reason.message);
  }
  const matches = mergeMatches(raw, now).filter((m) => ALLOWED_CATEGORIES.has(m.category));
  cache = { at: now, matches };
  return matches;
}

export async function findMatch(matchId) {
  const matches = await getMatches();
  return matches.find((m) => m.id === matchId) || null;
}

export async function resolveMatchStreams(match) {
  const groups = await Promise.allSettled(
    (match.sources || []).map(async (source) => {
      const provider = PROVIDER_BY_ID.get(source.source);
      if (!provider) return [];
      return provider.resolve(source, match);
    })
  );
  const streams = [];
  const seen = new Set();
  for (const g of groups) {
    if (g.status !== "fulfilled") continue;
    for (const s of g.value || []) {
      if (!s || !s.url && !s.externalUrl) continue;
      const key = s.url || s.externalUrl;
      if (seen.has(key)) continue;
      seen.add(key);
      streams.push(s);
    }
  }
  // Direct playable URLs before browser-fallback rows.
  streams.sort((a, b) => (a.url ? 0 : 1) - (b.url ? 0 : 1));
  return streams;
}
