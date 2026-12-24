import * as z from "zod/mini";
import { agentNamed, isAgent } from "../agents/index.ts";
import { panesIn } from "../protocol/shape.ts";
import type { Pane, Status, Workspace } from "../protocol/v1.ts";
import { ask } from "./ask.ts";
import { attach } from "./core-attach.ts";
import { changeCore, isOurs, type Seen } from "./core-change.ts";
import { appLayout, type Kept, OTHER, ownLayout, withPanes } from "./core-layout.ts";
import { coreTerminal } from "./core-terminal.ts";
import { folderName, pasted, type Reading, type Runtime, titleOf } from "./runtime.ts";

const text = z.nullish(z.string());
/** What a program says of itself (OSC 7501). */
const Report = z.object({ app: text, state: text });

/** What is read of a terminal in hc's `terminal.list`; it says a lot more. */
const Terminal = z.object({
  address: z.string(), state: z.string(), cwd: z.string(), name: text, title: text, parent: text,
  turn: z.nullish(z.number()), labels: z._default(z.record(z.string(), z.string()), {}),
  status: z.nullish(Report), records: z._default(z.record(z.string(), Report), {}), status_ms: z.nullish(z.number()),
  foreground: z.nullish(z.object({ name: text, cwd: text })),
});
type Terminal = z.infer<typeof Terminal>;
const Terminals = z.object({ terminals: z.array(Terminal) });
/** `version` is what it is written back with: herdr-core refuses that where somebody else has written it since. */
const Document = z.object({ value: z.optional(z.unknown()), version: z.number() });

/** The checkout Ovis opened a workspace on, which it writes on the workspace's terminals. */
const Checkout = z.object({ repo_key: z.string(), checkout_path: z.string(), is_linked_worktree: z.boolean() });
function checkoutOf({ labels }: Terminal): z.infer<typeof Checkout> | undefined {
  try { return Checkout.parse(JSON.parse(labels["ovis.worktree"] ?? "")); } catch { return undefined; }
}

const markOf = ({ address, turn, status_ms }: Terminal): string => `${address}.${turn ?? 0}.${status_ms ?? 0}`;
const sinceOf = ({ status, status_ms }: Terminal): number | null => status ? status_ms ?? null : null;

/** By address, the turn each terminal had when it was first read. */
type FirstTurns = Map<string, number>;

/**
 * hc's word, but that `herdr.seen` decides between finished and at rest: the last turn somebody looked at, which every
 * Herdr client writes. Where nobody has yet, a turn that ended since the terminal was first read is finished.
 */
function statusOf({ address, turn, labels }: Terminal, state: string | null | undefined, first: FirstTurns): Status {
  if (state === "working" || state === "blocked") return state;
  if (state !== "done" && state !== "idle") return "unknown";
  const seen = labels["herdr.seen"] ?? "";
  const now = turn ?? 0;
  if (/^\d{1,15}$/.test(seen)) return now > Number(seen) ? "done" : "idle";
  return now > (first.get(address) ?? now) ? "done" : state;
}

function paneOf(terminal: Terminal, first: FirstTurns): Pane {
  const { address: id, status, records, foreground, labels, title, name } = terminal;
  const folder = foreground?.cwd || terminal.cwd;
  // a program that waits before its first report, for a trust dialog say, says so in a record of its own
  const report = status ?? Object.values(records).find((record) => record.state === "blocked");
  const program = report?.app ?? (foreground?.name && isAgent(foreground.name) ? foreground.name : null);
  const agent = program ? agentNamed(program) : null, since = agent && sinceOf(terminal);
  return { kind: "pane", id, agent, status: statusOf(terminal, report?.state, first), folder, title: titleOf(labels["ovis.pane"] || name, agent, title, folder), ...since ? { since } : {} };
}

/**
 * hc has terminals and no workspaces or tabs: where a terminal stands says the Herdr app's document, then the terminal's
 * labels, then the terminal that started it. The documents give the order and the shapes, and what neither names comes
 * after, a terminal without a tab in one of its own.
 */
