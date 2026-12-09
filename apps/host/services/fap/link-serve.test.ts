import { describe, expect, it } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { childEnv, linkServeCommand, type Look, spawnLinkServe } from "./link-serve.ts";

const script = "/home/u/.agents/skills/omo-harness/scripts/cli.ts";
const disk = (files: string[], executables: string[] = []): Look => ({ isFile: (path) => files.includes(path), isExecutable: (path) => executables.includes(path) });

describe("linkServeCommand", () => {
  it("runs the installed skill's link serve under the first executable bun on PATH, never the server's own executable", () => {
    expect(linkServeCommand({ PATH: "relative/bin:/opt/bun/bin:/usr/bin" }, "/home/u", disk([script], ["/usr/bin/bun"])))
      .toEqual({ argv: ["/usr/bin/bun", script, "link", "serve"] });
  });

  it("looks in ~/.bun/bin and ~/.local/bin after PATH, and skips a relative PATH entry", () => {
    expect(linkServeCommand({ PATH: "bin" }, "/home/u", disk([script], ["bin/bun", "/home/u/.local/bin/bun"]))).toEqual({ argv: ["/home/u/.local/bin/bun", script, "link", "serve"] });
  });

  it("says why there is no command: no skill file, or no executable bun", () => {
    expect(linkServeCommand({ PATH: "/usr/bin" }, "/home/u", disk([], ["/usr/bin/bun"]))).toEqual({ reason: "not_installed", detail: script });
    expect(linkServeCommand({ PATH: "/usr/bin" }, "/home/u", disk([script]))).toEqual({ reason: "runtime_missing" });
  });

  it("takes a JSON list of words from OVIS_FAP_LINK_COMMAND, and answers bad_command for anything else, an empty value included", () => {
    expect(linkServeCommand({ OVIS_FAP_LINK_COMMAND: "[\"ssh\",\"box\",\"link-serve\"]" }, "/home/u", disk([]))).toEqual({ argv: ["ssh", "box", "link-serve"] });
    for (const bad of ["", "\"bun\"", "[]", "[1]", "[\"\"]", "not json"]) {
      expect(linkServeCommand({ OVIS_FAP_LINK_COMMAND: bad }, "/home/u", disk([script], ["/usr/bin/bun"]))).toMatchObject({ reason: "bad_command" });
    }
  });
});

describe("childEnv", () => {
  it("hands the child neither the bridge token nor the window's secret", () => {
    expect(childEnv({ OVIS_TOKEN: "t", OVIS_WINDOW_SECRET: "w", PATH: "/usr/bin", HOME: "/home/u" })).toEqual({ PATH: "/usr/bin", HOME: "/home/u" });
  });

  it("is what a spawned child sees when no environment is named", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fap-env-"));
    const record = join(dir, "record.ndjson");
    const saved = { token: process.env["OVIS_TOKEN"], secret: process.env["OVIS_WINDOW_SECRET"] };
    process.env["OVIS_TOKEN"] = "bridge-token";
    process.env["OVIS_WINDOW_SECRET"] = "window-secret";
    process.env["FAKE_RECORD"] = record;
    try {
      const child = spawnLinkServe([process.execPath, fileURLToPath(new URL("./link-serve.fake.ts", import.meta.url))], { cwd: dir });
      if ("reason" in child) throw new Error(child.detail);
      await child.close();
      await child.exited;
      const seen = JSON.parse(readFileSync(record, "utf8").split("\n")[0] ?? "{}") as { env: string[] };
      expect(seen.env).toContain("FAKE_RECORD");
      expect(seen.env).not.toContain("OVIS_TOKEN");
      expect(seen.env).not.toContain("OVIS_WINDOW_SECRET");
    } finally {
      for (const [name, value] of [["OVIS_TOKEN", saved.token], ["OVIS_WINDOW_SECRET", saved.secret], ["FAKE_RECORD", undefined]] as const) {
        if (value === undefined) delete process.env[name]; else process.env[name] = value;
      }
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
