// Hindi live TV channels from the public iptv-org Hindi playlist (news, movies,
// sports, music, kids, religious, ...). Every stream is probed (master playlist,
// first variant playlist, first media segment) before it is listed, and the
// verified list is cached for 6 hours.
import { UA } from "../http.js";

export const id = "hinditv";
export const name = "Hindi Live TV";

const PLAYLIST_URL = "https://iptv-org.github.io/iptv/languages/hin.m3u";
const PROBE_TIMEOUT_MS = 3500;
const PROBE_CONCURRENCY = 64;
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;

export const CATEGORIES = [
  "Sports",
  "News",
  "Movies",
  "Entertainment",
  "Music",
  "Kids",
  "Documentary",
  "Religious",
  "Lifestyle",
  "Business",
  "Education",
  "Culture",
  "General",
];

const GROUP_CATEGORY = {
  news: "news",
  legislative: "news",
  weather: "news",
  religious: "religious",
  entertainment: "entertainment",
  comedy: "entertainment",
  movies: "movies",
  classic: "movies",
  general: "general",
  music: "music",
  documentary: "documentary",
  science: "education",
  sports: "sports",
  culture: "culture",
  lifestyle: "lifestyle",
  travel: "lifestyle",
  cooking: "lifestyle",
  outdoor: "lifestyle",
  kids: "kids",
  animation: "kids",
  education: "education",
  business: "business",
};

let cache = null;

export function resetCache() {
  cache = null;
}

function categoryFor(group) {
  for (const part of String(group || "").toLowerCase().split(";")) {
    const cat = GROUP_CATEGORY[part.trim()];
    if (cat) return cat;
  }
  return "general";
}

function cleanName(raw) {
  return String(raw || "")
    .replace(/\s*\([0-9]{3,4}p\)\s*$/i, "")
    .trim();
}

function splitExtinf(line) {
  const body = line.slice("#EXTINF:-1".length);
  let inQuotes = false;
  let comma = -1;
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (ch === '"') inQuotes = !inQuotes;
    else if (ch === "," && !inQuotes) {
      comma = i;
      break;
    }
  }
  const attrText = comma >= 0 ? body.slice(0, comma) : body;
  const title = comma >= 0 ? body.slice(comma + 1).trim() : "";
  const attrs = {};
  for (const m of attrText.matchAll(/([\w-]+)="([^"]*)"/g)) attrs[m[1]] = m[2];
  return { attrs, title };
}

export function parsePlaylist(text) {
  const lines = String(text || "").split(/\r?\n/);
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].startsWith("#EXTINF")) continue;
    const { attrs, title } = splitExtinf(lines[i]);
    let url = "";
    let j = i + 1;
    for (; j < lines.length; j++) {
      const line = lines[j].trim();
      if (line.startsWith("#EXTINF")) break;
      if (line && !line.startsWith("#")) {
        url = line;
        break;
      }
    }
    i = j - 1;
    const channel = cleanName(title);
    if (!channel || !/^https?:\/\//i.test(url)) continue;
    const logo = /^https?:\/\//i.test(attrs["tvg-logo"] || "") ? attrs["tvg-logo"] : "";
    out.push({
      id: attrs["tvg-id"] || channel,
      title: channel,
      category: categoryFor(attrs["group-title"]),
      logo,
      url,
    });
  }
  return out;
}

async function fetchPlaylist(url) {
  const res = await fetch(url, {
    redirect: "follow",
    headers: { "User-Agent": UA },
    signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.text();
}

function firstNonComment(text) {
  return text.split(/\r?\n/).find((line) => line && !line.startsWith("#")) || "";
}

async function checkSegment(url) {
  const res = await fetch(url, {
    redirect: "follow",
    headers: { "User-Agent": UA, Range: "bytes=0-2047" },
    signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
  });
  if (!res.ok) return false;
  const type = res.headers.get("content-type") || "";
  if (/text\/html/i.test(type)) return false;
  const body = await res.arrayBuffer();
  return body.byteLength > 0;
}

async function probe(entry) {
  try {
    const master = await fetchPlaylist(entry.url);
    if (!master.includes("#EXTM3U")) return false;
    let mediaUrl = entry.url;
    let media = master;
    if (master.includes("#EXT-X-STREAM-INF")) {
      const variant = firstNonComment(master).trim();
      if (!variant) return false;
      mediaUrl = new URL(variant, entry.url).href;
      media = await fetchPlaylist(mediaUrl);
      if (!media.includes("#EXTM3U")) return false;
    }
    const segment = firstNonComment(media).trim();
    if (!segment) return false;
    return await checkSegment(new URL(segment, mediaUrl).href);
  } catch {
    return false;
  }
}

async function fetchVerified() {
  const entries = parsePlaylist(await fetchPlaylist(PLAYLIST_URL));
  const verified = new Array(entries.length).fill(null);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(PROBE_CONCURRENCY, entries.length) }, async () => {
      while (next < entries.length) {
        const i = next++;
        if (await probe(entries[i])) verified[i] = entries[i];
      }
    })
  );
  return verified.filter(Boolean);
}

export async function getMatches() {
  if (cache && Date.now() - cache.at < CACHE_TTL_MS) return cache.matches;
  const channels = await fetchVerified();
  if (!channels.length) throw new Error("hinditv: no playable Hindi channels");

  const matches = channels.map((c) => ({
    source: id,
    sourceId: c.id,
    title: c.title,
    category: c.category,
    league: "Hindi TV",
    start: 0,
    status: "live",
    language: "hi",
    poster: c.logo,
    sources: [{ source: id, id: c.id, url: c.url, language: "hi" }],
  }));
  cache = { at: Date.now(), matches };
  return matches;
}

export async function resolve(source) {
  if (!source || typeof source.url !== "string" || !/^https?:\/\//i.test(source.url)) return [];
  return [
    {
      name: name,
      title: "Live HLS (Hindi)",
      url: source.url,
      behaviorHints: { notWebReady: false },
    },
  ];
}
