// Spec checks C1-C4. Expected values are quoted from the spec.
import { expect, test } from "vitest";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Ajv } from "ajv";
import { VERSION } from "../src/version.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const read = (f: string) => readFileSync(join(root, f), "utf8");
const json = (f: string) => JSON.parse(read(f));
const NAME = "com.pdf-relay/mcp";

test("C1 package.json and licence", () => {
  const p = json("package.json");
  expect(p.name).toBe("pdfrelay-mcp");
  expect(p.version).toBe("0.1.0");
  expect(VERSION).toBe(p.version);
  expect(p.mcpName).toBe(NAME);
  expect(p.repository).toEqual({ type: "git", url: "https://github.com/Joncik91/pdfrelay-mcp.git" });
  expect(p.bin).toEqual({ "pdfrelay-mcp": "dist/index.js" });
  expect(p.type).toBe("module");
  expect(p.engines.node).toBe(">=20");
  expect(p.files).toEqual(["dist", "README.md", "LICENSE"]);
  expect(p.license).toBe("MIT");
  expect("private" in p).toBe(false);
  expect(Object.keys(p.dependencies).sort()).toEqual(["@modelcontextprotocol/server", "zod"]);
  expect(p.dependencies["@modelcontextprotocol/server"]).toBe("2.5.0");
  const licence = read("LICENSE");
  expect(licence).toContain("MIT License");
  expect(licence).toContain("Permission is hereby granted, free of charge");
  expect(licence).toContain('THE SOFTWARE IS PROVIDED "AS IS"');
});

test("C2 server.json matches the registry schema and the package", () => {
  const raw = readFileSync(join(root, "test/fixtures/server.schema.2025-12-11.json"));
  expect(createHash("sha256").update(raw).digest("hex")).toBe("3fba09590c99f61735d234822279f4223fab9e300c0a81e81c91ab62a4114de0");
  const s = json("server.json");
  const validate = new Ajv({ strict: false, validateFormats: false }).compile(JSON.parse(raw.toString()));
  validate(s);
  expect(validate.errors ?? []).toEqual([]);
  const p = json("package.json");
  expect(s.name).toBe(NAME);
  expect(s.name).toBe(p.mcpName);
  expect(s.packages).toHaveLength(1);
  const [pkg] = s.packages;
  expect([s.version, pkg.version]).toEqual([p.version, p.version]);
  expect([pkg.registryType, pkg.identifier, pkg.transport.type]).toEqual(["npm", "pdfrelay-mcp", "stdio"]);
  const vars = Object.fromEntries(pkg.environmentVariables.map((v: any) => [v.name, v]));
  expect(pkg.environmentVariables).toHaveLength(2);
  expect([vars.PDFRELAY_API_KEY.isRequired, vars.PDFRELAY_API_KEY.isSecret]).toEqual([true, true]);
  expect(vars.PDFRELAY_OUTPUT_DIR.isRequired ?? false).toBe(false);
  expect(vars.PDFRELAY_OUTPUT_DIR.format).toBe("filepath");
  expect(s.description).toBe("PDFRelay (pdf-relay.com): turn HTML or a public URL into a PDF file from your AI assistant.");
  expect(s.websiteUrl).toBe("https://www.pdf-relay.com/docs#mcp");
  expect(s.repository).toEqual({ url: "https://github.com/Joncik91/pdfrelay-mcp", source: "github" });
});

test("C3 the published files are the build output and the three documents", () => {
  // Packed from a copy, so the clone never gets a dist/ folder.
  const dir = mkdtempSync(join(tmpdir(), "pack-"));
  for (const f of ["package.json", "tsconfig.json", "src", "README.md", "LICENSE", "server.json", "test"]) {
    if (existsSync(join(root, f))) cpSync(join(root, f), join(dir, f), { recursive: true });
  }
  symlinkSync(join(root, "node_modules"), join(dir, "node_modules"));
  execFileSync(process.execPath, [join(root, "node_modules/typescript/bin/tsc"), "-p", "tsconfig.json"], { cwd: dir, stdio: "pipe" });
  const out = execFileSync("npm", ["pack", "--dry-run", "--json", "--offline"], {
    cwd: dir, encoding: "utf8", env: { ...process.env, npm_config_cache: join(dir, ".npm") },
  });
  const files = JSON.parse(out)[0].files.map((f: any) => f.path).sort();
  const dist = readdirSync(join(root, "src")).map((f) => `dist/${f.replace(/\.ts$/, ".js")}`);
  expect(files).toEqual(["LICENSE", "README.md", "package.json", ...dist].sort());
  expect(readFileSync(join(dir, "dist/index.js"), "utf8").startsWith("#!/usr/bin/env node")).toBe(true);
}, 60000);

test("C4 README", () => {
  const md = read("README.md");
  expect(md).toContain("https://www.pdf-relay.com/login");
  expect(md).toContain("claude mcp add --transport stdio --env PDFRELAY_API_KEY=YOUR_KEY pdfrelay -- npx -y pdfrelay-mcp");
  const blocks = [...md.matchAll(/```json\n([\s\S]*?)```/g)].map((m) => JSON.parse(m[1]!));
  expect(blocks.some((b) => Object.values<any>(b.mcpServers ?? {}).some((s) => s.command === "npx"))).toBe(true);
  expect(md).toContain("PDFRELAY_OUTPUT_DIR");
  expect(md).toContain("Tested on Linux only; Windows and macOS are unchecked.");
  expect(md).not.toMatch(/pdfr_live_[A-Za-z0-9_-]{20,}/);
});
