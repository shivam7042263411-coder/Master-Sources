import { UA, fetchText } from "../http.js";

export const id = "fullraces";
export const name = "FullRaces";

const BASE = "https://fullraces.com";
const LISTING_URL = `${BASE}/f1-race-replays`;
const LISTING_CACHE_TTL_MS = 30 * 60 * 1000;
const PAGE_CONCURRENCY = 16;
const MAX_LISTING_PAGES = 200;
const STREAM_TTL_MS = 30 * 60 * 1000;
let listingCache = null;
const streamCache = new Map();

export function resetCache() {
  listingCache = null;
  streamCache.clear();
}

const OK_QUALITY = { full: 1080, hd: 720, sd: 480, low: 360, lowest: 240, mobile: 180 };
const OK_LABEL = { full: "1080p", hd: "720p", sd: "480p", low: "360p", lowest: "240p", mobile: "Mobile" };

function decodeHtml(value) {
  return String(value || "")
    .replace(/&quot;|&#0*34;|&#x0*22;/gi, '"')
    .replace(/&#0*39;|&#x0*27;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&");
}

function absoluteUrl(raw) {
  const url = decodeHtml(raw).trim();
  if (!url) return "";
  if (/^https?:\/\//i.test(url)) return url;
  if (url.startsWith("//")) return "https:" + url;
  return BASE + (url.startsWith("/") ? "" : "/") + url;
}

function parseCardDate(text) {
  const m = /([A-Z][a-z]+ \d{1,2}, \d{4})/.exec(text);
  if (!m) return 0;
  const ms = Date.parse(m[1] + " UTC");
  return Number.isFinite(ms) ? ms : 0;
}

export function parseListing(html) {
  const out = [];
  const seen = new Set();
  const cards = String(html || "").split(/(?=<div class="short_item block_elem">)/i);
  for (const card of cards) {
    const m =
      /<div class="poster">\s*<a href="([^"]+)">\s*<img src="([^"]+)"[\s\S]*?<h3>\s*<a[^>]*>([^<]+)<\/a>\s*<\/h3>[\s\S]*?<div class="short_cat">\s*<a[^>]*>([^<]+)<\/a>\s*<\/div>[\s\S]*?<div class="short_descr">\s*<p>([^<]*)<\/p>/i.exec(
        card
      );
    if (!m) continue;
    const pageUrl = absoluteUrl(m[1]);
    if (!pageUrl || seen.has(pageUrl)) continue;
    const title = decodeHtml(m[3]).replace(/\s+/g, " ").trim();
    if (!title) continue;
    if (/\b(?:nascar|formula 2|f2|motogp|formula e|indycar|formula 3|f3)\b/i.test(title) && !/\b(?:f1|formula 1)\b/i.test(title)) continue;
    seen.add(pageUrl);
    const desc = decodeHtml(m[5]);
    out.push({
      source: id,
      sourceId: pageUrl,
      title,
      category: "motorsport",
      league: "Formula 1",
      start: parseCardDate(desc) || parseCardDate(title),
      status: "vod",
      language: "en",
      poster: absoluteUrl(m[2]),
      sources: [{ source: id, id: pageUrl, url: pageUrl }],
    });
  }
  return out;
}

function maxListingPage(html) {
  let max = 1;
  for (const m of String(html).matchAll(/\?page(\d+)/g)) max = Math.max(max, Number(m[1]));
  return Math.min(max, MAX_LISTING_PAGES);
}

const LISTING_MIRROR = "https://fullraces.ucoz.net/f1-race-replays";
const LISTING_PROXY = "https://sports-addon.shivam7042263411.workers.dev/proxy/fullraces";

function listingUrl(base, page) {
  return page === 1 ? base : `${base}?page${page}`;
}

async function fetchListingPage(page) {
  for (const base of [LISTING_URL, LISTING_MIRROR]) {
    try {
      return await fetchText(listingUrl(base, page), { headers: { Referer: BASE + "/" }, timeoutMs: 12000 });
    } catch {}
  }
  // GitHub Actions runner IPs get 403 from fullraces.com; the deployed Worker relays the page.
  const res = await fetch(`${LISTING_PROXY}?page=${page}`, {
    headers: { "User-Agent": UA },
    signal: AbortSignal.timeout(20000),
  });
  const body = await res.text();
  if (!res.ok) throw new Error(`FullRaces relay HTTP ${res.status}: ${body.slice(0, 160)}`);
  return body;
}

// The listing is paginated (~97 pages, one per ~10 replays) and covers every
// season back to 2000, so walk all pages once per cache window.
export async function getMatches() {
  if (listingCache && Date.now() - listingCache.at < LISTING_CACHE_TTL_MS) return listingCache.matches;

  const first = await fetchListingPage(1);
  const lastPage = maxListingPage(first);
  const pages = new Map([[1, first]]);

  const fetchAll = async (numbers) => {
    let i = 0;
    await Promise.all(
      Array.from({ length: Math.min(PAGE_CONCURRENCY, numbers.length) }, async () => {
        while (i < numbers.length) {
          const page = numbers[i++];
          try {
            pages.set(page, await fetchListingPage(page));
          } catch {}
        }
      })
    );
  };

  const all = Array.from({ length: lastPage - 1 }, (_, i) => i + 2);
  await fetchAll(all);
  // One retry for pages that timed out or hit a transient error.
  const missing = all.filter((page) => !pages.has(page));
  if (missing.length) await fetchAll(missing);

  const out = [];
  const seen = new Set();
  for (let page = 1; page <= lastPage; page++) {
    const html = pages.get(page);
    if (!html) continue;
    for (const item of parseListing(html)) {
      if (seen.has(item.sourceId)) continue;
      seen.add(item.sourceId);
      out.push(item);
    }
  }
  if (!out.length) throw new Error("fullraces: no replays parsed");

  listingCache = { at: Date.now(), matches: out };
  return out;
}

function extractCandidates(html) {
  const urls = [];
  const add = (raw) => {
    const url = absoluteUrl(raw);
    if (!url || urls.includes(url)) return;
    if (/google|ads?\.|doubleclick/i.test(url)) return;
    urls.push(url);
  };
  let m;
  const iframeRe = /<iframe[^>]+src=["']([^"']+)["']/gi;
  while ((m = iframeRe.exec(html))) add(m[1]);
  const anchorRe = /<a[^>]+href=["']([^"']+)["'][^>]*>/gi;
  while ((m = anchorRe.exec(html))) {
    const href = m[1];
    if (/ok\.ru|dailymotion\.com\/video|dai\.ly|byse[a-z0-9]*\.|filemoon\./i.test(href)) add(href);
  }
  return {
    okIds: urls
      .map((u) => (/ok\.ru\/(?:videoembed|video)\/(\d+)/.exec(u) || [])[1])
      .filter((v, i, a) => v && a.indexOf(v) === i),
    dailymotion: urls.filter((u) => /(?:dailymotion\.com|dai\.ly)/i.test(u)),
  };
}

async function resolveOkRu(videoId, index) {
  const html = await fetchText(`https://ok.ru/videoembed/${videoId}`, {
    headers: { Referer: BASE + "/" },
    timeoutMs: 10000,
  });
  const optMatch = /data-options="([^"]+)"/.exec(html);
  if (!optMatch) return [];
  let parsed;
  try {
    parsed = JSON.parse(decodeHtml(optMatch[1]));
  } catch {
    return [];
  }
  let meta = parsed && parsed.flashvars && parsed.flashvars.metadata;
  if (typeof meta === "string") {
    try {
      meta = JSON.parse(meta);
    } catch {
      return [];
    }
  }
  if (!meta || typeof meta !== "object") return [];

  const streams = [];
  const suffix = index > 0 ? ` #${index + 1}` : "";
  const proxyHeaders = {
    request: { "User-Agent": UA, Referer: "https://ok.ru/" },
  };
  const videos = Array.isArray(meta.videos) ? meta.videos.filter((v) => v && v.url) : [];
  videos.sort((a, b) => (OK_QUALITY[b.name] || 0) - (OK_QUALITY[a.name] || 0));
  const best = videos[0];
  if (best) {
    const label = OK_LABEL[best.name] || best.name || "1080p";
    streams.push({
      name: name,
      title: `F1 Replay${suffix} (${label}) [OK.ru]`,
      url: best.url,
      behaviorHints: { notWebReady: true, proxyHeaders },
    });
  }
  if (typeof meta.hlsManifestUrl === "string" && meta.hlsManifestUrl) {
    streams.push({
      name: name,
      title: `F1 Replay${suffix} (Auto HLS) [OK.ru]`,
      url: meta.hlsManifestUrl,
      behaviorHints: { notWebReady: true, proxyHeaders },
    });
  }
  return streams;
}

export async function resolve(source) {
  const pageUrl = source && (source.url || source.id);
  if (typeof pageUrl !== "string" || !/^https?:\/\//i.test(pageUrl)) return [];
  const cached = streamCache.get(pageUrl);
  if (cached && cached.expiresAt > Date.now()) return cached.streams;

  let streams = [];
  try {
    const html = await fetchText(pageUrl, {
      headers: { Referer: BASE + "/" },
      timeoutMs: 12000,
    });
    const { okIds, dailymotion } = extractCandidates(html);
    const okGroups = await Promise.allSettled(okIds.map((videoId, i) => resolveOkRu(videoId, i)));
    for (const r of okGroups) {
      if (r.status === "fulfilled") streams.push(...r.value);
    }
    dailymotion.forEach((url, i) => {
      streams.push({
        name: name,
        title: `Dailymotion${dailymotion.length > 1 ? ` Part ${i + 1}` : ""} (Web)`,
        externalUrl: url,
      });
    });
  } catch {
    // fall through to the page fallback
  }

  streams.push({
    name: name,
    title: "Watch on FullRaces (Web)",
    externalUrl: pageUrl,
  });

  if (streamCache.size > 300) streamCache.clear();
  streamCache.set(pageUrl, { streams, expiresAt: Date.now() + STREAM_TTL_MS });
  return streams;
}
