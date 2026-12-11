import { afterEach, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INSTALL_FIX, staleInstall, writeInstallStamp } from "./install-stamp.ts";

const made: string[] = [];
afterEach(() => { for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true }); });

// a checkout as the stamp sees it: the manifest naming its patches, the lockfile, the patches and an installed node_modules
function checkout(): string {
  const root = mkdtempSync(join(tmpdir(), "ovis-install-stamp-"));
  made.push(root);
  const files: Record<string, string> = {
    "package.json": JSON.stringify({ patchedDependencies: { "a@1.0.0": "patches/a@1.0.0.patch", "b@2.0.0": "apps/mobile/patches/b@2.0.0.patch" } }),
    "bun.lock": "{ lockfileVersion: 2 }\n",
    "patches/a@1.0.0.patch": "--- a\n+++ a\n",
    "apps/mobile/patches/b@2.0.0.patch": "--- b\n+++ b\n",
  };
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  mkdirSync(join(root, "node_modules"));
  return root;
}

const refusal = (message: string | null): void => {
  expect(message).not.toBeNull();
  expect(message!).not.toContain("\n");
  expect(message!.endsWith(`run \`${INSTALL_FIX}\``)).toBe(true);
};

describe("install stamp", () => {
  it("passes a fresh install", () => {
    const root = checkout();
    writeInstallStamp(root);
    expect(staleInstall(root)).toBeNull();
  });

  it("refuses an install without a stamp", () => {
    refusal(staleInstall(checkout()));
  });

  it.each([
    ["a changed lockfile", "bun.lock", "{ lockfileVersion: 2, changed: true }\n"],
    ["a changed patch", "patches/a@1.0.0.patch", "--- a\n+++ a changed\n"],
    ["a changed patch in another patch folder", "apps/mobile/patches/b@2.0.0.patch", "--- b\n+++ b changed\n"],
    ["an added patch", "patches/c@3.0.0.patch", "--- c\n+++ c\n"],
  ])("refuses an install made before %s", (_, path, text) => {
    const root = checkout();
    writeInstallStamp(root);
    writeFileSync(join(root, path), text);
    refusal(staleInstall(root));
  });

  it("writes nothing where there is no node_modules", () => {
    const root = checkout();
    rmSync(join(root, "node_modules"), { recursive: true });
    writeInstallStamp(root);
    expect(existsSync(join(root, "node_modules"))).toBe(false);
  });
});
