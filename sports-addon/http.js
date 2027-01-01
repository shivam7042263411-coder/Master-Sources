// Fetch helper shared by the scrapers. One timeout, no retries, no proxy fleet.

export const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/127.0.0.0 Safari/537.36";

export async function fetchWithTimeout(url, { headers = {}, timeoutMs = 10000, ...init } = {}) {
  const res = await fetch(url, {
    ...init,
    headers: { "User-Agent": UA, ...headers },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return res;
}

export async function fetchJson(url, opts) {
  const res = await fetchWithTimeout(url, opts);
  return res.json();
}

export async function fetchText(url, opts) {
  const res = await fetchWithTimeout(url, opts);
  return res.text();
}

export function bytesToHex(bytes) {
  let out = "";
  for (const b of bytes) out += b.toString(16).padStart(2, "0");
  return out;
}

export function hexToBytes(hex) {
  const str = String(hex || "");
  if (str.length % 2) return null;
  const out = new Uint8Array(str.length / 2);
  for (let i = 0; i < out.length; i++) {
    const byte = parseInt(str.slice(i * 2, i * 2 + 2), 16);
    if (Number.isNaN(byte)) return null;
    out[i] = byte;
  }
  return out;
}
