import { expect, it } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { withEnv, withTempDir } from "../../../../packages/protocol/fs-test-helpers.ts";
import { AgentBrowser } from "./headless-page.ts";

it("refuses at once a browser that cannot be started, rather than waiting on it, and tries again for the next page", () => withTempDir("ovis-headless-", async (dir) => {
  const chrome = join(dir, "chrome");
  writeFileSync(chrome, "#!/bin/sh\n");
  chmodSync(chrome, 0o600);
  await withEnv({ OVIS_CHROME_PATH: chrome }, async () => {
    const profile = join(dir, "agent-browser");
    // a folder left open to others, by an earlier release or by hand
    mkdirSync(profile, { mode: 0o755 });
    chmodSync(profile, 0o755);
    const browser = new AgentBrowser(profile);
    const exits: string[] = [];
    const open = () => browser.openPage({ onFrame: () => undefined, onExit: () => exits.push("exit") }).then(() => null, (error: unknown) => error as Error & { cause?: { code?: string } });
    for (const failure of [await open(), await open()]) {
      expect(failure?.message).toBe("the browser could not be started (EACCES)");
      expect(failure?.cause?.code).toBe("EACCES");
    }
    expect(exits).toEqual([]);
    // the agent's sign-ins are this user's alone
    if (process.platform !== "win32") expect(statSync(profile).mode & 0o777).toBe(0o700);
  });
}));

/**
 * A browser as the launcher meets one, on the pipe Chrome speaks on (commands on its descriptor 3, answers on 4). As
 * Chrome on Linux was measured to do, it keeps a lock in its profile and a socket in a folder of the temp folder while
 * it runs, takes both away when it is asked to close or its pipe ends, and leaves both behind when a signal ends it;
 * a lock an earlier one left gives way to its own. It writes what it found of an earlier browser as it started, each
 * call it heard and a SIGTERM to `heard.log` beside the profile. OVIS_FAKE_BROWSER: `no-sandbox` and `leaves` end it
 * as it starts; a call's name ends it at that call, as a crash would.
 */
const FAKE_BROWSER = String.raw`
const { appendFileSync, createReadStream, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync, writeSync } = require("node:fs");
const { dirname, join } = require("node:path");
const profile = process.argv.find((arg) => arg.startsWith("--user-data-dir=")).slice("--user-data-dir=".length);
const how = process.env.OVIS_FAKE_BROWSER;
const note = (line) => appendFileSync(join(dirname(profile), "heard.log"), line + "\n");
const links = ["SingletonLock", "SingletonSocket", "SingletonCookie"];
note("found " + JSON.stringify({ profile: readdirSync(profile).filter((name) => links.includes(name)), temp: readdirSync(process.env.TMPDIR) }));
if (how === "no-sandbox") { process.stderr.write("[1:1:FATAL:zygote_host_impl_linux.cc(128)] No usable sandbox!\n"); process.exit(1); }
if (how === "leaves") process.exit(0);
for (const name of links) rmSync(join(profile, name), { force: true });
const folder = mkdtempSync(join(process.env.TMPDIR, "org.chromium.Chromium."));
writeFileSync(join(folder, "SingletonSocket"), "");
symlinkSync("cookie", join(folder, "SingletonCookie"));
symlinkSync("fake-host-" + process.pid, join(profile, "SingletonLock"));
symlinkSync(join(folder, "SingletonSocket"), join(profile, "SingletonSocket"));
symlinkSync("cookie", join(profile, "SingletonCookie"));
const closed = () => {
  for (const name of links) rmSync(join(profile, name), { force: true });
  rmSync(folder, { recursive: true, force: true });
  process.exit(0);
};
process.on("SIGTERM", () => { note("SIGTERM"); process.exit(0); });
const answers = { "Target.createTarget": { targetId: "page-1" }, "Target.attachToTarget": { sessionId: "session-1" } };
let buffer = "";
const input = createReadStream(null, { fd: 3, encoding: "utf8" });
input.on("data", (chunk) => {
  buffer += chunk;
  for (let at = buffer.indexOf("\0"); at >= 0; at = buffer.indexOf("\0")) {
    const { id, method } = JSON.parse(buffer.slice(0, at));
    buffer = buffer.slice(at + 1);
    note(method);
    if (method === how) process.kill(process.pid, "SIGKILL");
    writeSync(4, JSON.stringify({ id, result: answers[method] ?? {} }) + "\0");
    if (method === "Browser.close") closed();
  }
});
input.on("end", closed);
`;

