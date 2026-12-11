import { describe, expect, it } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const SDK_DIR = import.meta.dir;

function sdkSourceFiles(): string[] {
  return readdirSync(SDK_DIR)
    .filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts"))
    .sort();
}

function webCompiledFiles(): string[] {
  return sdkSourceFiles().filter((file) => file !== "local.ts" && file !== "local-files.ts");
}

function readSource(file: string): string {
  return readFileSync(join(SDK_DIR, file), "utf8");
}

describe("@ovis/sdk boundaries", () => {
  it("declares zero external runtime dependencies", () => {
    const manifest = JSON.parse(readFileSync(join(SDK_DIR, "package.json"), "utf8")) as {
      dependencies?: Record<string, string>;
    };
    const deps = Object.entries(manifest.dependencies ?? {});
    const external = deps.filter(([name, spec]) => !name.startsWith("@ovis/") || spec !== "workspace:*");
    expect(external).toEqual([]);
  });

  it("contains zero subprocess spawns or server listeners anywhere in packages/sdk", () => {
    const forbidden: { label: string; pattern: RegExp }[] = [
      { label: "Bun.spawn", pattern: /\bBun\.spawn(?:Sync)?\b/ },
      { label: "child_process", pattern: /["'](?:node:)?child_process["']/ },
      { label: "Bun.serve", pattern: /\bBun\.serve\b/ },
      { label: "net.createServer", pattern: /\bcreateServer\b/ },
      { label: "node:net", pattern: /["'](?:node:)?net["']/ },
      { label: "node:http", pattern: /["'](?:node:)?https?["']/ },
    ];

    const files = sdkSourceFiles();
    expect(files.length).toBeGreaterThan(0);

    const violations: string[] = [];
    for (const file of files) {
      const text = readSource(file);
      for (const { label, pattern } of forbidden) {
        if (pattern.test(text)) violations.push(`${file}: forbidden ${label}`);
      }
    }
    expect(violations).toEqual([]);
  });

  it("keeps web-compiled modules free of @ovis/hc, Bun APIs, Node builtins, and protocol.ts value imports", () => {
    const forbiddenWeb: { label: string; pattern: RegExp }[] = [
      { label: "@ovis/hc import", pattern: /["']@ovis\/hc(?:\/|["'])/ },
      { label: "relative hc import", pattern: /["']\.\.\/hc\// },
      { label: "local.ts import", pattern: /from\s+["']\.\/local\.ts["']/ },
      { label: "local-files.ts import", pattern: /from\s+["']\.\/local-files\.ts["']/ },
      { label: "bun:* import", pattern: /["']bun(?::[^"']+)?["']/ },
      { label: "node:* import", pattern: /["']node:[^"']+["']/ },
      { label: "Bun global", pattern: /\bBun\./ },
      { label: "protocol.ts value import", pattern: /^\s*import\s+(?!type\b)[^;\n]*from\s+["'][^"']*protocol\/protocol\.ts["']/m },
    ];

    const files = webCompiledFiles();
    expect(files).toContain("index.ts");
    expect(files).not.toContain("local.ts");
    expect(files).not.toContain("local-files.ts");

    const violations: string[] = [];
    for (const file of files) {
      const text = readSource(file);
      for (const { label, pattern } of forbiddenWeb) {
        if (pattern.test(text)) violations.push(`${file}: forbidden ${label}`);
      }
    }
    expect(violations).toEqual([]);
  });
});
