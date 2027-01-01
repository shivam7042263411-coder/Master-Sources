import { UA, fetchJson, fetchText } from "../http.js";
import { normalizeCategory } from "../model.js";
import { parseWallClock } from "../time.js";

export const id = "cdnlive";
export const name = "CDNLiveTV";

const CHANNEL_URLS = [
  "https://api.cdnlivetv.is/api/v1/channels/?user=cdnlivetv&plan=free",
  "https://api.cdnlivetv.tv/api/v1/channels/?user=cdnlivetv&plan=free",
];
const EVENT_URLS = [
  "https://api.cdnlivetv.is/api/v1/events/sports/?user=streamsports99&plan=vip",
  "https://api.cdnlivetv.tv/api/v1/events/sports/?user=cdnlivetv&plan=free",
];

const SPORT_MAP = {
  Soccer: "football",
  Football: "football",
  Basketball: "basketball",
  NBA: "basketball",
  NCAA: "basketball",
  NCAAW: "basketball",
  NFL: "american_football",
  Baseball: "baseball",
  MLB: "baseball",
  Hockey: "hockey",
  NHL: "hockey",
  Tennis: "tennis",
  Golf: "golf",
  Motorsport: "motorsport",
  UFC: "mma",
  WWE: "mma",
  MMA: "mma",
  Cricket: "cricket",
  Darts: "darts",
  Rugby: "rugby",
};

const decodedCache = new Map(); // playerUrl -> { url, expiresAt }
const DECODE_TTL_MS = 30 * 60 * 1000;

// Only keep channels for the two supported sports (cricket and F1).
function channelCategory(title) {
  if (/cricket|willow|star sports|sports ?18|sony ten|ten sports/i.test(title)) return "cricket";
  if (/\bf1\b|formula\s*1|grand prix/i.test(title)) return "motorsport";
  return "";
}

