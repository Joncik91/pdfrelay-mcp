// Stand-in for the PDFRelay render API (spec SC2). Not shipped.
// Only mode "ok" checks the key and body; every other mode answers as scripted.
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const PDF = readFileSync(new URL("./fixtures/tiny.pdf", import.meta.url));

function sendError(res, status, code) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify({ error: { code, message: code } }));
}

const MODES = ["ok", "error", "redirect", "body", "big", "hang", "stall"];

function respond(mode, req, body, res) {
  if (mode.mode === "error") {
    if (mode.raw !== undefined) {
      res.writeHead(mode.status, { "content-type": "text/html", ...mode.headers });
      return res.end(mode.raw);
    }
    res.writeHead(mode.status, { "content-type": "application/json", ...mode.headers });
    return res.end(JSON.stringify({ error: { code: mode.code, message: mode.message ?? mode.code } }));
  }
  if (mode.mode === "redirect") {
    res.writeHead(mode.status ?? 308, { location: mode.location });
    return res.end();
  }
  if (mode.mode === "body") {
    res.writeHead(200, { "content-type": mode.contentType ?? "application/pdf" });
    return res.end(mode.body);
  }
  if (mode.mode === "big") {
    const all = Buffer.concat([Buffer.from("%PDF-"), Buffer.alloc(mode.bytes - 5, 0x20)]);
    res.writeHead(200, { "content-type": "application/pdf" });
    const third = Math.ceil(all.length / 3);
    res.write(all.subarray(0, third));
    res.write(all.subarray(third, 2 * third));
    return res.end(all.subarray(2 * third));
  }
  if (mode.mode === "hang") return undefined;
  if (mode.mode === "stall") {
    res.writeHead(mode.status ?? 200, { "content-type": "application/pdf" });
    return res.flushHeaders();
  }
  if (req.headers.authorization !== "Bearer stand-in-key") return sendError(res, 401, "invalid_api_key");
  let data;
  try { data = JSON.parse(body); } catch { return sendError(res, 400, "invalid_request"); }
  const given = ["html", "url"].filter((k) => typeof data?.[k] === "string" && data[k] !== "");
  if (given.length !== 1) return sendError(res, 400, "invalid_request");
  res.writeHead(200, { "content-type": "application/pdf" });
  res.end(PDF);
}

export function startStandIn(mode = { mode: "ok" }, { port = 0, log } = {}) {
  if (!MODES.includes(mode.mode)) throw new Error("unknown stand-in mode");
  const requests = [];
  const server = createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf8");
      requests.push({ method: req.method, path: req.url, headers: req.headers, body });
      res.on("finish", () => log?.(`stand-in ${req.method} ${req.url} ${res.statusCode}`));
      respond(mode, req, body, res);
    });
  });
  return new Promise((resolve) => {
    server.listen(port, "127.0.0.1", () => {
      resolve({
        url: `http://127.0.0.1:${server.address().port}`,
        requests,
        close: () => new Promise((done) => { server.closeAllConnections(); server.close(done); }),
      });
    });
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  // CLI: stand-in.mjs <port> [ok | hang | stall | error <status> <code>]
  const [port, name = "ok", status, code] = process.argv.slice(2);
  await startStandIn({ mode: name, status: Number(status), code }, { port: Number(port), log: (line) => console.log(line) });
}
