/**
 * Tries a built app as its user does, by the windows that it shows:
 *
 *   first <app>         somebody with no Ovis yet: it is set up by one press, goes on without the app, and is opened again
 *   gone                after its removal nothing is left but settings and terminals
 *   left <old app>      somebody uses the app of 0.5, and quits it
 *   takes <app>         what that left goes on in this one, at the same address
 *
 * It sets Ovis up for whoever runs it, with the service that starts it, so it runs only on a machine that is made for that
 * (CI). `<app>` is the program itself.
 */
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import { installedIn, placesOf } from "../../cli/setup/places.ts";
import { startsAtSignIn } from "../../cli/setup/service.ts";
import { answers } from "../src/ovis.ts";

const [what, program] = process.argv.slice(2), places = placesOf(), PORT = 9455;
if (!process.env["CI"]) throw new Error("This sets Ovis up for the user who runs it, and takes it off again: only for a machine that is made for that (CI=1)");
const data = process.platform === "win32" ? join(process.env["APPDATA"]!, "Ovis") : join(homedir(), process.platform === "darwin" ? "Library/Application Support/Ovis" : ".config/Ovis");
/** Without a systemd of the user, as in a container, Ovis starts all the same but not at sign-in. */
const hasServices = process.platform !== "linux" || Bun.spawnSync(["systemctl", "--user", "show-environment"], { stdout: "ignore", stderr: "ignore" }).exitCode === 0;

function check(is: boolean, what: string): void { if (!is) throw new Error(`NOT: ${what}`); console.log(`  ✓ ${what}`); }
async function until<T>(what: string, look: () => T | Promise<T>, ms = 60_000): Promise<NonNullable<T>> {
  for (const end = Date.now() + ms; ;) {
    const is = await look();
    if (is) return is;
    if (Date.now() > end) throw new Error(`Not within ${ms / 1000} s: ${what}`);
    await Bun.sleep(150);
  }
}

interface Opened { browser: Browser; page: (is: (url: URL) => boolean, ms?: number) => Promise<Page>; quit: () => Promise<void> }
async function open(program: string): Promise<Opened> {
  const words = [program, `--remote-debugging-port=${PORT}`, "--lang=en-US", ...process.platform === "linux" ? ["--no-sandbox"] : []];
  const app = Bun.spawn(process.platform === "linux" && !process.env["DISPLAY"] ? ["xvfb-run", "-a", ...words] : words, { stdin: "ignore", stdout: "inherit", stderr: "inherit", env: { ...process.env, OVIS_TELEMETRY: "0", OVIS_UPDATES: "0" } });
  const browser = await until("the app has a window", () => {
    if (app.exitCode !== null) throw new Error("NOT: the app stays open. Another one of it may run already");
    return chromium.connectOverCDP(`http://127.0.0.1:${PORT}`, { timeout: 5_000 }).catch(() => null);
  });
  const all = (): Page[] => browser.contexts().flatMap((context) => context.pages());
  return {
    browser,
    page: (is, ms) => until("a window at that page", () => all().find((page) => { try { return is(new URL(page.url())); } catch { return false; } }), ms),
    quit: async () => {
      // as its menu does: the app may take its time, and nothing of it is to be left
      await browser.newBrowserCDPSession().then((session) => session.send("Browser.close")).catch(() => {});
      await until("the app has quit", async () => app.exitCode !== null || app.signalCode !== null, 20_000);
      await browser.close().catch(() => {});
    },
  };
}
const isStart = (url: URL): boolean => url.pathname.endsWith("/start.html"), isTray = (url: URL): boolean => url.pathname === "/tray", isMain = (url: URL): boolean => url.protocol === "http:" && !isTray(url);
const head = async (page: Page, text: string): Promise<void> => { await page.getByRole("heading", { name: text }).waitFor({ timeout: 90_000 }); };

