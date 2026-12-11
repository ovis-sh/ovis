import { afterEach, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * stop-ovis-core.ps1 as the uninstaller runs it, on Windows, against a stand-in server on the app's recorded pipe: a
 * process listening there with an environment the test chooses, and a stand-in hc that logs what it is asked. Only a
 * server that serves the recorded session on that pipe by its own environment is asked to stop.
 */
const SCRIPT = join(import.meta.dir, "stop-ovis-core.ps1");
const POWERSHELL = join(process.env["SystemRoot"] ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");

const cleanup: (() => unknown)[] = [];
afterEach(async () => { for (const step of cleanup.splice(0).reverse()) await step(); });

/** a session name of the test's own, so no real core's pipe is ever named */
const session = `t${process.pid}`;
const pipe = `\\\\.\\pipe\\herdr-core-${(process.env["USERNAME"] ?? "").replace(/[^A-Za-z0-9]/g, "")}-${session}.sock`;

function install(): { data: string; hc: string; asked: string; config: string } {
  const root = mkdtempSync(join(tmpdir(), "ovis-uninstall-"));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const data = join(root, "data");
  const config = join(root, "config");
  for (const folder of [data, config]) mkdirSync(folder, { recursive: true });
  const asked = join(root, "asked.txt");
  const hc = join(root, "hc.cmd");
  writeFileSync(hc, `@echo %* >> "${asked}"\r\n@echo {"stopped":true}\r\n`);
  writeFileSync(join(data, "hc-session"), `${session}\n${pipe}\n`);
  return { data, hc, asked, config };
}

/** a process listening on the app's pipe with `env` of its own, until the test ends */
async function serving(env: Record<string, string>): Promise<void> {
  const server = Bun.spawn([process.execPath, "-e", `require("net").createServer((socket) => socket.destroy()).listen(process.argv[1], () => console.log("up"))`, pipe], {
    env: { SystemRoot: process.env["SystemRoot"] ?? "C:\\Windows", USERNAME: process.env["USERNAME"] ?? "", USERPROFILE: process.env["USERPROFILE"] ?? "", ...env },
    stdin: "ignore", stdout: "pipe", stderr: "inherit",
  });
  cleanup.push(async () => { server.kill(); await server.exited; });
  expect(new TextDecoder().decode((await server.stdout.getReader().read()).value)).toBe("up\n");
}

async function uninstall({ data, hc, config }: ReturnType<typeof install>): Promise<{ exit: number; out: string }> {
  const run = Bun.spawn([POWERSHELL, "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", SCRIPT, "-Hc", hc, "-Data", data], {
    env: { ...process.env, XDG_CONFIG_HOME: config }, stdin: "ignore", stdout: "pipe", stderr: "pipe", timeout: 60_000,
  });
  const [out, err, exit] = await Promise.all([new Response(run.stdout).text(), new Response(run.stderr).text(), run.exited]);
  return { exit, out: out + err };
}

const askedOf = (path: string): string[] => (existsSync(path) ? readFileSync(path, "utf8").trim().split(/\r?\n/) : []);

describe.skipIf(process.platform !== "win32")("removing the app on Windows, against a server on its recorded pipe", () => {
  it("asks hc nothing when the server on the app's pipe serves another session by its own settings", async () => {
    const place = install();
    await serving({ HC_SESSION: "work", HC_SOCKET: pipe });

    const removed = await uninstall(place);

    expect({ exit: removed.exit, asked: askedOf(place.asked) }).toEqual({ exit: 0, asked: [] });
    expect(removed.out).toContain("does not serve session");
  }, 90_000);

  it("asks hc to stop the server that serves the app's session on that pipe by its own settings", async () => {
    const place = install();
    await serving({ HC_SESSION: session, HC_SOCKET: pipe });

    const removed = await uninstall(place);

    expect({ exit: removed.exit, asked: askedOf(place.asked) }).toEqual({ exit: 0, asked: ["server stop"] });
  }, 90_000);
});
