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

const SHELL = /^-?(?:(?:ba|z|fi|da|a|k|mk|c|tc|pw|xon|elvi)?sh|powershell|nu|cmd)(?:\.exe)?$/i;
/** The shell a program is, by its name; one of them is written in Python. */
function shellOf(argv: readonly string[]): string | undefined {
  const [first = "", second = ""] = argv.map((word) => word.split(/[\\/]/).at(-1)!);
  return [/^python/.test(first) ? second : first].find((name) => SHELL.test(name));
}

/** Makes a change, and starts the agent it names in the new terminal: typed there as a person would, so that the shell finds it as it does for them. */
export async function change(runtime: Runtime, wanted: Change, turns: Turns, access: AbortSignal): Promise<string | null> {
  const start = "start" in wanted ? wanted.start : undefined, command = start && commandOf(start);
  if (wanted.do === "new_workspace") {
    const folder = wanted.folder.replace(/^~(?=[\\/]|$)/, homedir());
    if (!(await stat(folder).catch(() => null))?.isDirectory()) throw new Error(`There is no folder ${wanted.folder}`);
    wanted = { ...wanted, folder };
  }
  // herdr-core would take this folder by itself, and then nobody knew whether the shell is still in it
  if (wanted.do === "new_tab" && start && !wanted.folder && runtime.kind === "herdr-core") {
    const { workspace } = wanted, { folder } = (await runtime.read()).workspaces.find(({ id }) => id === workspace) ?? {};
    if (folder) wanted = { ...wanted, folder };
  }
  const pane = await runtime.change(wanted, access);
  // what somebody else types there already comes after it, and not into the same line
  if (pane && command) await turns.take(pane, () => begin(runtime, pane, command, "folder" in wanted ? wanted.folder : undefined, access));
  return pane;
}

async function begin(runtime: Runtime, pane: string, command: string, wanted: string | undefined, access: AbortSignal): Promise<void> {
  let typing = false;
  try {
    let before = "", shell: string | undefined;
    // it shows its prompt, and nothing it was told to do first is in front of it
    for (const end = Date.now() + SHELL_MS; Date.now() < end; await Bun.sleep(300)) {
      const [screen, { folder, processes: [front] }] = await Promise.all([runtime.screen(pane).then((text) => Bun.stripANSI(text).trim()), runtime.running(pane)]);
      shell = front && shellOf(front.argv);
      if (shell && screen && screen === before) {
        // what its owner has it do first may lead elsewhere
        if (wanted && folder && await real(folder) !== await real(wanted)) throw new Error(`its shell went to ${folder}`);
        break;
      }
      shell = undefined;
      before = screen;
    }
    if (!shell) throw new Error("its shell shows no prompt yet");
    if (access.aborted) throw new Error("this device has no access any more");
    const input = { command: /^cmd\b/i.test(shell) ? itself(command) : command };
    typing = true;
    await runtime.type(pane, input, access);
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    throw new Error(typing && error !== access.reason ? `The new terminal is open, and the agent may have started in it or not: ${why}` : `The new terminal is open, but nothing was started in it: ${why}`, { cause: error });
  }
}

/** cmd.exe looks in the folder it is in before anywhere else, and that folder may be anybody's repository: it is told which program is meant. */
function itself(command: string): string {
  const [program, ...rest] = command.split(" "), path = Bun.which(program!);
  if (!path) throw new Error(`There is no ${program} on this PC`);
  return [`"${path}"`, ...rest].join(" ");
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
  let out = "", shell: Bun.Subprocess<"ignore", "pipe", "ignore">;
  try {
    // in a session of its own: an interactive shell takes the terminal it was started from
    shell = Bun.spawn([process.env["SHELL"] || "/bin/sh", "-lic", `${script}; echo; echo done`], { stdin: "ignore", stdout: "pipe", stderr: "ignore", detached: true });
  } catch { return out; /* no such shell */ }
  const parts = shell.stdout.getReader(), text = new TextDecoder(), late = Bun.sleep(5_000);
  try {
    while (!/^done$/m.test(out) && out.length < 1_000_000) {
      const part = await Promise.race([parts.read(), late]);
      if (!part?.value) break;
      out += text.decode(part.value, { stream: true });
    }
  } finally {
    // with all it started and waits for
    try { process.kill(-shell.pid, "SIGKILL"); } catch { /* it is over */ }
    // what left its group may keep it open
    await parts.cancel().catch(() => {});
  }
  return out;
}

const MOST = 50;

/** One spelling for one folder. Windows signs in to whatever PC a path leads to, and what a record says is not to be trusted with that: there no link is followed. */
const real = async (path: string): Promise<string> => process.platform === "win32" ? resolve(path).toLowerCase() : await realpath(path).catch(() => path);

/** What was talked about in a folder before, with every agent that can go on with it. */
export async function conversations(runtime: Runtime, chats: Chats, folder: string): Promise<Conversations> {
  const asked = folder.replace(/^~(?=[\\/]|$)/, homedir()), here = await real(asked);
  const found = (await Promise.all(AGENTS.flatMap(({ id, name, records, ...agent }) => agent.start && records ? [(async () => {
    const all = await (async () => await records.of({ folder: process.platform === "win32" ? asked : here, processes: [], session: null, past: true }))().catch(() => []);
    return await Promise.all(all.map(async (record) => {
      // one that cannot be read is not offered
      const about = await (async () => { const said = await records.about(record); return said && (await Promise.all([said.folder, ...said.others ?? []].map(real))).includes(here) ? said : null; })().catch(() => null);
      if (!about) return [];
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
