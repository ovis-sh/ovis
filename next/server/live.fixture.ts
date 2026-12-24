import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ask } from "./ask.ts";
import { core } from "./core.ts";
import { herdr } from "./herdr.ts";
import type { Runtime } from "./runtime.ts";

/**
 * For tests: a real herdr and a real herdr-core, each started in a folder of its own and gone after the test. In CI
 * herdr-core is there only in the job that sets OVIS_TEST_HC_BIN.
 */
export const HERDR = process.env["OVIS_HERDR_BIN"] ?? Bun.which("herdr") ?? undefined;
const HC = process.env["OVIS_TEST_HC_BIN"];

export interface Live extends AsyncDisposable {
  runtime: Runtime;
  root: string;
  env: Record<string, string | undefined>;
  socket: string;
  /** Runs a program in a workspace of its own and answers its pane. */
  open(folder: string, argv: readonly string[]): Promise<string>;
  /** Ends the runtime without a word to its terminals. */
  kill(): Promise<unknown>;
}

function place(): { root: string; env: Record<string, string | undefined> } {
  // a socket's path has to be short, which the temp folder of a Mac is not
  const root = realpathSync(mkdtempSync(join(process.platform === "win32" ? tmpdir() : "/tmp", "next-")));
  for (const folder of ["config", "state", "run"]) mkdirSync(join(root, folder), { mode: 0o700 });
  return { root, env: {
    PATH: process.env["PATH"], HOME: root, SHELL: "/bin/sh", TERM: "xterm-256color", HC_SESSION: "next",
    XDG_CONFIG_HOME: join(root, "config"), XDG_STATE_HOME: join(root, "state"), XDG_RUNTIME_DIR: join(root, "run"),
  } };
}

/** Asks until the answer is as wanted. */
export async function until<T>(read: () => Promise<T> | T, wanted: (value: T) => boolean = Boolean, ms = 15_000): Promise<T> {
  for (const end = Date.now() + ms; ;) {
    const value = await Promise.resolve().then(read).catch(() => undefined);
    if (value !== undefined && wanted(value)) return value;
    if (Date.now() > end) throw new Error(`Never came: ${JSON.stringify(value)}`);
    await Bun.sleep(25);
  }
}

/** `windows`: as it is opened there, which works here too. */
async function startHerdr(windows = false): Promise<Live> {
  const { root, env } = place();
  const server = Bun.spawn([HERDR!, "--session", "next", "server"], { env, stdout: "ignore", stderr: "ignore" });
  const socket = join(root, "config/herdr/sessions/next/herdr.sock");
  const kill = (): Promise<unknown> => { server.kill(); return server.exited; };
  const end = async (): Promise<void> => { await kill(); rmSync(root, { recursive: true, force: true }); };
  await until(() => ask(socket, "ping")).catch(async (error: unknown) => { await end(); throw error; });
  return {
    runtime: herdr(socket, [HERDR!], windows), root, env, socket, kill,
    async open(folder, argv) {
      const { root_pane: { pane_id } } = await ask(socket, "workspace.create", { cwd: folder }) as { root_pane: { pane_id: string } };
      const line = argv.map((word) => `'${word.replaceAll("'", `'\\''`)}'`).join(" ");
      await ask(socket, "pane.send_text", { pane_id, text: `exec ${line}\r` });
      return pane_id;
    },
    [Symbol.asyncDispose]: end,
  };
}

async function startCore(): Promise<Live> {
  const { root, env } = place();
  const hc = async (...args: string[]): Promise<string> => {
    const child = Bun.spawn([HC!, ...args], { env, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
    const [out, error] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
    if (await child.exited !== 0) throw new Error(`hc ${args.join(" ")}: ${error}`);
    return out;
  };
  const socket = join(root, "run/herdr-core/next.sock");
  const end = async (): Promise<void> => {
    await hc("server", "stop").catch(() => undefined);
    rmSync(root, { recursive: true, force: true });
  };
  await hc("server", "start").catch(async (error: unknown) => { await end(); throw error; });
  return {
    runtime: core(socket), root, env, socket,
    open: async (folder, argv) => (JSON.parse(await hc("run", "--bg", "--no-parent", "--cwd", folder, ...argv)) as { address: string }).address,
    // not `server stop`, which ends the terminals first and answers for a moment that there are none
    kill: async () => process.kill((await ask(socket, "server.status") as { pid: number }).pid, "SIGKILL"),
    async [Symbol.asyncDispose]() {
      // the terminals live on in a process of their own: only a core that is asked to stop ends that too
      await hc("server", "start").catch(() => undefined);
      await end();
    },
  };
}

/** Each runtime, for `it.each`-like loops: whether it is here, and how to start one. */
export const LIVE = [
  { name: "herdr", here: Boolean(HERDR), start: () => startHerdr() },
  { name: "herdr-core", here: Boolean(HC), start: startCore },
] as const;
export const LIVE_ON_WINDOWS = { name: "herdr as on Windows", here: Boolean(HERDR), start: () => startHerdr(true) } as const;
