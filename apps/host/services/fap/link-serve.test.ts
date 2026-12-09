import { describe, expect, it } from "bun:test";
import { childEnv, linkServeCommand } from "./link-serve.ts";

const script = "/home/u/.agents/skills/omo-harness/scripts/cli.ts";
const only = (...paths: string[]) => (path: string) => paths.includes(path);

describe("linkServeCommand", () => {
  it("runs the installed skill's link serve under the first bun on PATH, never the server's own executable", () => {
    expect(linkServeCommand({ PATH: "relative/bin:/opt/bun/bin:/usr/bin" }, "/home/u", only(script, "/opt/bun/bin/bun", "/usr/bin/bun")))
      .toEqual({ argv: ["/opt/bun/bin/bun", script, "link", "serve"] });
  });

  it("looks in ~/.bun/bin and ~/.local/bin after PATH, and skips a relative PATH entry", () => {
    expect(linkServeCommand({ PATH: "bin" }, "/home/u", only(script, "bin/bun", "/home/u/.local/bin/bun"))).toEqual({ argv: ["/home/u/.local/bin/bun", script, "link", "serve"] });
  });

  it("says why there is no command: no skill, or no bun", () => {
    expect(linkServeCommand({ PATH: "/usr/bin" }, "/home/u", only("/usr/bin/bun"))).toEqual({ reason: "not_installed", detail: script });
    expect(linkServeCommand({ PATH: "/usr/bin" }, "/home/u", only(script))).toEqual({ reason: "runtime_missing" });
  });

  it("takes a JSON list of words from OVIS_FAP_LINK_COMMAND, and answers bad_command for anything else", () => {
    expect(linkServeCommand({ OVIS_FAP_LINK_COMMAND: "[\"ssh\",\"box\",\"link-serve\"]" }, "/home/u", only())).toEqual({ argv: ["ssh", "box", "link-serve"] });
    for (const bad of ["\"bun\"", "[]", "[1]", "[\"\"]", "not json"]) {
      expect(linkServeCommand({ OVIS_FAP_LINK_COMMAND: bad }, "/home/u", only())).toMatchObject({ reason: "bad_command" });
    }
  });
});

describe("childEnv", () => {
  it("hands the child neither the bridge token nor the window's secret", () => {
    expect(childEnv({ OVIS_TOKEN: "t", OVIS_WINDOW_SECRET: "w", PATH: "/usr/bin", HOME: "/home/u" })).toEqual({ PATH: "/usr/bin", HOME: "/home/u" });
  });
});
