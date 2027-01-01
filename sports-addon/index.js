/**
 * Node entry point for the sports addon.
 *
 *   node sports-addon/index.js
 *   PORT=7077 node sports-addon/index.js
 */

import http from "node:http";
import { pathToFileURL } from "node:url";
import { handleRequest, MANIFEST } from "./core.js";

export function createServer() {
  return http.createServer(async (incoming, outgoing) => {
    const origin = "http://" + (incoming.headers.host || "localhost");
    const response = await handleRequest(
      new Request(origin + incoming.url, { method: incoming.method, headers: incoming.headers })
    );
    outgoing.writeHead(response.status, Object.fromEntries(response.headers));
    outgoing.end(Buffer.from(await response.arrayBuffer()));
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT) || 7077;
  createServer().listen(port, () => {
    console.log(MANIFEST.name + " on http://localhost:" + port + "/manifest.json");
  });
}

export { MANIFEST } from "./core.js";
export { handleRequest } from "./core.js";
