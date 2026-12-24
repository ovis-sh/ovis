import * as z from "zod/mini";
import { agentNamed, agentOf, isAgent } from "../agents/index.ts";
import type { Pane, Status, Workspace } from "../protocol/v1.ts";
import { ask } from "./ask.ts";
import { attach } from "./core-attach.ts";
import { coreTerminal } from "./core-terminal.ts";
import { folderName, pasted, type Reading, type Runtime, titleOf } from "./runtime.ts";

const text = z.nullish(z.string());
/** What a program says of itself (OSC 7501). */
const Report = z.object({ app: text, state: text, msg: text });

/** What is read of a terminal in hc's `terminal.list`; it says a lot more. */
const Terminal = z.object({
  address: z.string(), state: z.string(), cwd: z.string(), name: text, title: text, parent: text,
  turn: z.nullish(z.number()), labels: z._default(z.record(z.string(), z.string()), {}),
  status: z.nullish(Report), records: z._default(z.record(z.string(), Report), {}), status_ms: z.nullish(z.number()),
  foreground: z.nullish(z.object({ name: text, cwd: text })),
});
type Terminal = z.infer<typeof Terminal>;
const Terminals = z.object({ terminals: z.array(Terminal) });

/** The Herdr app's document `herdr-app` and Ovis's `ovis-layout` (docs/herdr-core-layout.md), as far as they are alike. */
const Layout = z.catch(z.object({
  spaces: z.optional(z.array(z.looseObject({ id: z.string(), name: text, folder: text }))),
  workspaces: z.optional(z.array(z.looseObject({ id: z.string() }))),
}), {});
const layoutOf = (answer: unknown) => Layout.parse((answer as { value?: unknown }).value ?? {});

/** The checkout Ovis opened a workspace on, which it writes on the workspace's terminals. */
const Checkout = z.object({ repo_key: z.string(), checkout_path: z.string(), is_linked_worktree: z.boolean() });
function checkoutOf({ labels }: Terminal): z.infer<typeof Checkout> | undefined {
  try { return Checkout.parse(JSON.parse(labels["ovis.worktree"] ?? "")); } catch { return undefined; }
}

/** The id the old Ovis has for it too. */
const OTHER = "hc-other";

/** Every terminal a layout names, in its order: `leaf` in Ovis's document, `terminal` in the app's. */
function* terminalsIn(node: unknown): Generator<string> {
  if (node === null || typeof node !== "object") return;
  for (const [key, value] of Object.entries(node)) {
    if ((key === "leaf" || key === "terminal") && typeof value === "string") yield value;
    else yield* terminalsIn(value);
  }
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
  const background = agent && report?.state === "working" && agentOf(agent.id)?.background?.told(report.msg ?? "");
  return { kind: "pane", id, agent, status: statusOf(terminal, report?.state, first), folder, title: titleOf(labels["ovis.pane"] || name, agent, title, folder), ...background ? { background } : since ? { since } : {} };
}

/**
 * hc has terminals and no workspaces: which one a terminal is in says the Herdr app's document, then the terminal's
 * label, then the terminal that started it. The documents give the order, and what neither names comes after.
 */
export function arrange(terminals: readonly Terminal[], app: z.infer<typeof Layout>, own: z.infer<typeof Layout>, first: FirstTurns = new Map()): Omit<Reading, "version"> {
  // a terminal of another machine this core reaches (`vps/t14`) is not this PC's
  const live = new Map(terminals.filter(({ state, address }) => state === "live" && !address.includes("/")).map((terminal) => [terminal.address, terminal]));
  const spaces = app.spaces ?? own.workspaces ?? [];
  const placed = new Map((app.spaces ?? []).flatMap((space) => [...terminalsIn(space)].map((address) => [address, space.id] as const)));
  const workspaceOf = (terminal: Terminal, from: readonly string[] = []): string => {
    const parent = terminal.parent && !from.includes(terminal.parent) ? live.get(terminal.parent) : undefined;
    return placed.get(terminal.address) ?? (terminal.labels["herdr.space"] || (parent ? workspaceOf(parent, [...from, terminal.address]) : OTHER));
  };
  const inOrder = new Set([...[...terminalsIn(spaces)].filter((address) => live.has(address)), ...live.keys()]);
  const groups = new Map<string, Terminal[]>(spaces.map(({ id }) => [id, []]));
  for (const address of inOrder) {
    const terminal = live.get(address)!;
    const id = workspaceOf(terminal);
    groups.set(id, [...groups.get(id) ?? [], terminal]);
  }
  const others = groups.get(OTHER);
  if (others && groups.delete(OTHER)) groups.set(OTHER, others);
  const nameOf = (id: string, members: readonly Terminal[]): string => {
    if (id === OTHER) return "Other terminals";
    const space = app.spaces?.find((candidate) => candidate.id === id);
    const given = members.map(({ labels }) => labels["ovis.workspace"] || labels["where"]?.split(" / ")[0]).find(Boolean);
    return space?.name || given || folderName(space?.folder || paneOf(members[0]!, first).folder);
  };
  /** Where a workspace works. The other terminals have nothing in common. */
  const placeOf = (id: string, members: readonly Terminal[]): Pick<Workspace, "folder" | "repo"> => {
    if (id === OTHER) return {};
    const checkout = members.map(checkoutOf).find(Boolean);
    if (checkout) return { folder: checkout.checkout_path, repo: { id: checkout.repo_key, linked: checkout.is_linked_worktree } };
    return { folder: app.spaces?.find((space) => space.id === id)?.folder || members[0]!.cwd };
  };
  return {
    workspaces: [...groups].filter(([, members]) => members.length > 0)
      .map(([id, members]) => ({ kind: "workspace", id, name: nameOf(id, members), panes: members.map(({ address }) => address), ...placeOf(id, members) })),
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

/** herdr-core, over its socket. */
export function core(socket: string): Runtime {
  let first: FirstTurns = new Map();
  const single = async (terminal: string) => Single.parse(await ask(socket, "terminal.get", { terminal }));
  return {
    kind: "herdr-core", tellsBackground: true,
    async read() {
      const [list, app, own, status] = await Promise.all([
        ask(socket, "terminal.list"), ask(socket, "doc.get", { name: "herdr-app" }), ask(socket, "doc.get", { name: "ovis-layout" }), ask(socket, "server.status"),
      ]);
      const { terminals } = Terminals.parse(list);
      first = new Map(terminals.map(({ address, turn }) => [address, first.get(address) ?? turn ?? 0]));
      return { version: (status as { version: string }).version, ...arrange(terminals, layoutOf(app), layoutOf(own), first) };
    },
    async state(pane) {
      const terminal = await single(pane);
      const { agent, status, background } = paneOf(terminal, first);
      return agent && terminal.state === "live" ? { agent: agent.id, status, background, mark: markOf(terminal), since: sinceOf(terminal) } : null;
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
      await attach(socket, await single(pane), (keys) => "text" in input ? pasted(input.text) : keys(input.key));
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
