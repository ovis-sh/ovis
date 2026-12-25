import { afterEach, describe, expect, it } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createNext } from "./index.ts";
import type { Runtime } from "./runtime.ts";
import { AgentUpdatesService, CHECK_MS, compareVersions, parseVersion, planOf, SPECS } from "./updates.ts";

const tempDirs: string[] = [];
const makeTemp = (): string => { const dir = mkdtempSync(join(tmpdir(), "ovis-updates-test-")); tempDirs.push(dir); return dir; };
afterEach(() => { for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

const specOf = (id: string) => SPECS.find((spec) => spec.id === id)!;

/** Creates a stand-in CLI script whose `--version` reads a version file and whose `update` follows `mode`. */
function standIn(dir: string, name: string, initial: string, mode: "ok" | "noop" | "fail" | "prompt", next = "2.1.357"): { bin: string; versionFile: string; logFile: string } {
  const bin = join(dir, name), versionFile = join(dir, `${name}.version`), logFile = join(dir, `${name}.log`);
  writeFileSync(versionFile, `${initial}\n`);
  writeFileSync(logFile, "");
  const body = mode === "ok"
    ? `echo "${next}" > "${versionFile}"; echo "Updated to ${next}"; exit 0`
    : mode === "noop"
      ? `echo "Already done"; exit 0`
      : mode === "fail"
        ? `printf '\\033[31mnetwork error\\033[0m\\nline 2\\n' >&2; exit 1`
        : `printf 'Install anyways? '; sleep 30`;
  writeFileSync(bin, `#!/bin/sh\necho "$@" >> "${logFile}"\nif [ "$1" = "--version" ]; then cat "${versionFile}"; exit 0; fi\n${body}\n`);
  chmodSync(bin, 0o755);
  return { bin, versionFile, logFile };
}

async function waitUntil(check: () => Promise<boolean>): Promise<void> {
  for (let i = 0; i < 80; i++) { if (await check()) return; await Bun.sleep(25); }
  throw new Error("Timed out waiting for update state");
}

describe("parseVersion and compareVersions", () => {
  it("parses real CLI version strings and ignores invalid or 4-part versions", () => {
    expect(parseVersion("2.1.350 (Claude Code)")).toBe("2.1.350");
    expect(parseVersion("codex-cli 0.179.0")).toBe("0.179.0");
    expect(parseVersion("omp/18.8.7")).toBe("18.8.7");
    expect(parseVersion("v1.6.4")).toBe("1.6.4");
    expect(parseVersion("GitHub Copilot CLI 1.0.109.")).toBe("1.0.109");
    expect(parseVersion("1.2.3-beta.2+abc")).toBe("1.2.3-beta.2");
    expect(parseVersion("1.2.3.4")).toBeNull();
    expect(parseVersion("no version")).toBeNull();
  });

  it("compares numeric parts and prereleases accurately", () => {
    expect(compareVersions("2.1.9", "2.1.10")).toBeLessThan(0);
    expect(compareVersions("2.1.350", "2.1.357")).toBeLessThan(0);
    expect(compareVersions("2.1.357", "2.1.357")).toBe(0);
    expect(compareVersions("2.1.357", "2.1.350")).toBeGreaterThan(0);
    expect(compareVersions("1.0.0-beta.1", "1.0.0")).toBeLessThan(0);
    expect(compareVersions("1.0.0-beta.2", "1.0.0-beta.10")).toBeLessThan(0);
  });
});

describe("planOf", () => {
  it("chooses runnable self-updates or copyable commands by installation kind and permissions", () => {
    expect(planOf(specOf("claude"), "2.1.350", "/home/u/.local/bin/claude", true, "linux")).toEqual({ runnable: true, args: ["update"] });
    expect(planOf(specOf("claude"), "2.1.350", "/usr/local/bin/claude", false, "linux")).toEqual({ runnable: false, command: "claude update", why: "no_rights" });
    expect(planOf(specOf("claude"), "2.1.350", "/opt/homebrew/Caskroom/claude-code/2.1.350/claude", true, "darwin")).toEqual({ runnable: false, command: "brew upgrade --cask claude-code", why: "managed" });
    expect(planOf(specOf("claude"), "2.1.350", "C:\\Users\\u\\AppData\\Local\\Microsoft\\WinGet\\Packages\\Anthropic.ClaudeCode_1\\claude.exe", true, "win32")).toEqual({ runnable: false, command: "winget upgrade --id Anthropic.ClaudeCode -e", why: "managed" });
    expect(planOf(specOf("codex"), "0.179.0", "/opt/homebrew/Caskroom/codex/0.179.0/codex", true, "darwin")).toEqual({ runnable: true, args: ["update"] });
    expect(planOf(specOf("codex"), "0.179.0", "/home/linuxbrew/.linuxbrew/Caskroom/codex/0.179.0/codex", true, "linux")).toEqual({ runnable: false, command: "brew upgrade --cask codex", why: "managed" });
    expect(planOf(specOf("codex"), "0.120.0", "/home/u/.nvm/lib/node_modules/@openai/codex/bin/codex", true, "linux")).toEqual({ runnable: false, command: "npm install -g @openai/codex@latest", why: "managed" });
    expect(planOf(specOf("codex"), "0.179.0", "/nix/store/abc-codex/bin/codex", true, "linux")).toEqual({ runnable: false, command: "codex update", why: "managed" });
    expect(planOf(specOf("copilot"), "1.0.100", "/usr/lib/node_modules/@github/copilot/bin.js", false, "linux")).toEqual({ runnable: true, args: ["update"] });
    expect(planOf(specOf("hermes"), "0.1.0", "/home/u/.local/bin/hermes", true, "linux")).toEqual({ runnable: false, command: "hermes update", why: "managed" });
    expect(planOf(specOf("agy"), "1.6.3", "/home/u/.local/bin/agy", true, "linux")).toEqual({ runnable: true, args: ["update"] });
  });
});

describe("AgentUpdatesService with stand-in executables", () => {
  it("checks releases without personal headers, caches for 6h, hides failed lookups, and runs stand-in updates cleanly", async () => {
    const dir = makeTemp();
    const claude = standIn(dir, "claude", "2.1.350 (Claude Code)", "ok", "2.1.357 (Claude Code)");
    const codex = standIn(dir, "codex", "codex-cli 0.178.0", "fail");
    const agy = standIn(dir, "agy", "1.6.4", "ok", "1.6.4");
    const opencode = standIn(dir, "opencode", "2.0.1", "prompt");
    const omp = standIn(dir, "omp", "omp/18.8.0", "noop");
    let now = 1_000_000, fetches = 0;
    const seenHeaders: Headers[] = [];
    const service = new AgentUpdatesService({
      now: () => now,
      platform: "linux",
      arch: "x64",
      channel: async () => "latest",
      writable: async (folder) => folder === dir,
      detect: async () => [
        { id: "claude", executable: claude.bin, version: "2.1.350 (Claude Code)" },
        { id: "codex", executable: codex.bin, version: "codex-cli 0.178.0" },
        { id: "agy", executable: agy.bin, version: "1.6.4" },
        { id: "opencode", executable: opencode.bin, version: "2.0.1" },
        { id: "omp", executable: omp.bin, version: "omp/18.8.0" },
      ],
      fetch: async (url, init) => {
        fetches += 1;
        seenHeaders.push(new Headers(init?.headers));
        if (url.includes("claude-code-releases/latest")) return new Response("2.1.357\n");
        if (url.includes("openai/codex/releases/latest")) return Response.json({ tag_name: "rust-v0.179.0" });
        if (url.includes("antigravity-cli-auto-updater")) return new Response(null, { status: 503 });
        if (url.includes("@opencode%2fcli")) return Response.json({ version: "2.1.0" });
        if (url.includes("pi-coding-agent")) return Response.json({ version: "18.9.0" });
        return new Response(null, { status: 404 });
      },
    });
    try {
      const first = await service.list(false);
      expect(first.updates.map(({ id, installed, latest }) => [id, installed, latest])).toEqual([
        ["claude", "2.1.350", "2.1.357"],
        ["codex", "0.178.0", "0.179.0"],
        ["opencode", "2.0.1", "2.1.0"],
        ["omp", "18.8.0", "18.9.0"],
      ]);
      // agy lookup returned 503 -> silently omitted; no personal headers sent
      for (const headers of seenHeaders) {
        expect(headers.get("authorization")).toBeNull();
        expect(headers.get("cookie")).toBeNull();
      }
      const afterFirst = fetches;
      // within 6h, list(false) uses cache without fetching again
      now += CHECK_MS - 1_000;
      await service.list(false);
      expect(fetches).toBe(afterFirst);

      // rejects arbitrary command text or unknown agents
      expect((await service.start("claude; rm -rf /")).status).toBe(404);

      // successful stand-in update transitions to done with new version
      const started = await service.start("claude");
      expect(started.status).toBe(202);
      await waitUntil(async () => (await service.list(false)).updates.find((u) => u.id === "claude")?.state === "done");
      const doneRow = (await service.list(false)).updates.find((u) => u.id === "claude")!;
      expect(doneRow.installed).toBe("2.1.357");
      expect(readFileSync(claude.logFile, "utf8")).toContain("update\n--version");

      // failing stand-in update captures plain error and ANSI-stripped tail
      expect((await service.start("codex")).status).toBe(202);
      await waitUntil(async () => (await service.list(false)).updates.find((u) => u.id === "codex")?.state === "failed");
      const failedRow = (await service.list(false)).updates.find((u) => u.id === "codex")!;
      expect(failedRow.error).toBe("Update exited with code 1.");
      expect(failedRow.tail).toBe("network error\nline 2");

      // interactive prompt ("Install anyways?") is stopped cleanly
      expect((await service.start("opencode")).status).toBe(202);
      await waitUntil(async () => (await service.list(false)).updates.find((u) => u.id === "opencode")?.state === "failed");
      expect((await service.list(false)).updates.find((u) => u.id === "opencode")?.error).toBe("Stopped because the updater asked a question.");

      // exit 0 with unchanged version reports failure
      expect((await service.start("omp")).status).toBe(202);
      await waitUntil(async () => (await service.list(false)).updates.find((u) => u.id === "omp")?.state === "failed");
      expect((await service.list(false)).updates.find((u) => u.id === "omp")?.error).toBe("Finished, but the installed version did not change.");

      // fresh check clears finished rows
      now += 60_000;
      const refreshed = await service.list(true);
      expect(refreshed.updates.some((u) => u.id === "claude")).toBe(false);
    } finally {
      service.stop();
    }
  });

  it("refuses running non-writable installs and exposes the copyable command", async () => {
    const dir = makeTemp();
    const claude = standIn(dir, "claude", "2.1.350", "ok");
    const service = new AgentUpdatesService({
      writable: async () => false,
      detect: async () => [{ id: "claude", executable: claude.bin, version: "2.1.350" }],
      fetch: async () => new Response("2.1.357\n"),
    });
    try {
      const { updates } = await service.list(false);
      expect(updates).toEqual([{ id: "claude", name: "Claude Code", installed: "2.1.350", latest: "2.1.357", command: "claude update", why: "no_rights" }]);
      expect((await service.start("claude")).status).toBe(409);
      expect(readFileSync(claude.logFile, "utf8")).toBe("");
    } finally {
      service.stop();
    }
  });

  it("refuses /v1/updates for watching devices in createNext", async () => {
    const runtime = {
      read: async () => ({ workspaces: [], tabs: [], panes: [] }),
      running: async () => ({ folder: "/", processes: [] }),
      screen: async () => "",
      type: async () => {},
      change: async () => null,
      connect: async () => ({ send() {}, close() {} }),
    } as unknown as Runtime;
    const next = createNext(runtime, null, null);
    try {
      const getWatch = await next.fetch(new Request("http://pc/v1/updates"), undefined, null, false);
      expect(getWatch?.status).toBe(403);
      const postWatch = await next.fetch(new Request("http://pc/v1/updates", { method: "POST", body: JSON.stringify({ agent: "claude" }) }), undefined, null, false);
      expect(postWatch?.status).toBe(403);
      const badPost = await next.fetch(new Request("http://pc/v1/updates", { method: "POST", body: JSON.stringify({}) }), undefined, null, true);
      expect(badPost?.status).toBe(400);
    } finally {
      await next.stop();
    }
  });
});