export function arrange(terminals: readonly Terminal[], app: Kept[] | null, own: Kept[], first: FirstTurns = new Map()): Omit<Reading, "version"> {
  // a terminal of another machine this core reaches (`vps/t14`) is not this PC's
  const live = new Map(terminals.filter(({ state, address }) => state === "live" && !address.includes("/")).map((terminal) => [terminal.address, terminal]));
  const placed = new Map((app ?? []).flatMap(({ id, tabs }) => tabs.flatMap((tab) => tab.shape ? panesIn(tab.shape).map((pane) => [pane, { workspace: id, tab: tab.id }] as const) : [])));
  const workspaceOf = (terminal: Terminal, from: readonly string[] = []): string => {
    const parent = terminal.parent && !from.includes(terminal.parent) ? live.get(terminal.parent) : undefined;
    return placed.get(terminal.address)?.workspace ?? (terminal.labels["herdr.space"] || (parent ? workspaceOf(parent, [...from, terminal.address]) : OTHER));
  };
  const kept = app ?? own;
  type Home = { workspace: string; tab: Kept["tabs"][number]; members: Terminal[]; starter?: string | null | undefined };
  // a tab's id has its workspace in it: two of them may have a tab 1 each
  const homes = new Map(kept.flatMap(({ id: workspace, tabs }) => tabs.map((tab) => ({ ...tab, id: `${workspace}:${tab.id}` })).map((tab): [string, Home] => [tab.id, { workspace, tab, members: [] }]))), homeOf = new Map<string, Home>();
  for (const terminal of live.values()) {
    const { address, labels, parent } = terminal, workspace = workspaceOf(terminal);
    const named = placed.get(address)?.tab ?? (labels["herdr.space"] === workspace ? labels["herdr.tab"] : undefined);
    const id = `${workspace}:${named ?? address}`;
    const home = homes.get(id) ?? { workspace, tab: { id, name: null, shape: null, alone: null }, members: [], starter: labels["herdr.space"] ? null : parent };
    homes.set(id, home);
    homeOf.set(address, home);
    home.members.push(terminal);
  }
  // what a terminal started stands right after it, unless it was given a place
  const all = [...homes.values()].filter(({ members }) => members.length > 0), inOrder = new Set<Home>();
  const starterOf = ({ starter }: Home): Home | undefined => starter ? homeOf.get(starter) : undefined;
  const put = (home: Home): void => {
    if (inOrder.has(home)) return;
    inOrder.add(home);
    for (const other of all) if (starterOf(other) === home) put(other);
  };
  for (const home of all) if (!starterOf(home)) put(home);
  for (const home of all) put(home);
  const tabs = [...inOrder].map(({ workspace, tab: { id, name, shape, alone }, members }) => {
    const addresses = members.map(({ address }) => address), agent = members.map((terminal) => paneOf(terminal, first).agent).find(Boolean);
    // the app calls a tab by its agent until somebody names it; what was given here is a name, whatever it says
    const byApp = name && name.toLowerCase() !== agent?.name.toLowerCase() ? name : null, given = members.map(({ labels }) => labels["ovis.tab"]).find(Boolean);
    return { workspace, members, tab: { kind: "tab" as const, id, name: byApp ?? given ?? null, shape: withPanes(shape, addresses), alone: alone && addresses.length > 1 && addresses.includes(alone) ? alone : null } };
  });
  const nameOf = (id: string, members: readonly Terminal[]): string => {
    if (id === OTHER) return "Other terminals";
    const space = app?.find((candidate) => candidate.id === id);
    const given = members.map(({ labels }) => labels["ovis.workspace"] || labels["where"]?.split(" / ")[0]).find(Boolean);
    return space?.name || given || folderName(space?.folder || paneOf(members[0]!, first).folder);
  };
  /** Where a workspace works. The other terminals have nothing in common. */
  const placeOf = (id: string, members: readonly Terminal[]): Pick<Workspace, "folder" | "repo"> => {
    if (id === OTHER) return {};
    const checkout = members.map(checkoutOf).find(Boolean);
    if (checkout) return { folder: checkout.checkout_path, repo: { id: checkout.repo_key, linked: checkout.is_linked_worktree } };
    return { folder: app?.find((candidate) => candidate.id === id)?.folder || members[0]!.cwd };
  };
  const ids = new Set([...kept.map(({ id }) => id), ...tabs.map(({ workspace }) => workspace)]);
  const others = ids.delete(OTHER) ? [OTHER] : [];
  return {
    workspaces: [...ids, ...others].flatMap((id) => {
      const own = tabs.filter(({ workspace }) => workspace === id), panes = own.flatMap(({ tab }) => panesIn(tab.shape)), members = panes.map((pane) => live.get(pane)!);
      return own.length ? [{ kind: "workspace" as const, id, name: nameOf(id, members), panes, tabs: own.map(({ tab }) => tab.id), ...placeOf(id, members) }] : [];
    }),
    tabs: tabs.map(({ tab }) => tab),
    panes: [...live.values()].map((terminal) => paneOf(terminal, first)),
    marks: new Map([...live].map(([address, terminal]) => [address, markOf(terminal)])),
  };
}

