import { randomBytes } from "node:crypto";
import { promises as fs } from "node:fs";
import { tmpdir as osTmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { VERSION } from "./version.js";

const TEXTS = {
  E_INPUT: "Provide exactly one of html or url.",
  E_KEY:
    "PDFRELAY_API_KEY is not set. Get a free key at https://www.pdf-relay.com/login and add it to your MCP client config.",
  E_BASE: "PDFRELAY_BASE_URL is not a valid http or https URL.",
  E_DIR: "PDFRELAY_OUTPUT_DIR must be an absolute path.",
  E_MKDIR: "Could not create the output folder.",
  E_EXISTS: "A file with the generated name already exists; nothing was overwritten.",
  E_WRITE: "Could not write the PDF to the output folder.",
  E_NET: "Could not reach PDFRelay.",
  E_TIMEOUT: "PDFRelay did not answer in time.",
  E_SIZE: "The PDF is over this server's size limit; nothing was saved.",
  E_NOTPDF: "PDFRelay returned something that is not a PDF; nothing was saved.",
  E_OTHER: "Unexpected error; nothing was saved.",
};

const API_CODES = new Set([
  "invalid_request",
  "invalid_json",
  "missing_api_key",
  "invalid_api_key",
  "revoked_api_key",
  "expired_api_key",
  "not_configured",
  "quota_exceeded",
  "insufficient_scope",
  "render_timeout",
  "payload_too_large",
  "url_blocked",
  "rate_limited",
  "playground_busy",
  "render_failed",
  "navigation_failed",
  "render_busy",
  "key_store_unavailable",
  "playground_render_busy",
]);

function apiHint(code: string): string {
  if (code.endsWith("_api_key")) return " Check PDFRELAY_API_KEY.";
  if (code === "quota_exceeded") return " Monthly quota reached; plans at https://www.pdf-relay.com/pricing.";
  if (["rate_limited", "render_busy", "key_store_unavailable"].includes(code)) return " Try again shortly.";
  if (code === "url_blocked") return " The URL must be public.";
  return "";
}

const DEFAULT_MAX_BYTES = 25 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 90_000;

const tmpFolders = new Map<string, Promise<string>>();

// Read the response body, counting bytes and stopping past maxBytes.
// Returns null if the body went over the cap; throws on read errors.
async function readBodyCapped(
  res: Response,
  maxBytes: number,
): Promise<Buffer | null> {
  const chunks: Buffer[] = [];
  let total = 0;
  let over = false;
  try {
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      total += chunk.byteLength;
      if (total > maxBytes) {
        over = true;
        break;
      }
      chunks.push(Buffer.from(chunk));
    }
  } finally {
    if (over) {
      try {
        await res.body?.cancel();
      } catch {
        // ignore
      }
    }
  }
  if (over) return null;
  return Buffer.concat(chunks);
}

function err(text: string) {
  return { isError: true, content: [{ type: "text" as const, text }] };
}

function isTimeout(e: unknown): boolean {
  const anyE = e as { name?: unknown; code?: unknown } | null;
  if (typeof anyE !== "object" || anyE === null) return false;
  return anyE.name === "TimeoutError" || anyE.name === "AbortError" || anyE.code === 20;
}