async function firstJson(urls) {
  let lastErr;
  for (const url of urls) {
    try {
      return await fetchJson(url, { timeoutMs: 12000 });
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr || new Error("cdnlive: no host answered");
}

export async function getMatches() {
  const out = [];
  const results = await Promise.allSettled([firstJson(CHANNEL_URLS), firstJson(EVENT_URLS)]);
  const [channelsRes, eventsRes] = results;

  if (channelsRes.status === "fulfilled") {
    const list = (channelsRes.value && channelsRes.value.channels) || [];
    const seen = new Set();
    for (const c of list) {
      if (!c || !c.name || c.status !== "online") continue;
      if (typeof c.url !== "string" || !/^https?:\/\//i.test(c.url)) continue;
      const title = String(c.name).trim();
      const category = channelCategory(title);
      if (!title || !category || seen.has(title)) continue;
      seen.add(title);
      out.push({
        source: id,
        sourceId: c.url,
        title,
        category,
        league: c.code ? String(c.code).toUpperCase() : "",
        start: 0,
        status: "live",
        sources: [{ source: id, id: "ch:" + c.url, playerUrl: c.url, channelName: title, type: "channel" }],
      });
    }
  }

  if (eventsRes.status === "fulfilled") {
    const data = (eventsRes.value && eventsRes.value["cdn-live-tv"]) || {};
    for (const [sportKey, events] of Object.entries(data)) {
      if (!Array.isArray(events)) continue;
      const category = SPORT_MAP[sportKey] || normalizeCategory(sportKey);
      if (category !== "cricket" && category !== "motorsport") continue;
      for (const item of events) {
        if (!item || !Array.isArray(item.channels) || !item.channels.length) continue;
        const title =
          (typeof item.name === "string" && item.name.trim()) ||
          (item.homeTeam && item.awayTeam ? `${item.homeTeam} vs ${item.awayTeam}` : "") ||
          (typeof item.event === "string" && item.event.trim());
        if (!title) continue;
        const gameId = String(
          item.gameID || title.toLowerCase().replace(/[^a-z0-9-]/g, "-")
        );
        const start = item.start ? parseWallClock(item.start, "UTC") : 0;
        const isLive = item.status === "live" || item.status === "in";
        const sources = item.channels
          .filter((ch) => ch && typeof ch.url === "string" && /^https?:\/\//i.test(ch.url))
          .map((ch, idx) => ({
            source: id,
            id: "ch:" + ch.url,
            playerUrl: ch.url,
            channelName: ch.channel_name || `CDNLive Stream ${idx + 1}`,
            type: "channel",
            _event: gameId,
          }));
        if (!sources.length) continue;
        out.push({
          source: id,
          sourceId: gameId,
          title,
          category,
          league: item.tournament || "",
          start,
          status: isLive ? "live" : "upcoming",
          sources,
        });
      }
    }
  }

  if (!out.length && results.every((r) => r.status === "rejected")) {
    throw results[0].reason;
  }
  return out;
}

function decodeBase64(str) {
  const b64 = str.replace(/-/g, "+").replace(/_/g, "/");
  return atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4));
}

/** Extract the direct m3u8 URL from a CDNLive player page. */
export function decodePlayerHtml(html) {
  // 1. Decoder function with base64 string variables, e.g. var url = dec('aHR0') + dec('cDov');
  const fnMatch = html.match(/function\s+([A-Za-z0-9_$]+)\s*\(\s*[A-Za-z0-9_$]+\s*\)\s*\{[^}]*?\batob\b/);
  if (fnMatch) {
    const fn = fnMatch[1];
    const callRe = new RegExp(fn + "\\s*\\(\\s*([A-Za-z0-9_$]+)\\s*\\)", "g");
    const stmt =
      html.match(new RegExp("var\\s+[A-Za-z0-9_$]+\\s*=\\s*[^;]*" + fn + "\\s*\\([^;]*;")) ||
      html.match(new RegExp("var\\s+[A-Za-z0-9_$]+\\s*=\\s*[^;]*" + fn + "\\s*\\([^;]*$", "m"));
    const scope = stmt ? stmt[0] : html;
    let url = "";
    let m;
    while ((m = callRe.exec(scope))) {
      const lit = html.match(new RegExp("var\\s+" + m[1] + "\\s*=\\s*['\"]([^'\"]+)['\"]"));
      if (lit) {
        try {
          url += decodeBase64(lit[1]);
        } catch {}
      }
    }
    if (/^https?:\/\//i.test(url)) return url;
  }

  // 2. Direct atob concatenation, e.g. var X = atob("...") + atob("...")
  const concatMatch = html.match(/var\s+[A-Za-z0-9_$]+\s*=\s*(atob\([^;]+;)/);
  if (concatMatch) {
    let url = "";
    const partsRe = /atob\s*\(\s*["']([^"']+)["']\s*\)/g;
    let p;
    while ((p = partsRe.exec(concatMatch[1]))) {
      try {
        url += decodeBase64(p[1]);
      } catch {}
    }
    if (/^https?:\/\//i.test(url)) return url;
  }

  // 3. Plain .m3u8 URL in the page.
  const plain = html.match(/https?:\/\/[^\s"'<>]+\.m3u8[^\s"'<>]*/i);
  return plain ? plain[0] : "";
}

async function decodePlayer(playerUrl) {
  const cached = decodedCache.get(playerUrl);
  if (cached && cached.expiresAt > Date.now()) return cached.url;

  const urls = [playerUrl];
  if (/cdnlivetv\.tv\//i.test(playerUrl)) urls.push(playerUrl.replace(/cdnlivetv\.tv/i, "cdnlivetv.is"));
  if (/cdnlivetv\.is\//i.test(playerUrl)) urls.push(playerUrl.replace(/cdnlivetv\.is/i, "cdnlivetv.tv"));

  let m3u8 = "";
  for (const url of urls) {
    try {
      const origin = new URL(url).origin;
      const html = await fetchText(url, {
        headers: { Referer: origin + "/", Origin: origin },
        timeoutMs: 8000,
      });
      m3u8 = decodePlayerHtml(html);
      if (m3u8) break;
    } catch {}
  }
  if (m3u8) decodedCache.set(playerUrl, { url: m3u8, expiresAt: Date.now() + DECODE_TTL_MS });
  return m3u8;
}

export async function resolve(source, match) {
  const playerUrl =
    typeof source.playerUrl === "string"
      ? source.playerUrl
      : typeof source.id === "string" && source.id.startsWith("ch:")
        ? source.id.slice(3)
        : "";
  if (!playerUrl) return [];

  const label = source.channelName || (match && match.title) || "Live Channel";
  const streams = [];
  const m3u8 = await decodePlayer(playerUrl);
  if (m3u8) {
    streams.push({
      name: "CDNLiveTV",
      title: `CDNLiveTV (${label})`,
      url: m3u8,
      behaviorHints: {
        notWebReady: true,
        proxyHeaders: {
          request: {
            "User-Agent": UA,
            Referer: "https://cdnlivetv.is/",
            Origin: "https://cdnlivetv.is",
          },
        },
      },
    });
  }
  streams.push({
    name: "CDNLiveTV",
    title: `CDNLiveTV (${label}) (Web)`,
    externalUrl: playerUrl,
  });
  return streams;
}
