import { afterEach, expect, it } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { newerHcWaiting } from "./newer-hc.ts";

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

/** the desktop app's data folder with its hc (`own`) and, given `staged`, a newer one waiting in bin.next; the server's environment for it */
function app(own: string, staged?: string): Record<string, string> {
  const root = mkdtempSync(join(tmpdir(), "ovis-newer-hc-"));
  dirs.push(root);
  const hc = (folder: string, version: string) => {
    mkdirSync(join(root, folder), { recursive: true });
    writeFileSync(join(root, folder, "herdr-core"), `#!/bin/sh\necho 'hc ${version}'\n`);
    chmodSync(join(root, folder, "herdr-core"), 0o755);
  };
  hc("bin", own);
  if (staged !== undefined) hc("bin.next", staged);
  return { PATH: process.env["PATH"] ?? "/usr/bin:/bin", OVIS_HC_BIN: join(root, "bin", "herdr-core"), OVIS_HC_BIN_BUNDLED: "1" };
}

it.skipIf(process.platform === "win32")("says a newer hc waits where the one the app's next start runs is newer than the running core", async () => {
  expect(await newerHcWaiting("0.1.23", app("0.1.23", "0.1.24"))).toBe(true);
  // the app's own copy is newer than a core an older hc started
  expect(await newerHcWaiting("0.1.18", app("0.1.23"))).toBe(true);
});

it.skipIf(process.platform === "win32")("says none waits where the next start runs the same or an older hc, or the server is not the desktop app's", async () => {
  expect(await newerHcWaiting("0.1.23", app("0.1.23"))).toBe(false);
  expect(await newerHcWaiting("0.1.24", app("0.1.23", "0.1.24"))).toBe(false);
  const { OVIS_HC_BIN_BUNDLED: _, ...plugin } = app("0.1.23", "0.1.24");
  expect(await newerHcWaiting("0.1.23", plugin)).toBe(false);
});
