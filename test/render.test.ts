// Spec checks A2-A9. Expected values are quoted from the spec, not from the code.
import { afterAll, beforeAll, beforeEach, expect, test } from "vitest";
import { existsSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { open } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { renderPdf } from "../src/render.js";
// @ts-ignore plain JS helper
import { startStandIn } from "./stand-in.mjs";

const TINY = readFileSync(new URL("./fixtures/tiny.pdf", import.meta.url));
const E_INPUT = "Provide exactly one of html or url.";
const E_KEY = "PDFRELAY_API_KEY is not set. Get a free key at https://www.pdf-relay.com/login and add it to your MCP client config.";
const E_BASE = "PDFRELAY_BASE_URL is not a valid http or https URL.";
const E_DIR = "PDFRELAY_OUTPUT_DIR must be an absolute path.";
const E_MKDIR = "Could not create the output folder.";
const E_EXISTS = "A file with the generated name already exists; nothing was overwritten.";
const E_WRITE = "Could not write the PDF to the output folder.";
const NAME = "pdfrelay-20261214-090807-a1b2c3d4.pdf";

let standIn: any;
let tmp: string;
beforeAll(async () => { standIn = await startStandIn({ mode: "ok" }); });
afterAll(async () => { await standIn.close(); });
beforeEach(() => { standIn.requests.length = 0; tmp = mkdtempSync(join(tmpdir(), "t-")); });

const env = (extra: Record<string, string> = {}) => ({
  PDFRELAY_API_KEY: "stand-in-key",
  PDFRELAY_BASE_URL: standIn.url as string,
  ...extra,
});
const deps = (e: Record<string, string> = env(), more: Record<string, unknown> = {}) => ({
  env: e,
  now: () => new Date("2026-12-14T09:08:07Z"),
  randomHex: () => "a1b2c3d4",
  tmpdir: tmp,
  ...more,
});
const stub = () => {
  const urls: string[] = [];
  const fetch = async (input: any) => {
    urls.push(String(input));
    return new Response(TINY, { status: 200, headers: { "content-type": "application/pdf" } });
  };
  return { urls, fetch };
};
const failed = (r: any, text: string) => {
  expect(r.isError).toBe(true);
  expect(r.content).toEqual([{ type: "text", text }]);
};
const saved = (r: any): string => {
  expect(r.isError).toBeFalsy();
  const path = r.structuredContent.path as string;
  expect(r.structuredContent).toEqual({ path, bytes: TINY.length });
  expect(r.content).toEqual([{ type: "text", text: `Saved the PDF to ${path} (${TINY.length} bytes).` }]);
  return path;
};

test("A2 saves the PDF under a new temp folder and sends the documented request", async () => {
  const path = saved(await renderPdf({ html: "<h1>Hi</h1>" }, deps()));
  expect(basename(path)).toBe(NAME);
  expect(dirname(dirname(path))).toBe(tmp);
  expect(basename(dirname(path)).startsWith("pdfrelay-")).toBe(true);
  expect(readFileSync(path).equals(TINY)).toBe(true);
  expect(standIn.requests).toHaveLength(1);
  const [req] = standIn.requests;
  expect([req.method, req.path, req.body]).toEqual(["POST", "/api/v1/pdf", '{"html":"<h1>Hi</h1>"}']);
  expect(req.headers).toMatchObject({
    authorization: "Bearer stand-in-key",
    "content-type": "application/json",
    accept: "application/pdf",
    "user-agent": "pdfrelay-mcp/0.1.0",
  });
});

test("A3 sends only url, also when html is empty", async () => {
  const r1 = await renderPdf({ url: "https://example.com/a" }, deps(env(), { randomHex: () => "00000001" }));
  const r2 = await renderPdf({ html: "", url: "https://example.com/a" }, deps(env(), { randomHex: () => "00000002" }));
  saved(r1);
  saved(r2);
  expect(standIn.requests.map((r: any) => r.body)).toEqual([
    '{"url":"https://example.com/a"}',
    '{"url":"https://example.com/a"}',
  ]);
});

test("A4 refuses anything but exactly one of html or url, without a request", async () => {
  for (const args of [{}, { html: "x", url: "https://e.com" }, { html: "" }, { html: "", url: "" }]) {
    failed(await renderPdf(args, deps()), E_INPUT);
  }
  expect(standIn.requests).toHaveLength(0);
});

test("A5 treats a blank key as unset and trims a padded one", async () => {
  const base = { PDFRELAY_BASE_URL: standIn.url as string };
  for (const e of [base, { ...base, PDFRELAY_API_KEY: "" }, { ...base, PDFRELAY_API_KEY: "   " }]) {
    failed(await renderPdf({ html: "x" }, deps(e)), E_KEY);
  }
  expect(standIn.requests).toHaveLength(0);
  saved(await renderPdf({ html: "x" }, deps(env({ PDFRELAY_API_KEY: " stand-in-key " }))));
  expect(standIn.requests[0].headers.authorization).toBe("Bearer stand-in-key");
});

test("A6 output folder setting: empty, nested, relative, not creatable", async () => {
  const dflt = saved(await renderPdf({ html: "x" }, deps(env({ PDFRELAY_OUTPUT_DIR: "" }))));
  expect(dirname(dirname(dflt))).toBe(tmp);

  const nested = join(tmp, "new", "sub");
  const inNested = saved(await renderPdf({ html: "x" }, deps(env({ PDFRELAY_OUTPUT_DIR: nested }))));
  expect(inNested).toBe(join(nested, NAME));
  expect(statSync(inNested).size).toBe(TINY.length);

  standIn.requests.length = 0;
  failed(await renderPdf({ html: "x" }, deps(env({ PDFRELAY_OUTPUT_DIR: "out" }))), E_DIR);
  writeFileSync(join(tmp, "f.txt"), "x");
  failed(await renderPdf({ html: "x" }, deps(env({ PDFRELAY_OUTPUT_DIR: join(tmp, "f.txt", "sub") }))), E_MKDIR);
  expect(standIn.requests).toHaveLength(0);
});

test("A7 base URL: empty is production, bad values are refused, trailing slash is harmless", async () => {
  const run = async (base: string) => {
    const s = stub();
    const r = await renderPdf({ html: "x" }, deps(env({ PDFRELAY_BASE_URL: base, PDFRELAY_OUTPUT_DIR: mkdtempSync(join(tmp, "o-")) }), { fetch: s.fetch }));
    return { r, urls: s.urls };
  };
  const empty = await run("");
  saved(empty.r);
  expect(empty.urls).toEqual(["https://www.pdf-relay.com/api/v1/pdf"]);
  for (const bad of ["not a url", "ftp://x.test"]) {
    const got = await run(bad);
    failed(got.r, E_BASE);
    expect(got.urls).toEqual([]);
  }
  const slash = await run("http://127.0.0.1:4555/");
  saved(slash.r);
  expect(slash.urls).toEqual(["http://127.0.0.1:4555/api/v1/pdf"]);
});

test("A8 never overwrites an existing file", async () => {
  const d = deps();
  const path = saved(await renderPdf({ html: "x" }, d));
  writeFileSync(path, "OLD");
  failed(await renderPdf({ html: "x" }, d), E_EXISTS);
  expect(readFileSync(path, "utf8")).toBe("OLD");
});

test("A9 removes the partial file when the write fails", async () => {
  let target = "";
  const failingOpen = async (path: string, flags: string) => {
    const handle = await open(path, flags);
    target = path;
    const real = handle.writeFile.bind(handle);
    handle.writeFile = async (data: any) => {
      await real(data.subarray(0, 10));
      throw Object.assign(new Error("no space"), { code: "ENOSPC" });
    };
    return handle;
  };
  failed(await renderPdf({ html: "x" }, deps(env(), { open: failingOpen })), E_WRITE);
  expect(basename(target)).toBe(NAME);
  expect(existsSync(target)).toBe(false);
  expect(readdirSync(dirname(target))).toEqual([]);
});
