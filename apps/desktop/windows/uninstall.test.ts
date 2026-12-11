import { describe, expect, it } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** The Windows uninstaller's own part (installer.nsh customUnInstall) and the script it runs, read: both run only on Windows. */
const uninstall = /^!macro customUnInstall\n([\s\S]*?)^!macroend/m.exec(readFileSync(join(import.meta.dir, "installer.nsh"), "utf8"))?.[1] ?? "";
const SCRIPT = join(import.meta.dir, "stop-ovis-core.ps1");
const script = existsSync(SCRIPT) ? readFileSync(SCRIPT, "utf8") : "";

describe("removing the app on Windows", () => {
  it("runs one program: stop-ovis-core.ps1, shipped with the uninstaller, with the app's copy of hc", () => {
    const lines = uninstall.split("\n").map((line) => line.trim());
    expect({
      runs: lines.filter((line) => /^(nsExec::|Exec|ExecWait|ExecShell)/.test(line)),
      shipped: lines.includes('File "/oname=$PLUGINSDIR\\stop-ovis-core.ps1" "${PROJECT_DIR}\\windows\\stop-ovis-core.ps1"'),
      exists: existsSync(SCRIPT),
    }).toEqual({
      runs: [`nsExec::ExecToLog /TIMEOUT=15000 '"$SYSDIR\\WindowsPowerShell\\v1.0\\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\\stop-ovis-core.ps1" -Hc "$APPDATA\\\${PRODUCT_NAME}\\bin\\herdr-core.exe"'`],
      shipped: true,
      exists: true,
    });
  });

  it("addresses only the ovis session's own pipe, and asks hc only for a stop once that pipe is there", () => {
    const hcCalls = script.split("\n").map((line) => line.trim()).filter((line) => /&\s*\$Hc\b/.test(line));
    expect({
      // the pipe hc names for HC_SESSION=ovis (packages/hc/core-socket.ts), set as HC_SOCKET so neither an inherited
      // HC_SOCKET nor a socket in hc's config can point the stop elsewhere
      socket: /^\$env:HC_SOCKET = \$pipe$/m.test(script) && /^\$pipe = "\\\\\.\\pipe\\herdr-core-\$\(\$env:USERNAME -replace '\[\^A-Za-z0-9\]', ''\)-ovis\.sock"$/m.test(script),
      listedFirst: /\[IO\.Directory\]::GetFiles\('\\\\\.\\pipe\\'\) -notcontains \$pipe/.test(script),
      hcCalls: hcCalls.map((line) => line.replace(/\s+/g, " ")),
    }).toEqual({ socket: true, listedFirst: true, hcCalls: ["& $Hc server stop *> $null"] });
  });
});
