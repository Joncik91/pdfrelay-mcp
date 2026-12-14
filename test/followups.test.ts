// Spec stubs N2 and N3. Expected values come from the spec text.
import { afterEach, beforeEach, expect, test } from "vitest";
import { mkdirSync, mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { renderPdf } from "../src/render.js";
// @ts-ignore plain JS helper
import { startStandIn } from "./stand-in.mjs";

const open: any[] = [];
let root: string;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), "f-")); });
afterEach(async () => { while (open.length) await open.pop().close(); });
const standIn = async (mode: any) => { const s = await startStandIn(mode); open.push(s); return s; };
const call = (base: string, more: Record<string, unknown> = {}) =>
  renderPdf({ html: "x" }, { env: { PDFRELAY_API_KEY: "stand-in-key", PDFRELAY_BASE_URL: base }, tmpdir: root, ...more });

test("N2 overlapping first calls share one default folder", async () => {
  const s = await standIn({ mode: "ok" });
  const results: any[] = await Promise.all([call(s.url), call(s.url), call(s.url)]);
  const folders = results.map((r) => dirname(r.structuredContent.path));
  expect(new Set(folders).size).toBe(1);
  expect(readdirSync(root)).toHaveLength(1);
});

test("N2 a failed folder creation is not remembered", async () => {
  const s = await standIn({ mode: "ok" });
  const later = join(root, "later");
  const first: any = await call(s.url, { tmpdir: later });
  expect(first.content[0].text).toBe("Could not create the output folder.");
  mkdirSync(later);
  const second: any = await call(s.url, { tmpdir: later });
  expect(second.isError).toBeUndefined();
});

test("N3 a stalled error body times out", async () => {
  const s = await standIn({ mode: "stall", status: 500 });
  const result: any = await call(s.url, { timeoutMs: 200 });
  expect(result).toEqual({ isError: true, content: [{ type: "text", text: "PDFRelay did not answer in time." }] });
});

test("N3 an error body over the cap is not parsed", async () => {
  const body = JSON.stringify({ error: { code: "quota_exceeded" }, pad: "x".repeat(5000) });
  const s = await standIn({ mode: "error", status: 402, raw: body });
  const result: any = await call(s.url, { maxBytes: 1024 });
  expect(result).toEqual({ isError: true, content: [{ type: "text", text: "PDFRelay error 402." }] });
});

test("N3 every allowlisted code reaches the message", async () => {
  const codes = ("invalid_request invalid_json missing_api_key invalid_api_key revoked_api_key expired_api_key not_configured " +
    "quota_exceeded insufficient_scope render_timeout payload_too_large url_blocked rate_limited playground_busy " +
    "render_failed navigation_failed render_busy key_store_unavailable playground_render_busy").split(" ");
  expect(codes).toHaveLength(19);
  for (const code of codes) {
    const s = await standIn({ mode: "error", status: 400, code });
    const result: any = await call(s.url);
    expect(result.content[0].text.startsWith(`PDFRelay error 400 (${code}).`), code).toBe(true);
  }
});
