import { describe, expect, it } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** The Windows uninstaller's own part (installer.nsh customUnInstall), read: NSIS runs only on Windows. */
const uninstall = /^!macro customUnInstall\n([\s\S]*?)^!macroend/m.exec(readFileSync(join(import.meta.dir, "installer.nsh"), "utf8"))?.[1] ?? "";

describe("removing the app on Windows", () => {
  it("asks hc nothing itself: the core is stopped only through stop-own-core.ps1, which checks that the app's copy runs it", () => {
    const runs = uninstall.split("\n").map((line) => line.trim()).filter((line) => /^nsExec::|^Exec/.test(line));
    const shipped = /^File "\/oname=\$PLUGINSDIR\\stop-own-core\.ps1" "\$\{PROJECT_DIR\}\\(windows\\stop-own-core\.ps1)"$/m.exec(uninstall.replace(/^\s+/gm, ""))?.[1];
    expect({ runs, shipped: shipped !== undefined && existsSync(join(import.meta.dir, "..", shipped.replace("\\", "/"))) }).toEqual({
      runs: [`nsExec::ExecToLog /TIMEOUT=15000 '"$SYSDIR\\WindowsPowerShell\\v1.0\\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\\stop-own-core.ps1" -Hc "$APPDATA\\\${PRODUCT_NAME}\\bin\\herdr-core.exe"'`],
      shipped: true,
    });
  });
});
