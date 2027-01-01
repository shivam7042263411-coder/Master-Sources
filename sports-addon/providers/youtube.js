import { fetchJson } from "../http.js";

export const id = "youtube";
export const name = "YouTube Hindi";

// Hindi cricket highlights on YouTube: official channels (Sony LIV/Sony Sports
// cover India tours + Asia Cup; ICC/Star Sports cover ICC events + women's/
// domestic matches) plus Hindi re-uploaders (e.g. classic World Cup/Trophy and
// IPL final highlights that rights holders never uploaded in Hindi). Listings
// combine recent channel uploads (innertube browse) with search: innertube
// search when it works, otherwise `yt-dlp ytsearch` (search endpoint is often
// IP-rate-limited). Playback URLs are resolved on demand with yt-dlp because
// googlevideo links need a JS-challenge token and expire after a few hours.
const KEY = "AIzaSyAO_FJ2SlqU8Q4STEHLGCilw_Y9_11qcW8";
const CLIENT = { clientName: "WEB", clientVersion: "2.20261222.00.00", hl: "en", gl: "IN" };
const OFFICIAL = new Map([
  ["UCOQNJjhXwvAScuELTT_i7cQ", "Sony LIV"],
  ["UC_WKb6N9iTGc77hxwXLDrbA", "Sony Sports Network"],
  ["UCmqfX0S3x0I3uwLkPdpX03w", "Star Sports"],
  ["UCt2JXOLNxqry7B_4rRZME3Q", "ICC"],
]);
const SEARCH_QUERIES = [
  "india match highlights hindi",
  "india cricket highlights hindi",
  "भारत मैच हाइलाइट्स",
  "india highlights हिंदी",
  "asia cup highlights hindi",
  "world cup highlights hindi",
  "t20 world cup highlights hindi",
  "champions trophy highlights hindi",
  "wtc final highlights hindi",
  "india women highlights hindi",
  "india u19 highlights hindi",
  "ipl highlights hindi",
  "ipl final highlights hindi",
  "india vs australia highlights hindi",
  "india vs england highlights hindi",
  "india vs pakistan highlights hindi",
  "india vs south africa highlights hindi",
  "india vs new zealand highlights hindi",
  "india vs sri lanka highlights hindi",
  "india tour highlights hindi",
  "india highlights hindi 2023",
  "india highlights hindi 2024",
  "india highlights hindi 2025",
  "india highlights hindi 2026",
];
const MAX_UPLOAD_PAGES = 8;
const SEARCH_CONCURRENCY = 4;
const META_CONCURRENCY = 12;
const MAX_VIDEOS = 300;
const CACHE_TTL_MS = 15 * 60 * 1000;
const URL_TTL_MS = 50 * 60 * 1000;
const FAIL_TTL_MS = 60 * 1000;

let cache = null;
const urlCache = new Map();

export function resetCache() {
  cache = null;
  urlCache.clear();
}

const HINDI_RE = /[\u0900-\u097F]|\bhindi\b|हिंदी|हिन्दी/i;
const HINDI_TAG_RE = /हिंदी|हिन्दी|\bhindi\b/i;
const ENGLISH_LABEL_RE = /अंग्रेज़ी|अंग्रेजी|\benglish\b/i;
const HIGHLIGHT_RE = /highlight|हाइलाइट्स|हाईलाइट्स|हाइलाइट|झलकियां|summary|समरी/i;
const CRICKET_RE =
  /cricket|india|\bindw?\b|भारत|इंडिया|asia cup|world cup|t20|odi|\btest\b|ipl|wpl|u19|women|ranji|tri[- ]?series|tour of|\bvs\b|\bv\b|run[- ]?chase|century|fifty|wicket|innings|पारी|\bruns?\b|विकेट|मैच|सीरीज|सीरीज़|शतक|अर्धशतक|जीत|खेल|टेस्ट|वनडे|टी20|चैंपियनशिप|विश्व कप|फाइनल|बनाम|गेंदबाज|बल्लेबाज|टीम इंडिया|भारतीय|[A-Z]{2,4}vs[A-Z]{2,4}/i;
const NON_CRICKET_RE =
  /football|soccer|indian super league|\bisl\b|premier league|la liga|tennis|badminton|kabaddi|hockey|boxing|wrestling|matchday|\bgoal\b|olympic|athletics|chess|asian champions trophy/i;
