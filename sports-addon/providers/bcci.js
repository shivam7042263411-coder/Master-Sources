import { fetchJson } from "../http.js";

export const id = "bcci";
export const name = "BCCI TV";

// BCCI's /videos page calls the same BFF endpoint and filters client-side by
// category slug; `playbackUrl` is a short-lived signed mux HLS URL (~23 h).
const API_URL =
  "https://www.bcci.tv/api/bff/cms/videos?channel=web&category=highlights&page=";
const HEADERS = { Accept: "application/json", Referer: "https://www.bcci.tv/videos" };
const PAGE_CONCURRENCY = 8;
const MAX_PAGES = 100;
const CACHE_TTL_MS = 10 * 60 * 1000;
let cache = null;

export function resetCache() {
  cache = null;
}

function collectVideos(data, out, seen) {
  const videos = (data && data.data && data.data.videos) || [];
  for (const v of videos) {
    if (!v || !v.id || typeof v.playbackUrl !== "string" || !/^https?:\/\//i.test(v.playbackUrl)) continue;
    if (typeof v.title !== "string" || !v.title.trim()) continue;
    const key = String(v.id);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      source: id,
      sourceId: key,
      title: v.title.replace(/\s+/g, " ").trim(),
      category: "cricket",
      league: "BCCI Highlights",
      start: Date.parse(v.publishedDate) || 0,
      status: "vod",
      language: "en",
      poster: typeof v.thumbnailUrl === "string" && /^https?:\/\//i.test(v.thumbnailUrl) ? v.thumbnailUrl : "",
      sources: [
        {
          source: id,
          id: key,
          url: v.playbackUrl,
          slug: typeof v.slug === "string" ? v.slug : "",
          duration: typeof v.duration === "string" ? v.duration : "",
        },
      ],
    });
  }
  return Number(data && data.data && data.data.videosMeta && data.data.videosMeta.totalPages) || 1;
}

function fetchPage(page) {
  return fetchJson(`${API_URL}${page}`, { headers: HEADERS, timeoutMs: 10000 });
}

export async function getMatches() {
  if (cache && Date.now() - cache.at < CACHE_TTL_MS) return cache.matches;

  const first = await fetchPage(1);
  const out = [];
  const seen = new Set();
  const totalPages = Math.min(MAX_PAGES, collectVideos(first, out, seen));

  const pages = Array.from({ length: Math.max(0, totalPages - 1) }, (_, i) => i + 2);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(PAGE_CONCURRENCY, pages.length) }, async () => {
      while (next < pages.length) {
        const page = pages[next++];
        try {
          collectVideos(await fetchPage(page), out, seen);
        } catch {}
      }
    })
  );

  if (!out.length) throw new Error("bcci: no highlights returned");
  cache = { at: Date.now(), matches: out };
  return out;
}

export async function resolve(source) {
  if (!source || typeof source.url !== "string" || !/^https?:\/\//i.test(source.url)) return [];
  const streams = [
    {
      name: name,
      title: `BCCI Highlights${source.duration ? ` (${source.duration})` : ""}`,
      url: source.url,
      behaviorHints: { notWebReady: true },
    },
  ];
  if (source.slug) {
    streams.push({
      name: name,
      title: "BCCI Highlights (Web)",
      externalUrl: `https://www.bcci.tv/videos/${encodeURIComponent(source.slug)}`,
    });
  }
  return streams;
}
