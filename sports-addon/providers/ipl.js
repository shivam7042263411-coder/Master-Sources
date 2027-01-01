import { fetchJson } from "../http.js";

export const id = "ipl";
export const name = "IPL";

// iplt20.com uses the same Staylive BFF as BCCI TV. Highlights are grouped by
// season tag (`tags=season:YYYY`), ~4-5 pages of 16 per season (2008→today).
const API_URL = "https://www.iplt20.com/api/bff/cms/videos?channel=web&category=highlights";
const HEADERS = { Accept: "application/json", Referer: "https://www.iplt20.com/videos" };
const SEASON_CONCURRENCY = 6;
const PAGE_CONCURRENCY = 8;
const MAX_SEASON_PAGES = 8;
const CACHE_TTL_MS = 30 * 60 * 1000;
let cache = null;

export function resetCache() {
  cache = null;
}

async function fetchPage(query) {
  return fetchJson(`${API_URL}${query}`, { headers: HEADERS, timeoutMs: 12000 });
}

async function mapPool(items, limit, fn) {
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (i < items.length) {
        const item = items[i++];
        try {
          await fn(item);
        } catch {}
      }
    })
  );
}

function toMatch(v, season) {
  const title = String(v && v.title ? v.title : "").replace(/\s+/g, " ").trim();
  const playbackUrl = v && typeof v.playbackUrl === "string" ? v.playbackUrl : "";
  if (!title || !/^https?:\/\//i.test(playbackUrl)) return null;
  const sourceId = String(v.id || v.slug || playbackUrl);
  // The 2027 season tag currently returns the latest (2026) videos, so trust
  // the year in the title when it is present.
  const titleYear = /IPL\s*(\d{4})/i.exec(title);
  const year = titleYear ? titleYear[1] : season;
  return {
    source: id,
    sourceId,
    title,
    category: "cricket",
    league: year ? `IPL ${year}` : "IPL Highlights",
    start: Date.parse(v.publishedDate || v.createdAt) || 0,
    status: "vod",
    language: "en",
    poster:
      (v.thumbnailUrlSet && v.thumbnailUrlSet.medium) ||
      (typeof v.thumbnailUrl === "string" && /^https?:\/\//i.test(v.thumbnailUrl) ? v.thumbnailUrl : ""),
    sources: [
      {
        source: id,
        id: sourceId,
        url: playbackUrl,
        slug: typeof v.slug === "string" ? v.slug : "",
        duration: typeof v.duration === "string" ? v.duration : "",
      },
    ],
  };
}

export async function getMatches() {
  if (cache && Date.now() - cache.at < CACHE_TTL_MS) return cache.matches;

  const landing = await fetchPage("&page=1");
  const data = (landing && landing.data) || {};
  const seasonFilter = (data.moreFilters || []).find((f) => /season/i.test(f.title || ""));
  const seasons = (seasonFilter ? seasonFilter.tags : [])
    .map((t) => /^season:(\d{4})$/.exec(t.slug || ""))
    .filter(Boolean)
    .map((m) => m[1]);
  if (!seasons.length) throw new Error("ipl: no season tags found");

  const out = [];
  const seen = new Set();
  const add = (videos, season) => {
    for (const v of videos || []) {
      const m = toMatch(v, season);
      if (!m || seen.has(m.sourceId)) continue;
      seen.add(m.sourceId);
      out.push(m);
    }
  };
  add(data.videos, null);

  const firstPages = new Map();
  await mapPool(seasons, SEASON_CONCURRENCY, async (season) => {
    firstPages.set(season, await fetchPage(`&tags=season%3A${season}&page=1`));
  });

  const morePages = [];
  for (const season of seasons) {
    const res = firstPages.get(season);
    if (!res) continue;
    const d = (res && res.data) || {};
    add(d.videos, season);
    const totalPages = Math.min(MAX_SEASON_PAGES, Number(d.videosMeta && d.videosMeta.totalPages) || 1);
    for (let page = 2; page <= totalPages; page++) morePages.push([season, page]);
  }

  await mapPool(morePages, PAGE_CONCURRENCY, async ([season, page]) => {
    const res = await fetchPage(`&tags=season%3A${season}&page=${page}`);
    add(res && res.data && res.data.videos, season);
  });

  if (!out.length) throw new Error("ipl: no highlights returned");
  cache = { at: Date.now(), matches: out };
  return out;
}

export async function resolve(source) {
  if (!source || typeof source.url !== "string" || !/^https?:\/\//i.test(source.url)) return [];
  const streams = [
    {
      name: name,
      title: `IPL Highlights${source.duration ? ` (${source.duration})` : ""} [English]`,
      url: source.url,
      behaviorHints: { notWebReady: true },
    },
  ];
  if (source.slug) {
    streams.push({
      name: name,
      title: "IPL Highlights (Web)",
      externalUrl: `https://www.iplt20.com/videos/${encodeURIComponent(source.slug)}`,
    });
  }
  return streams;
}