const MULTI_SPORT_RE = /asian games|olympic/i;
const CRICKET_SPECIFIC_RE = /cricket|\bruns?\b|wicket|century|innings|batting|bowling|\bt20i?\b|\bodi\b|\btest\b|पारी|रन|विकेट|शतक/i;

function parseDuration(text) {
  const parts = String(text || "").split(":").map(Number);
  if (!parts.length || parts.some((n) => !Number.isFinite(n))) return 0;
  return parts.reduce((total, part) => total * 60 + part, 0);
}

function parseRelativeDate(text, now) {
  const m = /(\d+)\s+(second|minute|hour|day|week|month|year)s?\s+ago/i.exec(String(text || ""));
  if (!m) return 0;
  const unit = {
    second: 1000,
    minute: 60 * 1000,
    hour: 60 * 60 * 1000,
    day: 24 * 60 * 60 * 1000,
    week: 7 * 24 * 60 * 60 * 1000,
    month: 30 * 24 * 60 * 60 * 1000,
    year: 365 * 24 * 60 * 60 * 1000,
  }[m[2].toLowerCase()];
  return unit ? now - Number(m[1]) * unit : 0;
}

function collectSearchVideos(node, out) {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) {
    for (const item of node) collectSearchVideos(item, out);
    return;
  }
  if (node.videoRenderer) {
    const v = node.videoRenderer;
    const title = ((v.title && v.title.runs) || []).map((r) => r.text || "").join("");
    const owner = (v.ownerText && v.ownerText.runs) || [];
    let channelId = "";
    let channel = "";
    for (const run of owner) {
      if (!run) continue;
      if (!channel && run.text) channel = String(run.text).trim();
      const cid =
        run.navigationEndpoint &&
        run.navigationEndpoint.browseEndpoint &&
        run.navigationEndpoint.browseEndpoint.browseId;
      if (typeof cid === "string" && cid.startsWith("UC")) channelId = cid;
    }
    if (v.videoId && title) {
      out.push({
        id: v.videoId,
        title,
        channelId,
        channel,
        duration: parseDuration(v.lengthText && v.lengthText.simpleText),
        published: (v.publishedTimeText && v.publishedTimeText.simpleText) || "",
      });
    }
  }
  for (const key of Object.keys(node)) collectSearchVideos(node[key], out);
}

export function parseSearchVideos(json) {
  const out = [];
  collectSearchVideos(json, out);
  return out;
}

export function parseYtSearch(text) {
  const out = [];
  for (const line of String(text || "").split(/\r?\n/)) {
    const parts = line.split("\t");
    if (parts.length < 5) continue;
    const [id, channelId, channel, duration, ...rest] = parts;
    const title = rest.join("\t").trim();
    if (!/^[\w-]{11}$/.test(id) || !title) continue;
    const secs = Number(duration);
    out.push({
      id,
      title,
      channelId: channelId.trim(),
      channel: channel.trim(),
      duration: Number.isFinite(secs) && secs > 0 ? secs : 0,
      published: "",
    });
  }
  return out;
}

export function parseUploads(json, channelId, nowMs = Date.now()) {
  const out = [];
  const walk = (node) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }
    if (node.lockupViewModel) {
      const l = node.lockupViewModel;
      const meta = l.metadata && l.metadata.lockupMetadataViewModel;
      const title = (meta && meta.title && meta.title.content) || "";
      const rows =
        (meta &&
          meta.metadata &&
          meta.metadata.contentMetadataViewModel &&
          meta.metadata.contentMetadataViewModel.metadataRows) ||
        [];
      let published = "";
      for (const row of rows) {
        for (const part of row.metadataParts || []) {
          const text = (part.text && part.text.content) || "";
          if (/ago$/i.test(text)) published = text;
        }
      }
      if (l.contentId && title) {
        out.push({ id: l.contentId, title, channelId, duration: 0, published });
      }
    }
    for (const key of Object.keys(node)) walk(node[key]);
  };
  walk(json);
  return out;
}

