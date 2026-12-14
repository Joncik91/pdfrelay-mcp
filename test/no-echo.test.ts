// Spec check B2: generated inputs; no outside text may reach a result.
import { afterAll, beforeAll, expect, test } from "vitest";
import { mkdtempSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { renderPdf } from "../src/render.js";

const CODES = ("invalid_request invalid_json missing_api_key invalid_api_key revoked_api_key expired_api_key not_configured " +
  "quota_exceeded insufficient_scope render_timeout payload_too_large url_blocked rate_limited playground_busy " +
  "render_failed navigation_failed render_busy key_store_unavailable playground_render_busy").split(" ");
const hint = (c: string) =>
  c.endsWith("_api_key") ? " Check PDFRELAY_API_KEY."
  : c === "quota_exceeded" ? " Monthly quota reached; plans at https://www.pdf-relay.com/pricing."
  : ["rate_limited", "render_busy", "key_store_unavailable"].includes(c) ? " Try again shortly."
  : c === "url_blocked" ? " The URL must be public." : "";

const FIXED = new Set<string>([
  "Provide exactly one of html or url.",
  "PDFRELAY_API_KEY is not set. Get a free key at https://www.pdf-relay.com/login and add it to your MCP client config.",
  "PDFRELAY_BASE_URL is not a valid http or https URL.",
  "PDFRELAY_OUTPUT_DIR must be an absolute path.",
  "Could not create the output folder.",
  "Could not reach PDFRelay.",
  "PDFRelay did not answer in time.",
  "The PDF is over this server's size limit; nothing was saved.",
  "PDFRelay returned something that is not a PDF; nothing was saved.",
  "A file with the generated name already exists; nothing was overwritten.",
  "Could not write the PDF to the output folder.",
  "Unexpected error; nothing was saved.",
]);
for (let status = 100; status <= 599; status++) {
  FIXED.add(`PDFRelay error ${status}.`);
  FIXED.add(`PDFRelay answered with a redirect (${status}); it was not followed.`);
  for (const c of CODES) FIXED.add(`PDFRelay error ${status} (${c}).${hint(c)}`);
}

let seed = 20261214;
const rnd = () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const pick = (s: string) => s[Math.floor(rnd() * s.length)]!;
const PLAIN = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
const META = PLAIN + ".*+?^$()[]{}|\\\"'/-_";
const token = () => {
  const set = rnd() < 0.5 ? META : PLAIN;
  return "MK" + Array.from({ length: 16 }, () => pick(set)).join("");
};

let server: Server;
let base: string;
let reply: { status: number; headers: Record<string, string>; body: string };
beforeAll(async () => {
  server = createServer((req, res) => {
    req.resume();
    req.on("end", () => { res.writeHead(reply.status, reply.headers); res.end(reply.body); });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  base = `http://127.0.0.1:${(server.address() as any).port}`;
});
afterAll(async () => { server.closeAllConnections(); await new Promise((done) => server.close(done)); });

test("B2 400 generated cases never echo the key or outside text", async () => {
  const out = mkdtempSync(join(tmpdir(), "n-"));
  for (let n = 0; n < 400; n++) {
    const key = token();
    const marker = n % 4 === 0 ? key : token();
    const branch = Math.floor(rnd() * 5) + 1;
    const errorReply = () => {
      const r = rnd();
      const code = r < 0.34 ? CODES[Math.floor(rnd() * CODES.length)]! : r < 0.67 ? "junk " + token() : marker;
      reply = {
        status: 400 + Math.floor(rnd() * 200),
        headers: { "content-type": "application/json", "x-note": marker },
        body: JSON.stringify({ error: { code, message: marker } }),
      };
    };
    let args: { html?: string; url?: string } = { html: "x" };
    let fetchImpl: any;
    if (branch === 1) errorReply();
    else if (branch === 2) reply = { status: 200, headers: { "content-type": "application/pdf" }, body: marker };
    else if (branch === 3) fetchImpl = () => Promise.reject(new Error(marker, { cause: new Error(marker) }));
    else if (branch === 4) fetchImpl = () => { throw new TypeError(marker); };
    else { errorReply(); args = rnd() < 0.5 ? { html: marker } : { url: marker }; }

    const result = await renderPdf(args, {
      env: { PDFRELAY_API_KEY: key, PDFRELAY_BASE_URL: base, PDFRELAY_OUTPUT_DIR: out },
      ...(fetchImpl ? { fetch: fetchImpl } : {}),
    });
    const where = `case ${n} branch ${branch}`;
    expect(result.isError, where).toBe(true);
    expect(FIXED.has(result.content[0]!.text), `${where}: ${result.content[0]!.text}`).toBe(true);
    const all = JSON.stringify(result);
    for (const secret of [marker, key]) {
      expect(all.includes(secret), where).toBe(false);
      expect(all.includes(JSON.stringify(secret).slice(1, -1)), where).toBe(false);
    }
  }
}, 60000);
