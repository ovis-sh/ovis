import { realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join, sep } from "node:path";
import { AGENTS, agentOf } from "../agents/index.ts";
import type { Agents, Change, Conversations, Start } from "../protocol/v1.ts";
import type { Chats } from "./chats.ts";
import type { Runtime } from "./runtime.ts";

/** How long a shell may take to come up, with all its owner has it do first. */
const SHELL_MS = 10_000;

/** Makes a change, and starts the agent it names in the new terminal: typed there as a person would, so that the shell finds it as it does for them. */
export async function change(runtime: Runtime, wanted: Change, access: AbortSignal, make: Runtime["change"] = (one) => runtime.change(one, access)): Promise<string | null> {
  const start = "start" in wanted ? wanted.start : undefined, command = start && commandOf(start);
  if (wanted.do === "new_workspace") {
    const folder = wanted.folder.replace(/^~(?=[\\/]|$)/, homedir());
    if (!(await stat(folder).catch(() => null))?.isDirectory()) throw new Error(`There is no folder ${wanted.folder}`);
    wanted = { ...wanted, folder };
  }
  const pane = await make(wanted);
  if (!pane || !command) return pane;
  try {
    let before = "";
    for (const end = Date.now() + SHELL_MS; Date.now() < end; await Bun.sleep(300)) {
      const screen = Bun.stripANSI(await runtime.screen(pane)).trim();
      if (screen && screen === before) break;
      before = screen;
    }
    if (access.aborted) throw new Error("this device has no access any more");
    await runtime.type(pane, { command });
  } catch (error) {
    throw new Error(`The new terminal is open, but nothing was started in it: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
  return pane;
}

function commandOf({ agent, resume }: Start): string {
  const argv = agentOf(agent)?.start?.(resume ? { resume } : {});
  if (!argv) throw new Error(`Nobody knows how to start ${agent}`);
  // no word of it has anything in it a shell reads: the protocol lets no other `resume` in
  return argv.join(" ");
}

let known: { at: number; agents: Promise<Agents> } | null = null;

/** The agents a terminal here would find; looked for again after a minute. */
export function installed(): Promise<Agents> {
  if (!known || Date.now() - known.at > 60_000) known = { at: Date.now(), agents: find() };
  return known.agents;
}

async function find(): Promise<Agents> {
  const all = AGENTS.flatMap((agent) => agent.start ? [{ id: agent.id, name: agent.name, program: agent.start({})[0]! }] : []);
  const here = new Set(all.filter(({ program }) => Bun.which(program)).map(({ program }) => program));
  // where installers put them, often only the person's own shell knows
  if (process.platform !== "win32" && here.size < all.length) {
    for (const [, program] of (await said(all.map(({ program }) => `command -v ${program} >/dev/null && echo "has ${program}"`).join("; "))).matchAll(/^has (\S+)$/gm)) here.add(program!);
  }
  return { agents: all.filter(({ program }) => here.has(program)).map(({ id, name }) => ({ id, name })) };
}

/** What the person's shell answers to `script`, or as much as it has after five seconds. */
async function said(script: string): Promise<string> {
  let out = "";
  try {
    // in a session of its own: an interactive shell takes the terminal it was started from
    const shell = Bun.spawn([process.env["SHELL"] || "/bin/sh", "-lic", `${script}; echo; echo done`], { stdin: "ignore", stdout: "pipe", stderr: "ignore", detached: true });
    const read = (async () => {
      const text = new TextDecoder();
      // what the shell left running in the background may keep this open
      for await (const part of shell.stdout) if (/^done$/m.test(out += text.decode(part, { stream: true }))) break;
    })();
    await Promise.race([read, Bun.sleep(5_000)]);
    shell.kill("SIGKILL");
  } catch { /* no such shell */ }
  return out;
}

const MOST = 50;

/** What was talked about in a folder before, with every agent that can go on with it. */
export async function conversations(runtime: Runtime, chats: Chats, folder: string): Promise<Conversations> {
  const real = (path: string): Promise<string> => realpath(path).catch(() => path);
  const here = await real(folder.replace(/^~(?=[\\/]|$)/, homedir()));
  const found = (await Promise.all(AGENTS.flatMap(({ id, name, records, ...agent }) => agent.start && records ? [(async () => {
    const all = await records.of({ folder: here, processes: [], session: null }).catch(() => []);
    return await Promise.all(all.map(async (record) => {
      // one that cannot be read is not offered
      const about = await (async () => await records.about(record))().catch(() => null);
      return about && await real(about.folder) === here ? [{ record, agent: { id, name }, resume: about.resume, title: about.title, at: about.at }] : [];
    }));
  })()] : []))).flat(2).sort((a, b) => b.at - a.at).slice(0, MOST);
  const { panes } = await runtime.read(), open = new Map<string, string>();
  await Promise.all(panes.filter(({ agent }) => agent).map(async ({ id, folder }) => {
    // a shell names a folder by the link it came through
    if (!join(await real(folder), sep).startsWith(join(here, sep))) return;
    const { chat } = await chats.find(id).catch(() => ({ chat: null }));
    if (chat) open.set(chat.record, id);
  }));
  return { conversations: found.map(({ record, ...conversation }) => ({ ...conversation, pane: open.get(record) ?? null })) };
}
