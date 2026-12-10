import { afterAll, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { thirdPartyLicenses } from "./third-party.ts";

const root = mkdtempSync(join(tmpdir(), "ovis-third-party-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const app = join(root, "apps", "desktop");
const plant = (dir: string, manifest: object, licence?: [string, string]) => {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "package.json"), JSON.stringify(manifest));
  if (licence) writeFileSync(join(dir, licence[0]), licence[1]);
};
plant(join(root, "node_modules", "electron-updater"), { version: "6.8.11", license: "MIT" }, ["LICENSE", "updater licence"]);
plant(join(root, "node_modules", "electron-updater", "node_modules", "fs-extra"), { version: "10.1.0", license: "MIT" }, ["LICENSE", "nested fs-extra licence"]);
plant(join(root, "node_modules", "fs-extra"), { version: "11.3.1", license: "MIT" }, ["LICENSE", "top fs-extra licence"]);
plant(join(app, "node_modules", "@scope", "own"), { version: "1.0.0", license: "MIT", author: "Someone" });
plant(join(root, "node_modules", "closed"), { version: "2.0.0", license: "UNLICENSED" });

describe("thirdPartyLicenses", () => {
  it("lists every comment shape Bun writes: the app's own node_modules, the workspace root's, and a nested copy at its own version", () => {
    const bundle = [
      "// ../../node_modules/electron-updater/out/main.js",
      "var updater = 1;",
      "// ../../node_modules/electron-updater/node_modules/fs-extra/lib/index.js",
      "// node_modules/@scope/own/index.js",
    ].join("\n");
    const { names, text } = thirdPartyLicenses(bundle, app, ["electron-updater"]);
    expect(names).toEqual(["@scope/own", "electron-updater", "fs-extra"]);
    expect(text).toContain("fs-extra 10.1.0 (MIT)\n\nnested fs-extra licence");
    expect(text).not.toContain("top fs-extra licence");
    expect(text).toContain("@scope/own 1.0.0 (MIT)\n\nCopyright (c) Someone");
  });

  it("refuses a bundle whose comments it reads none of, rather than writing an empty list", () => {
    expect(() => thirdPartyLicenses("// ..\\..\\node_modules\\electron-updater\\out\\main.js\n", app, ["electron-updater"])).toThrow("lacks electron-updater (it found 0 packages)");
  });

  it("refuses a package that ships no licence file and is not MIT", () => {
    expect(() => thirdPartyLicenses("// ../../node_modules/electron-updater/a.js\n// ../../node_modules/closed/a.js\n", app, ["electron-updater"])).toThrow("closed has no license file to ship");
  });
});
