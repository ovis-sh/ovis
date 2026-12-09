import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";

const dir = new URL("./", import.meta.url);
const transpiler = new Bun.Transpiler({ loader: "ts" });

const runtimeCode = (source: string) => transpiler.transformSync(source).trim();

describe("packages/fap-link", () => {
  it("depends on nothing", () => {
    const manifest = JSON.parse(readFileSync(new URL("package.json", dir), "utf8")) as Record<string, unknown>;
    for (const field of ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"]) expect(manifest[field]).toBeUndefined();
  });

  it("holds only types: every source erases to nothing", () => {
    const sources = [...new Bun.Glob("**/*.ts").scanSync({ cwd: dir.pathname })].filter((file) => !file.endsWith(".test.ts"));
    expect(sources).toContain("link.ts");
    for (const file of sources) expect({ file, code: runtimeCode(readFileSync(new URL(file, dir), "utf8")) }).toEqual({ file, code: "" });
  });

  it("would refuse a source with a value in it", () => {
    expect(runtimeCode("export type A = 1;\nexport const LINK_VERSION = 1;")).not.toBe("");
  });
});