export function pickVideos(candidates, nowMs = Date.now()) {
  const picked = new Map();
  for (const v of Array.isArray(candidates) ? candidates : []) {
    if (!v || !v.id) continue;
    const title = String(v.title || "").trim();
    if (!title || !HINDI_RE.test(title)) continue;
    if (ENGLISH_LABEL_RE.test(title) && !HINDI_TAG_RE.test(title)) continue;
    if (!HIGHLIGHT_RE.test(title) && OFFICIAL.get(v.channelId) !== "ICC") continue;
    if (!CRICKET_RE.test(title) || NON_CRICKET_RE.test(title)) continue;
    if (MULTI_SPORT_RE.test(title) && !CRICKET_SPECIFIC_RE.test(title)) continue;
    if (/^streamed\b/i.test(v.published || "")) continue;
    if (picked.has(v.id)) continue;
    const channel = OFFICIAL.get(v.channelId) || String(v.channel || "").trim() || "YouTube";
    picked.set(v.id, {
      id: v.id,
      title,
      channel,
      duration: Number(v.duration) || 0,
      approximateStart: parseRelativeDate(v.published, nowMs),
    });
  }
  return [...picked.values()].slice(0, MAX_VIDEOS);
}

async function search(query) {
  const data = await fetchJson(`https://www.youtube.com/youtubei/v1/search?key=${KEY}&prettyPrint=false`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ context: { client: CLIENT }, query, params: "EgIQAQ%3D%3D" }),
    timeoutMs: 3000,
  });
  return parseSearchVideos(data);
}

async function runYtDlp(args, timeoutMs) {
  if (typeof process === "undefined" || !process.versions || !process.versions.node) {
    throw new Error("yt-dlp unavailable in this runtime");
  }
  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  const run = promisify(execFile);
  const bin = process.env.YTDLP_PATH || "yt-dlp";
  return run(bin, args, { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 });
}

async function ytSearch(query) {
  const { stdout } = await runYtDlp(
    [
      "--flat-playlist",
      "--print",
      "%(id)s\t%(channel_id)s\t%(channel)s\t%(duration)s\t%(title)s",
      `ytsearch12:${query}`,
    ],
    15000
  );
  return parseYtSearch(stdout);
}

async function browse(body) {
  const data = await fetchJson(`https://www.youtube.com/youtubei/v1/browse?key=${KEY}&prettyPrint=false`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ context: { client: CLIENT }, ...body }),
    timeoutMs: 10000,
  });
  return data;
}

function findContinuation(node) {
  let token = "";
  const walk = (o) => {
    if (token || !o || typeof o !== "object") return;
    if (Array.isArray(o)) {
      for (const item of o) walk(item);
      return;
    }
    if (o.continuationCommand && o.continuationCommand.token) {
      token = o.continuationCommand.token;
      return;
    }
    for (const key of Object.keys(o)) walk(o[key]);
  };
  walk(node);
  return token;
}

async function channelUploads() {
  const out = [];
  const now = Date.now();
  await Promise.all(
    [...OFFICIAL].map(async ([channelId]) => {
      let data;
      try {
        data = await browse({ browseId: "VLUU" + channelId.slice(2) });
      } catch {
        return;
      }
      for (let page = 1; page <= MAX_UPLOAD_PAGES && data; page++) {
        out.push(...parseUploads(data, channelId, now));
        if (page === MAX_UPLOAD_PAGES) break;
        const token = findContinuation(data);
        if (!token) break;
        try {
          data = await browse({ continuation: token });
        } catch {
          break;
        }
      }
    })
  );
  return out;
}

// The innertube search endpoint gets IP-rate-limited quickly; probe with the
// first query and fall back to `yt-dlp ytsearch` (which also finds unofficial
// Hindi re-uploads) if it fails. Channel uploads still cover recent highlights.
async function searchVideos() {
  let first = null;
  try {
    first = await search(SEARCH_QUERIES[0]);
  } catch {}
  if (!first) {
    const found = [];
    await mapPool(SEARCH_QUERIES, SEARCH_CONCURRENCY, async (query) => {
      try {
        found.push(...(await ytSearch(query)));
      } catch {}
    });
    return found;
  }
  const buckets = new Array(SEARCH_QUERIES.length);
  buckets[0] = first;
  await mapPool(
    SEARCH_QUERIES.slice(1).map((query, index) => [query, index + 1]),
    SEARCH_CONCURRENCY,
    async ([query, index]) => {
      try {
        buckets[index] = await search(query);
      } catch {}
    }
  );
  return buckets.flatMap((bucket) => bucket || []);
}

