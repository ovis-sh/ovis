import { expect, it } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { withTempDir } from "../packages/protocol/fs-test-helpers.ts";
import { findBrowserChecks } from "./browser-checks.ts";

it("selects live account browser checks for a moved host route, and recognizes packaged hc sources", () => {
  const account = findBrowserChecks(["apps/host/account/routes.ts"], { limit: 0 });
  expect(account.surfaces).toContain("account");
  expect(account.matches.some((match) => match.reasons.some((reason) => reason.startsWith("surface account")))).toBe(true);
  expect(account.matches.filter((match) => match.kind === "demo")).toEqual([]);
  expect(findBrowserChecks(["packages/hc/snapshot.ts"]).surfaces).toContain("machines");
});

it("selects the account browser checks for a change in the account client's package", () => {
  const account = findBrowserChecks(["packages/account/store.ts"], { limit: 0 });
  expect(account.surfaces).toContain("account");
  expect(account.matches.some((match) => match.reasons.some((reason) => reason.startsWith("surface account")))).toBe(true);
});

it("indexes source tokens under the host, compatibility and hc roots", async () => {
  await withTempDir("browser-host-index-", async (root) => {
    mkdirSync(join(root, "scripts"));
    writeFileSync(join(root, "scripts/ci-browser.sh"), "run_script scripts/check-fixture.ts\n");
    writeFileSync(join(root, "scripts/check-fixture.ts"), 'const route = "/api/fixture-token";');
    for (const dir of ["apps/host/account", "server", "packages/hc"]) {
      mkdirSync(join(root, dir), { recursive: true });
      writeFileSync(join(root, dir, "fixture.ts"), 'export const route = "/api/fixture-token";');
    }
    for (const dir of ["apps/host/account", "server", "packages/hc"]) {
      expect(findBrowserChecks([`${dir}/fixture.ts`], { root }).matches[0]?.reasons).toContain("tokens /api/fixture-token");
    }
  });
});

it("follows a client file no surface names up to the features that load it, and a data file to the scripts that name it", () => withTempDir("browser-importers-", (root) => {
  const write = (files: Record<string, string>): void => {
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(join(root, file, ".."), { recursive: true });
      writeFileSync(join(root, file), text);
    }
  };
  write({
    "scripts/ci-browser.sh": ["sidebar-one", "chat-one", "diff-one"].map((name) => `run_script scripts/${name}-regression.ts\n`).join(""),
    "scripts/sidebar-one-regression.ts": "", "scripts/chat-one-regression.ts": "", "scripts/diff-one-regression.ts": 'const page = "../docs/sample.txt";',
    // clock.ts is loaded by a sidebar file, and through label.ts by a chat file; the diff loads its types alone
    "packages/protocol/clock.ts": "export const now = 1; export type Clock = number;",
    "apps/web/src/lib/label.ts": 'import { now } from "../../../../packages/protocol/clock.ts"; export const label = now;',
    "apps/web/src/components/SidebarRow.tsx": 'import { now } from "../../../../packages/protocol/clock.ts"; export const row = now;',
    "apps/web/src/components/ChatRow.tsx": 'import { label } from "../lib/label.ts"; export const chat = label;',
    "apps/web/src/components/DiffRow.tsx": 'import type { Clock } from "../../../../packages/protocol/clock.ts"; export const diff: Clock = 1;',
    // a server file's importers say nothing of what it can break
    "apps/host/clock.ts": "export const tick = 1;", "apps/host/git.ts": 'import { tick } from "./clock.ts"; export const git = tick;',
  });
  const picked = (path: string): string[] => findBrowserChecks([path], { root, limit: 0 }).matches.map((match) => match.script).sort();
  expect(picked("packages/protocol/clock.ts")).toEqual(["scripts/chat-one-regression.ts", "scripts/sidebar-one-regression.ts"]);
  expect(picked("apps/web/src/lib/label.ts")).toEqual(["scripts/chat-one-regression.ts"]);
  expect(picked("apps/web/src/components/SidebarRow.tsx")).toEqual(["scripts/sidebar-one-regression.ts"]);
  expect(picked("apps/host/clock.ts")).toEqual([]);
  expect(picked("docs/sample.txt")).toEqual(["scripts/diff-one-regression.ts"]);
  expect(picked("other/sample.txt")).toEqual([]);
}));
