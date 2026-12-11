import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/** The Windows uninstaller's own part (installer.nsh customUnInstall), read: NSIS runs only on Windows. */
const uninstall = /^!macro customUnInstall\n([\s\S]*?)^!macroend/m.exec(readFileSync(join(import.meta.dir, "installer.nsh"), "utf8"))?.[1] ?? "";

describe("removing the app on Windows", () => {
  it("runs no program at all, so it neither asks hc anything nor stops a core", () => {
    const runs = uninstall.split("\n").map((line) => line.trim()).filter((line) => /^(nsExec::|Exec|ExecWait|ExecShell)/.test(line));
    expect({ macroFound: uninstall !== "", runs }).toEqual({ macroFound: true, runs: [] });
  });
});
