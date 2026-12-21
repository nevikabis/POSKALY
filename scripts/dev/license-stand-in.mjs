/**
 * A license server for development: `pnpm dev:license`, then in .env
 * `LICENSE_SERVER_URL=http://127.0.0.1:4100/api/license/activate`.
 *
 * Answers the way the real one does — `{ ok: true }` for a well-formed
 * purchase code, a refusal with a `code` for a bad one — so the installer,
 * `pnpm create-admin` and the tests exercise every branch of
 * `lib/install/license.ts` without touching Envato. The first eight hex
 * digits of the code pick the verdict:
 *
 *   00000000-…  not_found      (no such purchase)
 *   11111111-…  domain_taken   (already active elsewhere)
 *   22222222-…  an outage      (HTML error page, no verdict)
 *   33333333-…  wrong_item     (a purchase of another item)
 *   anything else well-formed  ok
 *
 * Every request names an Envato item (`item`). `LICENSE_STAND_IN_ITEMS`
 * (comma-separated ids) is the server's allow-list; unset, any numeric id is
 * sold. Anything else answers `unknown_item`. Like the real server, a code
 * is bound per item: the first public domain to take a code for an item
 * keeps it (for as long as the stand-in runs), another domain is refused,
 * and the same code stays free for each other item.
 */

import { createServer } from "node:http";

const PORT = Number(process.env.LICENSE_STAND_IN_PORT || 4100);
const PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ITEMS = (process.env.LICENSE_STAND_IN_ITEMS || "")
  .split(",")
  .map((item) => item.trim())
  .filter(Boolean);
/** "<item>:<code>" → the public domain that took it. */
const bindings = new Map();

function isSold(item) {
  return /^\d{1,12}$/.test(item) && (ITEMS.length === 0 || ITEMS.includes(item));
}

function isPrivateHost(hostname) {
  const host = String(hostname || "").toLowerCase();
  return (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host === "::1" ||
    /^(127|10)\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host)
  );
}

const server = createServer((request, response) => {
  if (request.method !== "POST") {
    response.writeHead(405, { allow: "POST" }).end();
    return;
  }
  let raw = "";
  request.on("data", (chunk) => {
    raw += chunk;
  });
  request.on("end", () => {
    let body = {};
    try {
      body = JSON.parse(raw || "{}");
    } catch {
      body = {};
    }
    const code = String(body.purchaseCode ?? "").trim();
    const domain = String(body.domain ?? "");
    const item = String(body.item ?? "").trim();
    const answer = (status, payload, type = "application/json") => {
      response.writeHead(status, { "content-type": type });
      response.end(typeof payload === "string" ? payload : JSON.stringify(payload));
      console.log(`${new Date().toISOString()} ${status} ${item || "(no item)"} ${code || "(no code)"} ${domain}`);
    };

    if (!isSold(item)) {
      return answer(400, {
        ok: false,
        code: "unknown_item",
        message: `This license server does not sell item ${item || "(none)"}.`,
      });
    }

    if (!PATTERN.test(code)) {
      return answer(400, { ok: false, code: "invalid_code", message: "That is not a purchase code." });
    }
    if (code.startsWith("00000000")) {
      return answer(404, { ok: false, code: "not_found", message: "No purchase was found for this code." });
    }
    if (code.startsWith("11111111")) {
      return answer(409, {
        ok: false,
        code: "domain_taken",
        message: `This purchase code is already active on another domain. One purchase covers one live domain.`,
      });
    }
    if (code.startsWith("22222222")) {
      return answer(502, "<html><body>Bad gateway</body></html>", "text/html");
    }
    if (code.startsWith("33333333")) {
      return answer(403, { ok: false, code: "wrong_item", message: "This purchase code is for another item." });
    }
    const bound = !isPrivateHost(domain);
    if (bound) {
      const key = `${item}:${code.toLowerCase()}`;
      const holder = bindings.get(key);
      if (holder && holder !== domain) {
        return answer(409, {
          ok: false,
          code: "domain_taken",
          message: "This purchase code is already active on another domain. One purchase covers one live domain.",
        });
      }
      bindings.set(key, domain);
    }
    return answer(200, { ok: true, domain, item, bound });
  });
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(
    `License stand-in listening on http://127.0.0.1:${PORT} — set LICENSE_SERVER_URL=http://127.0.0.1:${PORT}/api/license/activate`,
  );
});
