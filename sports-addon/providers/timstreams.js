import { UA, bytesToHex, fetchJson, fetchText, fetchWithTimeout, hexToBytes } from "../http.js";
import { normalizeCategory } from "../model.js";
import { parseWallClock } from "../time.js";

export const id = "timstreams";
export const name = "TimStreams";

const API_URL = "https://tim-streams.com/api/live-upcoming";
const TICKET_BASE = "https://tims-001.servehttp.com";
const MAX_LIVE_MS = 4 * 60 * 60 * 1000;

function hexEncode(str) {
  return bytesToHex(new TextEncoder().encode(str));
}

function hexDecode(hex) {
  const bytes = hexToBytes(hex);
  return bytes ? new TextDecoder().decode(bytes) : "";
}

function channelLabel(raw) {
  return String(raw || "")
    .replace(/[()[\]]/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim()
    .slice(0, 60);
}

function genreName(genres, rawGenre) {
  if (Array.isArray(genres)) {
    const found = genres.find((g) => g && g.id === rawGenre);
    return (found && found.name) || "";
  }
  if (rawGenre && typeof rawGenre === "object") return rawGenre.name || rawGenre.title || "";
  if (genres && typeof genres === "object") {
    const found = genres[String(rawGenre)];
    return (found && found.name) || (typeof found === "string" ? found : "");
  }
  return String(rawGenre || "");
}

export async function getMatches() {
  const data = await fetchJson(API_URL, { timeoutMs: 6000 });
  if (!data || !Array.isArray(data.events)) throw new Error("timstreams: unexpected payload");

  const now = Date.now();
  const out = [];
  for (const ev of data.events) {
    if (!ev || typeof ev !== "object") continue;
    const title = typeof ev.name === "string" && ev.name.trim() ? ev.name.trim() : "";
    if (!title) continue;

    let start = 0;
    if (ev.time) {
      const parsed = parseWallClock(ev.time, "America/New_York");
      start = parsed > 0 ? parsed : Date.parse(ev.time) || 0;
    }
    if (start && start + MAX_LIVE_MS < now) continue; // past events are not a replay archive

    const sources = [];
    for (const st of ev.streams || []) {
      if (!st || typeof st !== "object" || st.vip || typeof st.url !== "string" || !st.url.trim()) continue;
      sources.push({
        source: id,
        id: hexEncode(st.url),
        name: st.name || "Stream",
        channelName: st.name || "Stream",
        url: st.url,
      });
    }
    if (!sources.length) continue;

    out.push({
      source: id,
      sourceId: sources[0].id,
      title,
      category: normalizeCategory(genreName(data.genres, ev.genre)),
      start,
      status: start && start <= now ? "live" : "upcoming",
      sources,
    });
  }
  return out;
}

function decodeObfuscatedScript(html) {
  const arrMatch = html.match(/var\s+\w+\s*=\s*\[([\d,\s]+)\]/);
  if (!arrMatch) return null;
  const arr = arrMatch[1].split(",").map(Number);

  const loopMatch = html.match(
    /String\.fromCharCode\(\s*\(+[^\^]+\^\s*(\w+)\s*\)\s*-\s*(\w+)\s*\+\s*256\s*\)\s*(?:%|&)\s*(?:256|255)\)/
  );
  if (!loopMatch) return null;
  const xorMatch = html.match(new RegExp(loopMatch[1] + "\\s*=\\s*(\\d+)"));
  const subMatch = html.match(new RegExp(loopMatch[2] + "\\s*=\\s*(\\d+)"));
  if (!xorMatch || !subMatch) return null;

  const xor = Number(xorMatch[1]);
  const sub = Number(subMatch[1]);
  let decoded = "";
  for (const code of arr) decoded += String.fromCharCode(((code ^ xor) - sub + 256) % 256);
  return decoded;
}

function metaContent(html, name) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const m1 = html.match(
    new RegExp(`<meta\\b[^>]*\\bname\\s*=\\s*["']${escaped}["'][^>]*\\bcontent\\s*=\\s*["']([^"']+)["']`, "i")
  );
  if (m1) return m1[1].trim();
  const m2 = html.match(
    new RegExp(`<meta\\b[^>]*\\bcontent\\s*=\\s*["']([^"']+)["'][^>]*\\bname\\s*=\\s*["']${escaped}["']`, "i")
  );
  return m2 ? m2[1].trim() : "";
}

async function fetchDecryptedToken(tokenUrl, embedUrl) {
  const res = await fetchWithTimeout(tokenUrl, {
    headers: {
      Referer: embedUrl,
      Origin: new URL(embedUrl).origin,
    },
    timeoutMs: 10000,
  });
  const buf = new Uint8Array(await res.arrayBuffer());
  if (buf.length <= 1) return null;
  const tk = tokenUrl.slice(tokenUrl.lastIndexOf("/") + 1);
  if (!tk) return null;
  const s = buf[0];
  let decrypted = "";
  for (let i = 1; i < buf.length; i++) {
    decrypted += String.fromCharCode(buf[i] ^ tk.charCodeAt((i - 1) % tk.length) ^ ((s + i - 1) & 255));
  }
  const m = decrypted.match(/https?:\/\/[^\x22\x27<>\s]+\.m3u8[^\x22\x27<>\s]*/);
  return m ? m[0] : null;
}

async function extractM3u8(embedUrl) {
  const html = await fetchText(embedUrl, {
    headers: { Referer: "https://tim-streams.com/" },
    timeoutMs: 10000,
  });

  const decoded = decodeObfuscatedScript(html);
  if (decoded) {
    const direct = decoded.match(/https?:\/\/[^\x22\x27<>\s]+\.m3u8[^\x22\x27<>\s]*/);
    if (direct) return direct[0];
    const loadMatch = decoded.match(/loadStreamUrl\s*\(\s*["']([^"']+)["']/);
    if (loadMatch) return fetchDecryptedToken(loadMatch[1], embedUrl);
    return null;
  }

  const tu = metaContent(html, "tu");
  const tk = metaContent(html, "tk");
  const tokenUrl = tu || (tk ? `${TICKET_BASE}/p/${tk}` : "");
  return tokenUrl ? fetchDecryptedToken(tokenUrl, embedUrl) : null;
}

export async function resolve(source, match) {
  let embedUrl = typeof source.url === "string" && /^https?:\/\//i.test(source.url) ? source.url : "";
  if (!embedUrl) {
    const decoded = hexDecode(source.id);
    if (/^https?:\/\//i.test(decoded)) embedUrl = decoded;
  }
  if (!embedUrl) return [];

  const channel = channelLabel(source.channelName || source.name);
  const rowTitle = (match && match.title) || "Live Event";
  const streams = [];

  try {
    const m3u8Url = await extractM3u8(embedUrl);
    if (m3u8Url) {
      const referer = new URL(embedUrl).origin + "/";
      streams.push({
        name: "TimStreams",
        title: channel ? `(${channel}) ${rowTitle}` : `TimStreams ${rowTitle}`,
        url: m3u8Url,
        behaviorHints: {
          notWebReady: true,
          proxyHeaders: {
            request: {
              "User-Agent": UA,
              Referer: referer,
              Origin: referer.replace(/\/$/, ""),
            },
          },
        },
      });
    }
  } catch {
    // Extraction failed; return the web fallback only.
  }

  streams.push({
    name: "TimStreams",
    title: `TimStreams (${channel || "Stream"}) (Web)`,
    externalUrl: embedUrl,
  });
  return streams;
}
