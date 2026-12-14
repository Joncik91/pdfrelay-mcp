// Stand-in for the PDFRelay render API (spec SC2). Not shipped. S1: mode "ok" only.
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const PDF = readFileSync(new URL("./fixtures/tiny.pdf", import.meta.url));

function sendError(res, status, code) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify({ error: { code, message: code } }));
}

function respond(req, body, res) {
  if (req.headers.authorization !== "Bearer stand-in-key") return sendError(res, 401, "invalid_api_key");
  let data;
  try { data = JSON.parse(body); } catch { return sendError(res, 400, "invalid_request"); }
  const given = ["html", "url"].filter((k) => typeof data?.[k] === "string" && data[k] !== "");
  if (given.length !== 1) return sendError(res, 400, "invalid_request");
  res.writeHead(200, { "content-type": "application/pdf" });
  res.end(PDF);
}

export function startStandIn(mode = { mode: "ok" }, { port = 0, log } = {}) {
  if (mode.mode !== "ok") throw new Error("unknown stand-in mode");
  const requests = [];
  const server = createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf8");
      requests.push({ method: req.method, path: req.url, headers: req.headers, body });
      res.on("finish", () => log?.(`stand-in ${req.method} ${req.url} ${res.statusCode}`));
      respond(req, body, res);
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
  const [port, mode = "ok"] = process.argv.slice(2);
  await startStandIn({ mode }, { port: Number(port), log: (line) => console.log(line) });
}
