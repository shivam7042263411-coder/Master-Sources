// Wall-clock -> epoch ms for a named IANA zone, solved with Intl offsets.
// Runs on Node and Cloudflare Workers with no dependencies.

const fmtCache = new Map();

function formatter(tz) {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    });
    fmtCache.set(tz, f);
  }
  return f;
}

function partsAt(ms, tz) {
  const p = {};
  for (const part of formatter(tz).formatToParts(new Date(ms))) p[part.type] = part.value;
  return {
    y: Number(p.year),
    mo: Number(p.month),
    d: Number(p.day),
    h: Number(p.hour) % 24,
    mi: Number(p.minute),
    s: Number(p.second),
  };
}

// Offset of tz at instant ms (wall clock minus UTC).
function zoneOffset(ms, tz) {
  const q = partsAt(ms, tz);
  return Date.UTC(q.y, q.mo - 1, q.d, q.h, q.mi, q.s) - Math.floor(ms / 1000) * 1000;
}

function zonedToEpoch(y, mo, d, h, mi, s, tz) {
  const target = Date.UTC(y, mo - 1, d, h, mi, s);
  if (!tz || tz === "UTC") return target;
  try {
    let guess = target;
    for (let i = 0; i < 3; i++) guess = target - zoneOffset(guess, tz);
    const q = partsAt(guess, tz);
    if (q.y === y && q.mo === mo && q.d === d && q.h === h && q.mi === mi) return guess;
    return target - zoneOffset(target, tz);
  } catch {
    return target;
  }
}

/**
 * Parse a date/time value into epoch milliseconds.
 * Strings without an explicit zone are read as wall-clock time in `timeZone`.
 * Returns 0 when the value cannot be parsed.
 */
export function parseWallClock(value, timeZone = "UTC") {
  if (value == null) return 0;
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value <= 0) return 0;
    return value > 1e11 ? value : value * 1000;
  }
  const str = String(value).trim();
  if (!str) return 0;
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/i.test(str)) {
    const t = Date.parse(str);
    return Number.isFinite(t) ? t : 0;
  }
  const m = str.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/);
  if (m) {
    return zonedToEpoch(Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4] || 0), Number(m[5] || 0), Number(m[6] || 0), timeZone);
  }
  const t = Date.parse(str);
  return Number.isFinite(t) ? t : 0;
}
