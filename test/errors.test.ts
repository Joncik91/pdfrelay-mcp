// Spec checks B1 and B3-B7. Expected texts are quoted from the spec (SC3 and its hints).
import { afterEach, beforeEach, expect, test } from "vitest";
import { mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { renderPdf } from "../src/render.js";
// @ts-ignore plain JS helper
import { startStandIn } from "./stand-in.mjs";

const E_NET = "Could not reach PDFRelay.";
const E_TIMEOUT = "PDFRelay did not answer in time.";
const E_SIZE = "The PDF is over this server's size limit; nothing was saved.";
const E_NOTPDF = "PDFRelay returned something that is not a PDF; nothing was saved.";

const open: any[] = [];
let out: string;
beforeEach(() => { out = mkdtempSync(join(tmpdir(), "e-")); });
afterEach(async () => { while (open.length) await open.pop().close(); });

const standIn = async (mode: any) => { const s = await startStandIn(mode); open.push(s); return s; };
const call = (base: string, more: Record<string, unknown> = {}) =>
  renderPdf({ html: "x" }, { env: { PDFRELAY_API_KEY: "stand-in-key", PDFRELAY_BASE_URL: base, PDFRELAY_OUTPUT_DIR: out }, ...more });
const failed = (r: any, text: string) => {
  expect(r).toEqual({ isError: true, content: [{ type: "text", text }] });
  expect(readdirSync(out)).toEqual([]);
};

test("B1 API errors give a fixed sentence from status and allowlisted code only", async () => {
  const cases: Array<[object, string]> = [
    [{ status: 401, code: "invalid_api_key" }, "PDFRelay error 401 (invalid_api_key). Check PDFRELAY_API_KEY."],
    [{ status: 402, code: "quota_exceeded" }, "PDFRelay error 402 (quota_exceeded). Monthly quota reached; plans at https://www.pdf-relay.com/pricing."],
    [{ status: 429, code: "rate_limited" }, "PDFRelay error 429 (rate_limited). Try again shortly."],
    [{ status: 422, code: "url_blocked" }, "PDFRelay error 422 (url_blocked). The URL must be public."],
    [{ status: 400, code: "invalid_request" }, "PDFRelay error 400 (invalid_request)."],
    [{ status: 500, raw: "<html>oops</html>" }, "PDFRelay error 500."],
    [{ status: 418, code: "Hello World" }, "PDFRelay error 418."],
  ];
  for (const [mode, text] of cases) {
    const s = await standIn({ mode: "error", message: "API SAYS SOMETHING", ...mode });
    failed(await call(s.url), text);
  }
});

test("B3 does not follow a redirect", async () => {
  const second = await standIn({ mode: "ok" });
  const first = await standIn({ mode: "redirect", status: 308, location: `${second.url}/api/v1/pdf` });
  failed(await call(first.url), "PDFRelay answered with a redirect (308); it was not followed.");
  expect(second.requests).toHaveLength(0);
});

test("B4 caps the size while reading", async () => {
  const s = await standIn({ mode: "big", bytes: 1025 });
  failed(await call(s.url, { maxBytes: 1024 }), E_SIZE);
});

test("B5 refuses a 200 that is not a PDF", async () => {
  const s = await standIn({ mode: "body", contentType: "application/pdf", body: "<html>" });
  failed(await call(s.url), E_NOTPDF);
});

test("B6 gives up on a server that hangs or stalls", async () => {
  for (const mode of ["hang", "stall"]) {
    const s = await standIn({ mode });
    const started = Date.now();
    failed(await call(s.url, { timeoutMs: 200 }), E_TIMEOUT);
    expect(Date.now() - started).toBeLessThan(2000);
  }
}, 8000);

test("B7 reports a refused connection without details", async () => {
  const s = await startStandIn({ mode: "ok" });
  await s.close();
  failed(await call(s.url), E_NET);
});

test("B2 an unforeseen throw gives the catch-all sentence, without its text", async () => {
  const s = await standIn({ mode: "ok" });
  const randomHex = () => { throw new Error("MKsecret-in-an-exception"); };
  failed(await call(s.url, { randomHex }), "Unexpected error; nothing was saved.");
});