async function first(program: string): Promise<void> {
  check(installedIn(places) === null, "this machine has no Ovis yet");
  let app = await open(program), start = await app.page(isStart);
  await head(start, "Where do you want to work?");
  let from = performance.now();
  await start.getByRole("button", { name: /^This computer/ }).click();
  await head(start, "Ready");
  check(true, `Ovis is set up by one press, in ${((performance.now() - from) / 1000).toFixed(1)} s`);
  check(await start.locator("li.is").count() === (hasServices ? 2 : 1), `it says ${hasServices ? "that it starts at sign-in" : "that it does not start at sign-in here"}`);
  check((startsAtSignIn(places) === "yes") === hasServices, "and that is so");
  await start.getByRole("button", { name: "Get started" }).click();
  const main = await app.page(isMain), tray = await app.page(isTray), url = new URL(main.url()).origin;
  check(new URL(main.url()).pathname === "/new", "it leads to new work, as nothing is open yet");
  const has = (page: Page): Promise<string | undefined> => page.evaluate(() => (globalThis as { ovisApp?: { window: string } }).ovisApp?.window);
  check(await has(main) === "main" && await has(tray) === "tray", "its pages know the app");
  await tray.getByRole("button", { name: "Open Ovis" }).waitFor({ state: "attached" });
  await tray.getByRole("switch").waitFor({ state: "attached", timeout: 15_000 }).catch(() => { console.log("  (nothing here keeps this machine awake)"); });
  check(true, "the small window of the tray is drawn");
  await app.quit();
  check(await answers(url), "Ovis goes on without the app");
  from = performance.now();
  app = await open(program);
  await app.page(isMain);
  check(true, `the app opens it again in ${((performance.now() - from) / 1000).toFixed(1)} s, with no question`);
  await app.quit();
  check(installedIn(places)!.byApp, "the app knows this Ovis as its own");
}

const saved = (): { port?: number; server?: { pid?: number } | null } => { try { return JSON.parse(readFileSync(join(data, "desktop.json"), "utf8")) as { port?: number }; } catch { return {}; } };
async function left(old: string): Promise<void> {
  const app = await open(old), port = await until("the former app has its Ovis up", () => saved().server?.pid ? saved().port : undefined, 90_000);
  await until("which answers", () => answers(`http://127.0.0.1:${port}`));
  await app.quit();
  await until("which has ended with it", async () => !await answers(`http://127.0.0.1:${port}`), 20_000);
  check(installedIn(places) === null, `the former app had an Ovis of its own, at ${port}, and installed none`);
}

async function takes(program: string): Promise<void> {
  const { port } = saved(), app = await open(program), start = await app.page(isStart);
  await head(start, "Everything is as you left it");
  await start.getByRole("button", { name: "Get started" }).click();
  check(new URL((await app.page(isMain)).url()).port === String(port), `it goes on at the same address, ${port}, by which a page keeps who is signed in`);
  await app.quit();
  check(readFileSync(join(data, "handed-on"), "utf8").trim() === "app" && readFileSync(join(places.settings, "env"), "utf8").includes(join("Ovis", "server").replaceAll("\\", "\\")), "with the state of the former app where it stood");
}

async function gone(): Promise<void> {
  // the removal of Windows goes on for a while from a copy of itself
  await until("Ovis is gone", () => installedIn(places) === null && !existsSync(join(places.ovis, "releases")) && startsAtSignIn(places) === "no", 90_000);
  check(true, "no Ovis is installed any more, none of its programs is left, and nothing starts it at sign-in");
  check(existsSync(join(places.settings, "env")), "its settings stay");
}

console.log([what, program].filter(Boolean).join(" "));
if (what === "gone") await gone();
else {
  const does = { first, left, takes }[what ?? ""];
  if (!does || !program) throw new Error("usage: bun scripts/e2e.ts <first|left|takes> <app>, or gone");
  await does(program);
}
process.exit(0);
