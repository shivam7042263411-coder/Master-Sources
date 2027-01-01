import { fetchJson } from "../http.js";
import { normalizeCategory } from "../model.js";

export const id = "streamic";
export const name = "Streamic";

const API_URL = "https://streamic.st/api/J.php";

export async function getMatches() {
  const data = await fetchJson(API_URL, { timeoutMs: 6000 });
  if (!Array.isArray(data)) throw new Error("streamic: unexpected payload");

  const now = Date.now();
  return data
    .filter((s) => s && s.id && typeof s.title === "string" && s.title.trim())
    .map((s) => {
      const sourceId = String(s.id);
      const startMs = Number(s.startTime) > 0 ? Number(s.startTime) * 1000 : 0;
      return {
        source: id,
        sourceId,
        title: s.title.trim(),
        category: normalizeCategory(s.category),
        league: s.league || "",
        start: startMs,
        status: startMs && startMs <= now && now - startMs <= 4 * 60 * 60 * 1000 ? "live" : "upcoming",
        sources: [{ source: id, id: sourceId, _embeds: Array.isArray(s._embeds) ? s._embeds : [] }],
      };
    });
}

export async function resolve(source) {
  const streams = [];
  for (const group of source._embeds || []) {
    const lang = group && group.language ? String(group.language) : "Unknown";
    for (const e of (group && group.embeds) || []) {
      if (!e || typeof e.embed !== "string" || !/^https?:\/\//i.test(e.embed)) continue;
      const url = e.embed.endsWith("=") ? e.embed + source.id : e.embed;
      const label = e.label ? ` (${e.label})` : "";
      streams.push({
        name: "Streamic",
        title: `${lang}${label}`.trim(),
        externalUrl: url,
      });
    }
  }
  return streams;
}
