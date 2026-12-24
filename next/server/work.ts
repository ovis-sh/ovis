import { realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve, sep } from "node:path";
import { AGENTS, agentOf } from "../agents/index.ts";
import { type Agents, type Change, Conversation, type Conversations, type Start } from "../protocol/v1.ts";
import type { Chats } from "./chats.ts";
import type { Runtime } from "./runtime.ts";
import type { Turns } from "./turns.ts";

/** How long a shell may take to come up, with all its owner has it do first. */
const SHELL_MS = 10_000;

/** A shell by its name, whatever stands around it. */
const SHELL = /^-?(?!ssh|mosh)(?:[a-z]*sh|nu|cmd|powershell)(?:\.exe)?$/i;

/** Makes a change, and starts the agent it names in the new terminal: typed there as a person would, so that the shell finds it as it does for them. */
export async function change(runtime: Runtime, wanted: Change, turns: Turns, access: AbortSignal): Promise<string | null> {
  const start = "start" in wanted ? wanted.start : undefined, command = start && commandOf(start);
  if (wanted.do === "new_workspace") {
    const folder = wanted.folder.replace(/^~(?=[\\/]|$)/, homedir());
    if (!(await stat(folder).catch(() => null))?.isDirectory()) throw new Error(`There is no folder ${wanted.folder}`);
    wanted = { ...wanted, folder };
  }
  const pane = await runtime.change(wanted, access);
  // what somebody else types there already comes after it, and not into the same line
  if (pane && command) await turns.take(pane, () => begin(runtime, pane, command, access));
  return pane;
}

async function begin(runtime: Runtime, pane: string, command: string, access: AbortSignal): Promise<void> {
  let typing = false;
  try {
    let before = "", ready = false;
    // it shows its prompt, and nothing it was told to do first is in front of it
    for (const end = Date.now() + SHELL_MS; !ready && Date.now() < end; await Bun.sleep(ready ? 0 : 300)) {
      const [screen, { processes: [front] }] = await Promise.all([runtime.screen(pane).then((text) => Bun.stripANSI(text).trim()), runtime.running(pane)]);
      ready = screen !== "" && screen === before && (!front || front.argv.slice(0, 2).some((word) => SHELL.test(word.split(/[\\/]/).at(-1)!)));
      before = screen;
    }
    if (!ready) throw new Error("its shell shows no prompt yet");
    if (access.aborted) throw new Error("this device has no access any more");
    typing = true;
    await runtime.type(pane, { command }, access);
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    throw new Error(typing && error !== access.reason ? `The new terminal is open, and the agent may have started in it or not: ${why}` : `The new terminal is open, but nothing was started in it: ${why}`, { cause: error });
  }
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
    const parts = shell.stdout.getReader(), text = new TextDecoder(), late = Bun.sleep(5_000);
    while (!/^done$/m.test(out) && out.length < 1_000_000) {
      const part = await Promise.race([parts.read(), late]);
      if (!part?.value) break;
      out += text.decode(part.value, { stream: true });
    }
    shell.kill("SIGKILL");
    // what the shell left running in the background may keep it open
    await parts.cancel();
  } catch { /* no such shell */ }
  return out;
}

const MOST = 50;

/** What was talked about in a folder before, with every agent that can go on with it. */
export async function conversations(runtime: Runtime, chats: Chats, folder: string): Promise<Conversations> {
  // Windows signs in to whatever PC a path leads to, and what a record says is not to be trusted with that: there no link is followed
  const windows = process.platform === "win32", real = async (path: string): Promise<string> => windows ? resolve(path).toLowerCase() : await realpath(path).catch(() => path);
  const asked = folder.replace(/^~(?=[\\/]|$)/, homedir()), here = await real(asked);
  const found = (await Promise.all(AGENTS.flatMap(({ id, name, records, ...agent }) => agent.start && records ? [(async () => {
    const all = await (async () => await records.of({ folder: windows ? asked : here, processes: [], session: null, past: true }))().catch(() => []);
    return await Promise.all(all.map(async (record) => {
      // one that cannot be read is not offered
      const about = await (async () => await records.about(record))().catch(() => null);
      if (!about || await real(about.folder) !== here) return [];
      const { data } = Conversation.safeParse({ ...about, agent: { id, name }, pane: null });
      return data ? [{ ...data, record }] : [];
    }));
  })()] : []))).flat(2).sort((a, b) => b.at - a.at).slice(0, MOST);
  const { panes } = await runtime.read(), open = new Map<string, string>();
  await Promise.all(panes.map(async ({ id, agent, folder }) => {
    // a shell names a folder by the link it came through
    if (!agent || (!agentOf(agent.id)?.records?.anywhere && !join(await real(folder), sep).startsWith(join(here, sep)))) return;
    const { chat } = await chats.find(id).catch(() => ({ chat: null }));
    if (chat) open.set(chat.record, id);
  }));
  return { conversations: found.map(({ record, ...conversation }) => ({ ...conversation, pane: open.get(record) ?? null })) };
}
