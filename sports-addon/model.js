// Match model: normalize scraper rows, merge the same fixture across scrapers,
// and derive the stable meta id Nuvio/Stremio use to look the match back up.

export const CATEGORY_LABELS = {
  football: "Football",
  basketball: "Basketball",
  cricket: "Cricket",
  american_football: "American Football",
  baseball: "Baseball",
  hockey: "Hockey",
  motorsport: "Motorsport",
  tennis: "Tennis",
  mma: "MMA",
  golf: "Golf",
  rugby: "Rugby",
  darts: "Darts",
  networks: "Live TV",
  sports: "Sports",
  news: "News",
  movies: "Movies",
  entertainment: "Entertainment",
  music: "Music",
  kids: "Kids",
  documentary: "Documentary",
  religious: "Religious",
  lifestyle: "Lifestyle",
  business: "Business",
  education: "Education",
  culture: "Culture",
  general: "General",
  other: "Other Sports",
};

const LIVE_BEFORE_MS = 15 * 60 * 1000;
const LIVE_AFTER_MS = 4 * 60 * 60 * 1000;
const STALE_LIVE_MS = 12 * 60 * 60 * 1000;
const UPCOMING_WINDOW_MS = 48 * 60 * 60 * 1000;

export function slugify(input) {
  return String(input || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function nameSlug(input) {
  return slugify(input) || encodeURIComponent(String(input || "").trim().toLowerCase());
}

export function normalizeCategory(input) {
  if (!input) return "other";
  const raw = typeof input === "object" ? input.name || input.title || "" : String(input);
  const lower = raw.toLowerCase().trim();
  if (Object.prototype.hasOwnProperty.call(CATEGORY_LABELS, lower)) return lower;
  const words = lower.split(/[^a-z0-9]+/).filter(Boolean);
  const hasCricketCode = words.some((w) => /^(?:t20i?s?|odis?)$/.test(w) || /^(?:ipl|bbl|psl|cpl)(?:\d{2,4})?$/.test(w));
  const c = lower.replace(/[^a-z0-9]/g, "");
  if (c.includes("americanfootball") || c.includes("nfl") || c.includes("afl") || c.includes("gridiron")) return "american_football";
  if (c.includes("soccer") || c.includes("football") || c.includes("premierleague") || c.includes("laliga") || c.includes("bundesliga") || c.includes("seriea") || c.includes("ligue1") || c.includes("uefa") || c.includes("championsleague") || c.includes("europaleague")) return "football";
  if (c.includes("mixedmartialart") || c.includes("martialart")) return "mma";
  if (c.includes("fight") || c.includes("mma") || c.includes("boxing") || c.includes("wrestling") || c.includes("ufc") || c.includes("wwe") || c.includes("aew") || c.includes("bellator")) return "mma";
  if (c.includes("formula1") || c.includes("motogp") || c.includes("moto") || c.includes("motor") || c.includes("racing") || c.includes("nascar") || c.includes("indycar") || c.includes("f1")) return "motorsport";
  if (c.includes("basketball") || c.includes("nba") || c.includes("wnba") || c.includes("euroleague") || c.includes("fiba")) return "basketball";
  if (c.includes("golf") || c.includes("pga") || c.includes("rydercup")) return "golf";
  if (c.includes("rugby") || c.includes("sixnations") || c.includes("nrl")) return "rugby";
  if (c.includes("cricket") || hasCricketCode) return "cricket";
  if (c.includes("tennis") || c.includes("atp") || c.includes("wta") || c.includes("wimbledon") || c.includes("usopen") || c.includes("australianopen")) return "tennis";
  if (c.includes("hockey") || c.includes("nhl") || c.includes("khl")) return "hockey";
  if (c.includes("baseball") || c.includes("mlb") || c.includes("npb") || c.includes("kbo")) return "baseball";
  if (c.includes("darts") || c.includes("pdc")) return "darts";
  return "other";
}

const EMOJI_RE = /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{1F1E6}-\u{1F1FF}\u{E0020}-\u{E007F}\u{FE0F}\u{200D}]/gu;

export function cleanTeam(name) {
  return String(name || "").replace(EMOJI_RE, "").replace(/\s+/g, " ").trim();
}

/** Split "A vs B" / "A - B" titles into two team names, or [null, null]. */
export function splitTeams(title) {
  const text = String(title || "").trim();
  if (!text) return [null, null];
  const segments = text.split(/\s+[-\u2013\u2014]\s+/).map((s) => s.trim()).filter(Boolean);
  const candidates = [segments[segments.length - 1] || text, text];
  for (const candidate of candidates) {
    const m = candidate.match(/^(.+?)\s+(?:vs\.?|v)\s+(.+)$/i);
    if (m) {
      const a = cleanTeam(m[1]);
      const b = cleanTeam(m[2]);
      if (a && b) return [a, b];
    }
  }
  if (segments.length === 2) {
    const a = cleanTeam(segments[0]);
    const b = cleanTeam(segments[1]);
    if (a && b) return [a, b];
  }
  return [null, null];
}

export function b64urlEncode(str) {
  return btoa(str).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function b64urlDecode(str) {
  let s = String(str).replace(/-/g, "+").replace(/_/g, "/");
  while (s.length % 4) s += "=";
  return atob(s);
}

export function matchIdFromKey(key) {
  return "sports_" + b64urlEncode(key);
}

export function keyFromMatchId(id) {
  const raw = String(id || "");
  if (!raw.startsWith("sports_")) return "";
  try {
    return b64urlDecode(raw.slice("sports_".length));
  } catch {
    return "";
  }
}

function teamObj(team) {
  if (!team) return null;
  if (typeof team === "string") {
    const name = cleanTeam(team);
    return name ? { name, logo: "" } : null;
  }
  if (typeof team !== "object") return null;
  const name = cleanTeam(team.name || team.title || "");
  if (!name) return null;
  const logo = typeof team.logo === "string" && /^https?:\/\//i.test(team.logo) ? team.logo : "";
  return { name, logo };
}

function cleanTitle(title) {
  return String(title || "").replace(/\s+/g, " ").trim();
}

export function normalizeRawMatch(raw) {
  if (!raw || typeof raw !== "object") return null;
  const source = String(raw.source || "").trim();
  const sourceId = raw.sourceId != null ? String(raw.sourceId) : "";
  const title = cleanTitle(raw.title);
  if (!source || !sourceId || !title) return null;

  const sources = Array.isArray(raw.sources) && raw.sources.length
    ? raw.sources
        .filter((s) => s && typeof s === "object")
        .map((s) => ({ ...s, source: String(s.source || source), id: String(s.id ?? sourceId) }))
        .filter((s) => s.id)
    : [{ source, id: sourceId }];

  let team1 = teamObj(raw.team1);
  let team2 = teamObj(raw.team2);
  if (!team1 || !team2) {
    const [a, b] = splitTeams(title);
    if (a && b) {
      team1 = team1 || { name: a, logo: "" };
      team2 = team2 || { name: b, logo: "" };
    }
  }

  const startNum = Number(raw.start);
  const start = Number.isFinite(startNum) && startNum > 0 ? startNum : 0;
  const status =
    raw.status === "live" || raw.status === "upcoming" || raw.status === "vod" ? raw.status : "";

  return {
    source,
    sourceId,
    title,
    category: normalizeCategory(raw.category),
    league: raw.league ? String(raw.league) : "",
    start,
    status,
    language: typeof raw.language === "string" ? raw.language : "",
    team1,
    team2,
    poster: typeof raw.poster === "string" ? raw.poster : "",
    logo: typeof raw.logo === "string" ? raw.logo : "",
    sources,
  };
}

export function buildMergeKey(m) {
  const a = m.team1 && m.team1.name ? nameSlug(m.team1.name) : "";
  const b = m.team2 && m.team2.name ? nameSlug(m.team2.name) : "";
  const teams = a && b ? [a, b].sort().join("~") : "";
  const base = teams ? "t:" + teams : "n:" + nameSlug(m.title);
  const day = m.start ? new Date(m.start).toISOString().slice(0, 10) : "";
  return base + "|" + day;
}

function mergeInto(cur, next) {
  if (!cur.start && next.start) cur.start = next.start;
  if (!cur.league && next.league) cur.league = next.league;
  if (cur.category === "other" && next.category !== "other") cur.category = next.category;
  if (!cur.language && next.language) cur.language = next.language;
  if (!cur.poster && next.poster) cur.poster = next.poster;
  if (!cur.logo && next.logo) cur.logo = next.logo;
  for (const key of ["team1", "team2"]) {
    if ((!cur[key] || !cur[key].name) && next[key] && next[key].name) cur[key] = next[key];
    else if (cur[key] && !cur[key].logo && next[key] && next[key].logo) cur[key] = { ...cur[key], logo: next[key].logo };
  }
  if (next.status === "live") cur.status = "live";
  for (const s of next.sources) {
    if (!cur.sources.some((x) => x.source === s.source && x.id === s.id)) cur.sources.push(s);
  }
}

function inWindow(m, now) {
  // On-demand highlights stay in the catalog regardless of publish date.
  if (m.status === "vod") return true;
  if (m.status !== "live" && m.start && now >= m.start - LIVE_BEFORE_MS && now <= m.start + LIVE_AFTER_MS) {
    m.status = "live";
  }
  if (m.status !== "live") m.status = "upcoming";
  if (m.status === "upcoming" && m.start) {
    if (m.start < now - LIVE_AFTER_MS || m.start > now + UPCOMING_WINDOW_MS) return false;
  }
  if (m.status === "live" && m.start && m.start < now - STALE_LIVE_MS) return false;
  return true;
}

export function mergeMatches(rawList, nowMs = Date.now()) {
  const grouped = new Map();
  for (const raw of Array.isArray(rawList) ? rawList : []) {
    const m = normalizeRawMatch(raw);
    if (!m || !inWindow(m, nowMs)) continue;
    const key = buildMergeKey(m);
    m.mergeKey = key;
    const cur = grouped.get(key);
    if (cur) mergeInto(cur, m);
    else grouped.set(key, m);
  }
  const out = [...grouped.values()].map((m) => {
    m.id = matchIdFromKey(m.mergeKey);
    delete m.mergeKey;
    return m;
  });
  const rank = (m) => (m.status === "live" ? 0 : m.status === "upcoming" ? 1 : 2);
  out.sort(
    (a, b) =>
      rank(a) - rank(b) ||
      (a.status === "vod" ? (b.start || 0) - (a.start || 0) : (a.start || Infinity) - (b.start || Infinity)) ||
      a.title.localeCompare(b.title)
  );
  return out;
}
