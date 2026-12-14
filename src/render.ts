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
  E_OTHER: "Unexpected error; nothing was saved.",
};

const DEFAULT_MAX_BYTES = 25 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 90_000;

const tmpFolders = new Map<string, string>();

function err(text: string) {
  return { isError: true, content: [{ type: "text" as const, text }] };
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
        try {
          cached = await fs.mkdtemp(join(tmp, "pdfrelay-"));
        } catch {
          return err(TEXTS.E_MKDIR);
        }
        tmpFolders.set(tmp, cached);
      }
      folder = cached;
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
    } catch {
      return err(TEXTS.E_OTHER);
    }
    if (!res.ok) return err(TEXTS.E_OTHER);

    // 5. Read the body, then write the file.
    let bytes: Buffer;
    try {
      const chunks: Buffer[] = [];
      let total = 0;
      for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
        total += chunk.byteLength;
        if (total > maxBytes) return err(TEXTS.E_OTHER);
        chunks.push(Buffer.from(chunk));
      }
      bytes = Buffer.concat(chunks);
    } catch {
      return err(TEXTS.E_OTHER);
    }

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