export async function renderPdf(
  args: { html?: string; url?: string },
  deps?: {
    env?: Record<string, string | undefined>;
    fetch?: typeof globalThis.fetch;
    now?: () => Date;
    randomHex?: () => string;
    tmpdir?: string;
    timeoutMs?: number;
    maxBytes?: number;
    open?: typeof fs.open;
  },
): Promise<{
  isError?: boolean;
  content: Array<{ type: "text"; text: string }>;
  structuredContent?: { path: string; bytes: number };
}> {
  try {
    const env = deps?.env ?? process.env;
    const doFetch = deps?.fetch ?? globalThis.fetch;
    const now = deps?.now ?? (() => new Date());
    const randomHex = deps?.randomHex ?? (() => randomBytes(4).toString("hex"));
    const tmp = deps?.tmpdir ?? osTmpdir();
    const timeoutMs = deps?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const maxBytes = deps?.maxBytes ?? DEFAULT_MAX_BYTES;
    const open = deps?.open ?? fs.open;

    // 1. Input rule.
    const hasHtml = typeof args.html === "string" && args.html !== "";
    const hasUrl = typeof args.url === "string" && args.url !== "";
    if (hasHtml === hasUrl) return err(TEXTS.E_INPUT);
    const payload = hasHtml ? { html: args.html } : { url: args.url };

    // 2. Environment, read per call.
    const rawKey = env.PDFRELAY_API_KEY;
    const key = typeof rawKey === "string" ? rawKey.trim() : "";
    if (key === "") return err(TEXTS.E_KEY);

    let origin = "https://www.pdf-relay.com";
    const rawBase = env.PDFRELAY_BASE_URL;
    const base = typeof rawBase === "string" && rawBase.trim() !== "" ? rawBase : undefined;
    if (base !== undefined) {
      let parsed: URL;
      try {
        parsed = new URL(base);
      } catch {
        return err(TEXTS.E_BASE);
      }
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return err(TEXTS.E_BASE);
      origin = parsed.origin;
    }

    // 3. Output folder, before any request.
    const rawDir = env.PDFRELAY_OUTPUT_DIR;
    let folder: string;
    if (typeof rawDir === "string" && rawDir.trim() !== "") {
      if (!isAbsolute(rawDir)) return err(TEXTS.E_DIR);
      try {
        await fs.mkdir(rawDir, { recursive: true });
      } catch {
        return err(TEXTS.E_MKDIR);
      }
      folder = rawDir;
    } else {
      let cached = tmpFolders.get(tmp);
      if (cached === undefined) {
        cached = fs.mkdtemp(join(tmp, "pdfrelay-"));
        cached.catch(() => {
          if (tmpFolders.get(tmp) === cached) tmpFolders.delete(tmp);
        });
        tmpFolders.set(tmp, cached);
      }
      try {
        folder = await cached;
      } catch {
        return err(TEXTS.E_MKDIR);
      }
    }

    // 4. Request.
    const stamp = now().toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
    const path = join(folder, `pdfrelay-${stamp}-${randomHex()}.pdf`);

    let res: Response;
    try {
      res = await doFetch(origin + "/api/v1/pdf", {
        method: "POST",
        headers: {
          authorization: "Bearer " + key,
          "content-type": "application/json",
          accept: "application/pdf",
          "user-agent": "pdfrelay-mcp/" + VERSION,
        },
        body: JSON.stringify(payload),
        redirect: "manual",
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      return err(isTimeout(e) ? TEXTS.E_TIMEOUT : TEXTS.E_NET);
    }

    if (res.status >= 300 && res.status < 400) {
      try {
        await res.body?.cancel();
      } catch {
        // ignore
      }
      return err(`PDFRelay answered with a redirect (${res.status}); it was not followed.`);
    }

    if (!res.ok) {
      let code: string | undefined;
      try {
        const bytes = await readBodyCapped(res, maxBytes);
        if (bytes === null) {
          code = undefined;
        } else {
          const parsed = JSON.parse(bytes.toString("utf8")) as {
            error?: { code?: unknown };
          };
          if (typeof parsed?.error?.code === "string") code = parsed.error.code;
        }
      } catch (e) {
        if (isTimeout(e)) return err(TEXTS.E_TIMEOUT);
        code = undefined;
      }
      if (code !== undefined && API_CODES.has(code)) {
        return err(`PDFRelay error ${res.status} (${code}).${apiHint(code)}`);
      }
      return err(`PDFRelay error ${res.status}.`);
    }

    // 5. Read the whole body, count bytes, then check it is a PDF.
    let bytes: Buffer;
    try {
      const body = await readBodyCapped(res, maxBytes);
      if (body === null) return err(TEXTS.E_SIZE);
      bytes = body;
    } catch (e) {
      return err(isTimeout(e) ? TEXTS.E_TIMEOUT : TEXTS.E_NET);
    }

    if (!bytes.subarray(0, 5).equals(Buffer.from("%PDF-"))) return err(TEXTS.E_NOTPDF);

    let handle: fs.FileHandle;
    try {
      handle = await open(path, "wx");
    } catch (e) {
      if (typeof e === "object" && e !== null && (e as { code?: string }).code === "EEXIST") {
        return err(TEXTS.E_EXISTS);
      }
      return err(TEXTS.E_WRITE);
    }

    try {
      await handle.writeFile(bytes);
      await handle.close();
    } catch {
      try {
        await handle.close();
      } catch {
        // ignore
      }
      try {
        await fs.unlink(path);
      } catch {
        // ignore
      }
      return err(TEXTS.E_WRITE);
    }

    const text = `Saved the PDF to ${path} (${bytes.byteLength} bytes).`;
    return {
      content: [{ type: "text", text }],
      structuredContent: { path, bytes: bytes.byteLength },
    };
  } catch {
    return err(TEXTS.E_OTHER);
  }
}
