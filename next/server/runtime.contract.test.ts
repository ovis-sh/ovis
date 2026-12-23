import { afterAll, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Entity, Event } from "../protocol/v1.ts";
import { ask } from "./ask.ts";
import { core } from "./core.ts";
import { herdr } from "./herdr.ts";
import { List } from "./list.ts";

/**
 * The same two made-up workspaces in a real herdr and in a real herdr-core, each started for this test alone, must be
 * the same list. In CI herdr-core is there only in the job that sets OVIS_TEST_HC_BIN.
 */
const HERDR = process.env["OVIS_HERDR_BIN"] ?? Bun.which("herdr");
const HC = process.env["OVIS_TEST_HC_BIN"];

// a socket's path has to be short, which the temp folder of a Mac is not
const root = realpathSync(mkdtempSync(join(process.platform === "win32" ? tmpdir() : "/tmp", "next-")));
const env = {
  PATH: process.env["PATH"], HOME: root, SHELL: "/bin/sh", TERM: "xterm-256color", HC_SESSION: "next",
  XDG_CONFIG_HOME: join(root, "config"), XDG_STATE_HOME: join(root, "state"), XDG_RUNTIME_DIR: join(root, "run"),
};
for (const folder of ["config", "state", "run", "shop", "api"]) mkdirSync(join(root, folder), { mode: 0o700 });
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** Asks until the program that was just started answers as wanted. */
async function until<T>(read: () => Promise<T>, wanted: (value: T) => boolean): Promise<T> {
  for (const end = Date.now() + 15_000; ;) {
    const value = await read().catch(() => undefined);
    if (value !== undefined && wanted(value)) return value;
    if (Date.now() > end) throw new Error(`Never came: ${JSON.stringify(value)}`);
    await Bun.sleep(50);
  }
}

/** The list as a person sees it: names instead of the runtime's ids. */
function shown(entities: readonly Entity[]): unknown {
  const panes = new Map(entities.flatMap((entity) => entity.kind === "pane" ? [[entity.id, entity] as const] : []));
  return entities.flatMap((entity) => entity.kind !== "workspace" ? [] : [{
    name: entity.name,
    panes: entity.panes.map((id) => panes.get(id)!).map(({ agent, status, title, folder }) => ({ agent: agent?.name ?? null, status, title, folder })),
  }]);
}
const expected = (status: string) => [
  { name: "Shop", panes: [{ agent: "Claude Code", status, title: "Stop double payments", folder: join(root, "shop") }] },
  { name: "api", panes: [{ agent: null, status: "unknown", title: "api", folder: join(root, "api") }] },
];

/** Listens through a change of the agent's status and through the end of the runtime. */
async function follow(list: List, goOn: () => unknown, stop: () => unknown): Promise<void> {
  const events: Event[] = [];
  const end = await list.listen((event) => events.push(event));
  const [first] = events;
  if (first?.type !== "all") throw new Error("The first event tells everything");
  expect(shown(first.entities)).toEqual(expected("blocked"));

  await goOn();
  const change = await until(async () => events[1], (event) => event !== undefined);
  expect(change).toMatchObject({ type: "change", put: [{ kind: "pane", status: "working", title: "Stop double payments" }], gone: [] });

  await stop();
  const lost = await until(async () => events.at(-1), (event) => event?.type === "change" && event.put[0]?.kind === "pc");
  expect(lost).toMatchObject({ put: [{ kind: "pc", problem: expect.any(String), workspaces: [expect.any(String), expect.any(String)] }], gone: [] });
  end();
}

describe("the list of a real runtime", () => {
  it.skipIf(!HERDR)("herdr: shows it, tells a change, and keeps it when the runtime ends", async () => {
    const server = Bun.spawn([HERDR!, "--session", "next", "server"], { env, stdout: "ignore", stderr: "ignore" });
    try {
      const socket = join(env.XDG_CONFIG_HOME, "herdr/sessions/next/herdr.sock");
      await until(() => ask(socket, "ping"), Boolean);
      const shop = await ask(socket, "workspace.create", { cwd: join(root, "shop"), label: "Shop" }) as { root_pane: { pane_id: string } };
      await ask(socket, "workspace.create", { cwd: join(root, "api") });
      const pane_id = shop.root_pane.pane_id;
      const report = (state: string) => ask(socket, "pane.report_agent", { pane_id, source: "test", agent: "claude", state });
      await ask(socket, "pane.rename", { pane_id, label: "Stop double payments" });
      await report("blocked");
      await follow(new List(herdr(socket), "test", 50), () => report("working"), async () => { server.kill(); await server.exited; });
    } finally { server.kill(); await server.exited; }
  }, 60_000);

  it.skipIf(!HC)("herdr-core: shows it, tells a change, and keeps it when the runtime ends", async () => {
    const hc = async (...args: string[]) => {
      const child = Bun.spawn([HC!, ...args], { env, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
      if (await child.exited !== 0) throw new Error(`hc ${args.join(" ")}: ${await new Response(child.stderr).text()}`);
    };
    const socket = join(env.XDG_RUNTIME_DIR, "herdr-core/next.sock");
    // a program that reports itself as agents do (OSC 7501), and works on once Enter is pressed
    const agent = `say() { printf '\\033]7501;state=%s:app=claude-code\\033\\\\' $1; }; printf '\\033]2;✳ Stop double payments\\033\\\\'; say blocked; read line; say working; sleep 60`;
    try {
      await hc("server", "start");
      await hc("run", "--bg", "--no-parent", "--cwd", join(root, "shop"), "--label", "herdr.space=1", "--label", "ovis.workspace=Shop", "sh", "-c", agent);
      await hc("run", "--bg", "--no-parent", "--cwd", join(root, "api"), "--label", "herdr.space=2", "sleep", "60");
      const runtime = core(socket);
      await until(() => runtime.read(), ({ panes }) => panes[0]?.status === "blocked");
      await follow(new List(runtime, "test", 50), () => ask(socket, "terminal.keys", { terminal: "t1", keys: ["enter"] }), async () => {
        // not `server stop`, which ends the terminals first and answers for a moment that there are none
        process.kill((await ask(socket, "server.status") as { pid: number }).pid, "SIGKILL");
      });
    } finally {
      // the terminals live on in a process of their own: only a core that is asked to stop ends that too
      await hc("server", "start").catch(() => undefined);
      await hc("server", "stop").catch(() => undefined);
    }
  }, 60_000);
});
