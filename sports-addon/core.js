import { MANIFEST } from "./manifest.js";
import { CATEGORY_LABELS } from "./model.js";
import { findMatch, getMatches, resolveMatchStreams } from "./aggregate.js";
import { renderPoster } from "./poster.js";

export { MANIFEST };

const JSON_HEADERS = { "content-type": "application/json; charset=utf-8" };
const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "*",
  "access-control-allow-methods": "GET, OPTIONS",
};

function json(value, { status = 200, cache = 0 } = {}) {
  return new Response(JSON.stringify(value), {
    status,
    headers: {
      ...JSON_HEADERS,
      ...CORS,
      ...(cache ? { "cache-control": `public, max-age=${cache}` } : {}),
    },
  });
}

function posterUrl(origin, id) {
  return `${origin}/poster/${encodeURIComponent(id)}.png`;
}

function formatStart(start) {
  if (!start) return "";
  try {
    return new Date(start).toISOString().replace("T", " ").slice(0, 16) + " UTC";
  } catch {
    return "";
  }
}

const LANGUAGE_LABELS = { hi: "हिंदी", en: "English" };

function describeMatch(match) {
  const when = formatStart(match.start);
  const bits = [];
  if (match.status === "live") bits.push("LIVE");
  else if (match.status === "vod") bits.push("HIGHLIGHTS");
  else if (when) bits.push(when);
  if (match.language && LANGUAGE_LABELS[match.language]) bits.push(LANGUAGE_LABELS[match.language]);
  if (match.league) bits.push(match.league);
  bits.push(`${(match.sources || []).length} source(s)`);
  return bits.join(" • ");
}

function artwork(match, origin) {
  return /^https?:\/\//i.test(match.poster || "") ? match.poster : posterUrl(origin, match.id);
}

function toCatalogMeta(match, origin) {
  const label = CATEGORY_LABELS[match.category] || CATEGORY_LABELS.other;
  const poster = artwork(match, origin);
  return {
    id: match.id,
    type: "tv",
    name: match.title,
    poster,
    posterShape: "landscape",
    background: poster,
    logo: poster,
    description: describeMatch(match),
    releaseInfo: match.status === "live" ? "LIVE" : formatStart(match.start),
    genres: [label],
  };
}

function toMeta(match, origin) {
  const label = CATEGORY_LABELS[match.category] || CATEGORY_LABELS.other;
  const poster = artwork(match, origin);
  const when = formatStart(match.start);
  return {
    id: match.id,
    type: "tv",
    name: match.title,
    poster,
    posterShape: "landscape",
    background: poster,
    logo: poster,
    description: describeMatch(match),
    releaseInfo: match.status === "live" ? "LIVE" : when,
    genres: [label],
    videos: [
      {
        id: match.id,
        title: match.title,
        released: match.start ? new Date(match.start).toISOString() : new Date().toISOString(),
        overview: describeMatch(match),
      },
    ],
    behaviorHints: { defaultVideoId: match.id },
  };
}

function filterMatches(matches, catalogId, search, genre) {
  let list = matches;
  if (catalogId === "sports_live") list = list.filter((m) => m.status === "live");
  else if (catalogId === "sports_upcoming") list = list.filter((m) => m.status === "upcoming");
  else if (catalogId === "sports_cricket_highlights") list = list.filter((m) => m.category === "cricket" && m.status === "vod");
  else if (catalogId === "sports_f1") list = list.filter((m) => m.category === "motorsport");
  else if (catalogId === "hindi_tv") list = list.filter((m) => (m.sources || []).some((s) => s.source === "hinditv"));
  else if (catalogId.startsWith("sports_")) {
    const category = catalogId.slice("sports_".length);
    list = list.filter((m) => m.category === category);
  }
  const g = String(genre || "").trim().toLowerCase();
  if (g) {
    list = list.filter(
      (m) => (CATEGORY_LABELS[m.category] || "").toLowerCase() === g || m.category === g
    );
  }
  const q = String(search || "").trim().toLowerCase();
  if (q) {
    list = list.filter((m) => {
      const hay = [m.title, m.league, m.team1 && m.team1.name, m.team2 && m.team2.name]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return hay.includes(q);
    });
  }
  return list.slice(0, 3000);
}

async function catalogResponse(url, origin, extraPath) {
  const [catalogId, ...rest] = extraPath.split("/");
  let search = url.searchParams.get("search") || "";
  let genre = url.searchParams.get("genre") || "";
  for (const segment of rest) {
    for (const token of segment.split("&")) {
      if (token.startsWith("search=")) search = token.slice("search=".length);
      else if (token.startsWith("genre=")) genre = token.slice("genre=".length);
    }
  }
  try {
    search = decodeURIComponent(search);
  } catch {}
  try {
    genre = decodeURIComponent(genre);
  } catch {}
  const matches = await getMatches();
  return json(
    { metas: filterMatches(matches, catalogId || "sports_live", search, genre).map((m) => toCatalogMeta(m, origin)) },
    { cache: 30 }
  );
}

async function metaResponse(id, origin) {
  const match = await findMatch(id);
  if (!match) return json({ meta: null });
  return json({ meta: toMeta(match, origin) }, { cache: 30 });
}

async function streamResponse(id) {
  const match = await findMatch(id);
  if (!match) return json({ streams: [] });
  const streams = await resolveMatchStreams(match);
  return json({ streams });
}

async function posterResponse(id) {
  let match = null;
  try {
    match = await findMatch(id);
  } catch {}
  const png = await renderPoster(
    match
      ? {
          title: match.title,
          category: match.category,
          status: match.status,
          start: match.start,
          league: match.league,
        }
      : { title: "Sports", category: "other" }
  );
  return new Response(png, {
    headers: {
      ...CORS,
      "content-type": "image/png",
      "cache-control": "public, max-age=300",
    },
  });
}

export async function handleRequest(request) {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  try {
    const url = new URL(request.url);
    const path = url.pathname;
    if (path === "/manifest.json") return json(MANIFEST, { cache: 300 });
    if (path === "/" || path === "/health") return json({ ok: true, addon: MANIFEST.name });

    let m = /^\/catalog\/([^/]+)\/(.+)\.json$/.exec(path);
    if (m) {
      if (decodeURIComponent(m[1]) !== "tv") return json({ metas: [] });
      return catalogResponse(url, url.origin, decodeURIComponent(m[2]));
    }

    m = /^\/meta\/([^/]+)\/(.+)\.json$/.exec(path);
    if (m) {
      if (decodeURIComponent(m[1]) !== "tv") return json({ meta: null });
      const id = decodeURIComponent(m[2]).split("/")[0];
      return metaResponse(id, url.origin);
    }

    m = /^\/stream\/([^/]+)\/(.+)\.json$/.exec(path);
    if (m) {
      if (decodeURIComponent(m[1]) !== "tv") return json({ streams: [] });
      const id = decodeURIComponent(m[2]).split("/")[0];
      return streamResponse(id);
    }

    m = /^\/poster\/(.+)\.png$/.exec(path);
    if (m) return posterResponse(decodeURIComponent(m[1]));

    return json({ error: "not found" }, { status: 404 });
  } catch (e) {
    console.error("sports addon error:", e);
    return json({ error: "internal" }, { status: 500 });
  }
}