async function videoMeta(videoId) {
  const data = await fetchJson(`https://www.youtube.com/youtubei/v1/player?key=${KEY}&prettyPrint=false`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      context: { client: CLIENT },
      videoId,
      contentCheckOk: true,
      racyCheckOk: true,
    }),
    timeoutMs: 8000,
  });
  const micro = data && data.microformat && data.microformat.playerMicroformatRenderer;
  const ms = Date.parse(micro && micro.publishDate);
  const length = Number((micro && micro.lengthSeconds) || (data && data.videoDetails && data.videoDetails.lengthSeconds));
  return {
    start: Number.isFinite(ms) ? ms : 0,
    duration: Number.isFinite(length) ? length : 0,
  };
}

async function mapPool(items, limit, fn) {
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (i < items.length) await fn(items[i++]);
    })
  );
}

export async function getMatches() {
  if (cache && Date.now() - cache.at < CACHE_TTL_MS) return cache.matches;

  const now = Date.now();
  const [uploadsRes, searchRes] = await Promise.allSettled([channelUploads(), searchVideos()]);
  const raw = [];
  let anyOk = false;
  if (uploadsRes.status === "fulfilled") {
    anyOk = true;
    raw.push(...uploadsRes.value);
  }
  if (searchRes.status === "fulfilled") {
    anyOk = true;
    raw.push(...searchRes.value);
  }
  if (!anyOk) throw new Error("youtube: listing failed");

  const picked = pickVideos(raw, now);
  if (!picked.length) throw new Error("youtube: no Hindi highlights found");

  await mapPool(picked, META_CONCURRENCY, async (v) => {
    try {
      const meta = await videoMeta(v.id);
      if (meta.start) v.start = meta.start;
      if (meta.duration) v.duration = meta.duration;
    } catch {}
    if (!v.start) v.start = v.approximateStart;
  });

  const valid = picked.filter((v) => v.duration >= 45 && v.duration <= 3600);
  if (!valid.length) throw new Error("youtube: no Hindi highlights found");

  const matches = valid.map((v) => ({
    source: id,
    sourceId: v.id,
    title: v.title,
    category: "cricket",
    league: v.channel,
    start: v.start || 0,
    status: "vod",
    language: "hi",
    poster: `https://i.ytimg.com/vi/${v.id}/hqdefault.jpg`,
    sources: [{ source: id, id: v.id, url: `https://www.youtube.com/watch?v=${v.id}` }],
  }));

  cache = { at: now, matches };
  return matches;
}

async function extractYouTubeUrl(videoId) {
  const { stdout } = await runYtDlp(
    [
      "-f",
      "18",
      "--extractor-args",
      "youtube:player_client=tv_simply",
      "-g",
      `https://www.youtube.com/watch?v=${videoId}`,
    ],
    20000
  );
  const line = String(stdout)
    .split(/\r?\n/)
    .map((s) => s.trim())
    .find((s) => /^https:\/\//i.test(s));
  if (!line) throw new Error("yt-dlp returned no URL");
  return line;
}

async function directUrl(videoId, extract) {
  const hit = urlCache.get(videoId);
  if (hit && hit.expiresAt > Date.now()) return hit.url;
  let url = "";
  try {
    const got = await (typeof extract === "function" ? extract : extractYouTubeUrl)(videoId);
    if (typeof got === "string" && /^https?:\/\//i.test(got)) url = got;
  } catch {}
  if (urlCache.size > 200) urlCache.clear();
  urlCache.set(videoId, { url, expiresAt: Date.now() + (url ? URL_TTL_MS : FAIL_TTL_MS) });
  return url;
}

export async function resolve(source, match, extract) {
  const rawId = String((source && source.id) || "");
  const rawUrl = String((source && source.url) || "");
  let videoId = "";
  if (/^[\w-]{11}$/.test(rawId)) videoId = rawId;
  else {
    const m = /[?&]v=([\w-]{11})/.exec(rawUrl) || /[?&]v=([\w-]{11})/.exec(rawId);
    if (m) videoId = m[1];
  }
  if (!videoId) return [];

  const streams = [];
  const url = await directUrl(videoId, extract);
  if (url) {
    streams.push({
      name: name,
      title: "Hindi Highlights (360p) [YouTube]",
      url,
      behaviorHints: { notWebReady: false },
    });
  }
  streams.push({
    name: name,
    title: "Watch on YouTube (Web)",
    externalUrl: `https://www.youtube.com/watch?v=${videoId}`,
  });
  return streams;
}