const EVENTS = { onFrame: () => undefined, onExit: () => undefined };
const LINKS = ["SingletonCookie", "SingletonLock", "SingletonSocket"];

interface FakeBrowser {
  browser: AgentBrowser;
  /** what the profile and the temp folder hold of a browser now */
  left: () => { profile: string[]; temp: string[] };
  heard: () => string[];
}

function withFakeBrowser(how: string, run: (fake: FakeBrowser) => Promise<void>): Promise<void> {
  return withTempDir("ovis-headless-", (dir) => {
    const chrome = join(dir, "chrome"), script = join(dir, "browser.js"), temp = join(dir, "tmp"), profile = join(dir, "agent-browser");
    writeFileSync(script, FAKE_BROWSER);
    // exec: the launcher's child is the browser itself, as Chrome's own launcher script makes it
    writeFileSync(chrome, `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`);
    chmodSync(chrome, 0o755);
    mkdirSync(temp);
    const log = join(dir, "heard.log");
    return withEnv({ OVIS_CHROME_PATH: chrome, OVIS_FAKE_BROWSER: how, TMPDIR: temp }, () => run({
      browser: new AgentBrowser(profile),
      left: () => ({ profile: readdirSync(profile).filter((name) => LINKS.includes(name)).sort(), temp: readdirSync(temp) }),
      heard: () => existsSync(log) ? readFileSync(log, "utf8").split("\n").filter((line) => line !== "") : [],
    }));
  });
}

it.skipIf(process.platform === "win32")("closes the browser over its pipe, with no signal, so that it leaves nothing in the profile or the temp folder for the next one", () => withFakeBrowser("", async ({ browser, left, heard }) => {
  (await browser.openPage(EVENTS)).close();
  // the next browser starts once the one before it is gone: what it finds is what that one left
  const next = await browser.openPage(EVENTS);
  const [, found] = heard().filter((line) => line.startsWith("found "));
  expect(JSON.parse(found!.slice("found ".length))).toEqual({ profile: [], temp: [] });
  expect(heard().filter((line) => line === "Browser.close" || line === "SIGTERM")).toEqual(["Browser.close"]);
  next.close();
  // a third start, of a browser that ends at once, answers once the second is gone
  process.env["OVIS_FAKE_BROWSER"] = "leaves";
  await browser.openPage(EVENTS).catch(() => undefined);
  expect(heard().filter((line) => line === "Browser.close" || line === "SIGTERM")).toEqual(["Browser.close", "Browser.close"]);
  expect(left()).toEqual({ profile: [], temp: [] });
}));

it.skipIf(process.platform === "win32")("takes away the lock and the socket folder a browser that ended on its own left behind, before it says that the page is gone", () => withFakeBrowser("Page.captureScreenshot", async ({ browser, left }) => {
  const exited = Promise.withResolvers<{ profile: string[]; temp: string[] }>();
  const page = await browser.openPage({ onFrame: () => undefined, onExit: () => exited.resolve(left()) });
  expect(left().profile).toEqual(LINKS);
  await page.screenshot().catch(() => undefined);
  expect(await exited.promise).toEqual({ profile: [], temp: [] });
  page.close();
}));

it.skipIf(process.platform === "win32")("names the setting that runs the browser without a sandbox where Chrome said it has none", () => withFakeBrowser("no-sandbox", async ({ browser }) => {
  const failure = await browser.openPage(EVENTS).then(() => null, (error: unknown) => error as Error);
  expect(failure?.message).toContain("OVIS_BROWSER_NO_SANDBOX=1");
}));