const Single = z.extend(Terminal, {
  cols: z.number(), rows: z.number(),
  foreground: z.nullish(z.object({ name: text, pid: z.nullish(z.number()), argv: z.nullish(z.array(z.string())), cwd: text })),
});

/** The size of a terminal nobody looks at, where herdr-core's own configuration names no other. */
const UNWATCHED = { cols: 200, rows: 120 };

/** herdr-core, over its socket. `env`: what a shell started here gets over the core's own environment, which is that of whoever started it. */
export function core(socket: string, env: () => Promise<Record<string, string>> = async () => ({})): Runtime {
  let first: FirstTurns = new Map();
  const look = async (): Promise<Seen> => {
    // the documents before the terminals: so none is missing that whoever wrote them had
    const [app, own] = await Promise.all(["herdr-app", "ovis-layout"].map(async (name) => Document.parse(await ask(socket, "doc.get", { name }))));
    const { terminals } = Terminals.parse(await ask(socket, "terminal.list"));
    first = new Map(terminals.map(({ address, turn }) => [address, first.get(address) ?? turn ?? 0]));
    const layout = appLayout(app!.value);
    const read = arrange(terminals, layout, ownLayout(own!.value), first), by = { terminals, byApp: layout !== null, document: own! };
    return { ...read, ...by, tabs: read.tabs.map((tab) => isOurs(by, tab) ? tab : { ...tab, fixed: true }) };
  };
  const single = async (terminal: string) => Single.parse(await ask(socket, "terminal.get", { terminal }));
  return {
    kind: "herdr-core",
    async read() {
      const [{ workspaces, tabs, panes, marks }, status] = await Promise.all([look(), ask(socket, "server.status")]);
      return { version: (status as { version: string }).version, workspaces, tabs, panes, marks };
    },
    change: (change) => changeCore((method, params) => ask(socket, method, params), look, env, change),
    async state(pane) {
      const terminal = await single(pane);
      const { agent, status } = paneOf(terminal, first);
      return agent && terminal.state === "live" ? { agent: agent.id, status, mark: markOf(terminal), since: sinceOf(terminal) } : null;
    },
    screen: async (pane) => (await attach(socket, await single(pane))).screen,
    async history(terminal, lines) {
      // a program on the alternate screen keeps its own: herdr-core would turn its wheel to read it, in front of whoever looks
      const { screen, alternate } = await attach(socket, await single(terminal));
      if (alternate) return Bun.stripANSI(screen);
      // it answers the whole screen, and so many lines from above that
      const { text } = z.object({ text: z.string() }).parse(await ask(socket, "terminal.read", { terminal, lines }));
      return text.trimEnd().split("\n").slice(-lines).join("\n");
    },
    async type(pane, input) {
      await attach(socket, await single(pane), (keys) => "text" in input ? pasted(input.text) : "command" in input ? `${input.command}\r` : keys(input.key));
    },
    async running(pane) {
      const { cwd, foreground } = await single(pane);
      return { folder: foreground?.cwd || cwd, session: null, processes: foreground?.pid ? [{ pid: foreground.pid, argv: foreground.argv ?? [] }] : [] };
    },
    async open(pane, wanted) {
      const [{ cols: columns, rows }, status] = await Promise.all([single(pane), ask(socket, "server.status")]);
      const { version } = status as { version: string };
      // an older one does not tell who looks that the size has changed
      if (Bun.semver.order(version, "0.1.17") < 0) throw new Error(`herdr-core ${version} is too old to show a terminal here: 0.1.17 or later does`);
      return coreTerminal(socket, pane, { columns, rows }, wanted);
    },
    async watched(pane) {
      const { cols, rows } = await single(pane);
      return cols !== UNWATCHED.cols || rows !== UNWATCHED.rows;
    },
    async seen(terminal, since) {
      const { turn, labels, status_ms } = await single(terminal);
      if ((status_ms ?? null) === since && !((turn ?? 0) <= Number(labels["herdr.seen"] || -1))) await ask(socket, "terminal.label", { terminal, labels: { "herdr.seen": String(turn ?? 0) } });
      return true;
    },
  };
}
