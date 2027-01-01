import { UA, fetchJson, fetchText } from "../http.js";
import { normalizeCategory } from "../model.js";

export const id = "sportsbite";
export const name = "SportsBite";

const API_URL = "https://sportsbite.org/api/forestgump/matches";
const HEADERS = {
  "User-Agent": UA,
  Referer: "https://sportsbite.org/",
  Origin: "https://sportsbite.org",
  Accept: "application/json",
};

export async function getMatches() {
  const data = await fetchJson(API_URL, { headers: HEADERS, timeoutMs: 6000 });
  if (!data || !Array.isArray(data.days)) throw new Error("sportsbite: unexpected payload");

  const now = Date.now();
  const out = [];
  for (const day of data.days) {
    for (const ev of (day && day.events) || []) {
      if (!ev || typeof ev.title !== "string" || !ev.title.trim()) continue;

      const sources = [];
      for (const st of ev.streams || []) {
        if (!st || st.source !== "selfhost" || typeof st.manifest_url !== "string") continue;
        // Only clean self-hosted feeds; steganography streams are dropped upstream.
        const idMatch = st.manifest_url.match(/\/selfhost\/embed\/([^?#]+)/);
        if (!idMatch) continue;
        sources.push({
          source: id,
          id: idMatch[1],
          channelName: st.name || st.label || "",
          embedUrl: st.manifest_url,
          resolution: st.quality || "",
          language: st.language || "",
        });
      }
      if (!sources.length) continue;

      const rawDate = ev.start_time || ev.starts_at || day.date;
      let start = 0;
      if (typeof rawDate === "number") start = rawDate > 1e11 ? rawDate : rawDate * 1000;
      else if (rawDate) start = Date.parse(rawDate) || 0;

      out.push({
        source: id,
        sourceId: sources[0].id,
        title: ev.title.trim(),
        category: normalizeCategory(ev.sport || "football"),
        start,
        status: start && start > now ? "upcoming" : "live",
        sources,
      });
    }
  }
  return out;
}

export async function resolve(source, match) {
  const embedUrl = typeof source.embedUrl === "string" ? source.embedUrl : "";
  const slugMatch = embedUrl.match(/\/selfhost\/embed\/([^?#]+)/);
  if (!slugMatch) return [];
  const channelSlug = slugMatch[1];
  const streams = [];

  try {
    const html = await fetchText(embedUrl, {
      headers: { Referer: "https://sportsbite.org/", Origin: "https://sportsbite.org" },
      timeoutMs: 8000,
    });
    const atobMatch =
      html.match(/source\s*=\s*window\.atob\(["']([^"']+)["']\)/i) ||
      html.match(/atob\(["']([^"']+)["']\)/i);

    let slug = channelSlug;
    if (atobMatch && atobMatch[1]) {
      try {
        const decoded = atob(atobMatch[1]);
        slug = decoded.replace(/^\/+/, "").replace(/^selfhost\/(?:play|embed)\//, "") || slug;
      } catch {}
    }
    const variantUrl = `https://sportsbite.org/selfhost/cdn/${slug}.m3u8?cdn=1`;
    const titlePart = source.channelName ? ` - ${source.channelName}` : "";
    const langPart = source.language ? ` [${String(source.language).toUpperCase()}]` : "";
    streams.push({
      name: "SportsBite",
      title: `SportsBite${langPart}${titlePart} (${(match && match.title) || channelSlug})`,
      url: variantUrl,
      behaviorHints: {
        notWebReady: true,
        proxyHeaders: {
          request: {
            "User-Agent": UA,
            Referer: embedUrl,
            Origin: "https://sportsbite.org",
          },
        },
      },
    });
  } catch {
    // Embed fetch failed; fall through to the browser-openable embed below.
  }

  if (!streams.length) {
    streams.push({
      name: "SportsBite",
      title: `SportsBite (Web) (${(match && match.title) || channelSlug})`,
      externalUrl: embedUrl,
    });
  }
  return streams;
}
