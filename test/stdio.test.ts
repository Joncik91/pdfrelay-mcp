// Spec check A1. The server is compiled into node_modules/.cache (same compiler settings as
// `npm run build`) because the builder's box may not write dist/ into the clone.
import { afterAll, beforeAll, expect, test } from "vitest";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const root = fileURLToPath(new URL("..", import.meta.url));
const out = join(root, "node_modules", ".cache", "pdfrelay-test");
const DESCRIPTION =
  "Turn HTML or a public web page URL into a PDF with PDFRelay (pdf-relay.com) and save it as a new local file. " +
  "Returns the file path. Uses your PDFRelay API key and your plan's monthly document quota. " +
  "The HTML is rendered on PDFRelay's servers, so put CSS inline and use absolute https URLs for images and fonts.";
let child: ChildProcess | undefined;

beforeAll(() => {
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, "package.json"), '{"type":"module"}');
  execFileSync(process.execPath, [join(root, "node_modules", "typescript", "bin", "tsc"), "-p", "tsconfig.json", "--outDir", out], { cwd: root, stdio: "pipe" });
});
afterAll(() => { child?.kill(); });

test("A1 lists one render_pdf tool over stdio and keeps stdout clean", async () => {
  child = spawn(process.execPath, [join(out, "index.js")], { env: { PATH: process.env.PATH, HOME: process.env.HOME } });
  const lines: any[] = [];
  let buf = "";
  let stderr = "";
  child.stderr!.on("data", (d) => { stderr += d; });
  child.stdout!.on("data", (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      lines.push(JSON.parse(buf.slice(0, i)));
      buf = buf.slice(i + 1);
    }
  });
  const send = (m: object) => child!.stdin!.write(JSON.stringify(m) + "\n");
  const reply = async (id: number) => {
    await expect.poll(() => lines.find((l) => l.id === id), { timeout: 10000 }).toBeTruthy();
    return lines.find((l) => l.id === id).result;
  };

  send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "t", version: "0" } } });
  const init = await reply(1);
  expect(init.serverInfo).toEqual({ name: "pdfrelay", version: "0.1.0" });
  send({ jsonrpc: "2.0", method: "notifications/initialized" });
  send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
  const { tools } = await reply(2);

  expect(tools.map((t: any) => t.name)).toEqual(["render_pdf"]);
  const [tool] = tools;
  expect(Object.keys(tool.inputSchema.properties).sort()).toEqual(["html", "url"]);
  expect(Object.keys(tool.outputSchema.properties).sort()).toEqual(["bytes", "path"]);
  expect(tool.annotations).toEqual({ readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true });
  expect(tool.description).toBe(DESCRIPTION);
  expect(tool.description).not.toMatch(/\bread\b|\beach\b|\bevery\b/i);
  expect(lines.every((l) => l.jsonrpc === "2.0")).toBe(true);
  expect(stderr).toBe("pdfrelay-mcp 0.1.0 ready\n");
});
