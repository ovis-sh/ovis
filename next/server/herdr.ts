import * as z from "zod/mini";
import { AGENTS, agentNamed } from "../agents/index.ts";
import { type Shape, Status } from "../protocol/v1.ts";
import { ask as askOne } from "./ask.ts";
import { find } from "./herdr-find.ts";
import { attaching, controlling, sizeOf } from "./herdr-holds.ts";
import { herdrTerminal } from "./herdr-terminal.ts";
import { Homes, pasted, type Runtime } from "./runtime.ts";
import type { Grid } from "./terminal.ts";

const text = z.nullish(z.string());
/** The conversation, where the agent has a hook that tells herdr. */
const Session = z.nullish(z.object({ value: z.string() }));

/** What is read of herdr's `session.snapshot`; it says a lot more. */
const Snapshot = z.object({
  snapshot: z.object({
    version: z.string(),
    workspaces: z.array(z.object({
      workspace_id: z.string(), label: z.string(), active_tab_id: text,
      worktree: z.nullish(z.object({ repo_key: z.string(), checkout_path: z.string(), is_linked_worktree: z.boolean() })),
    })),
    tabs: z.array(z.object({ tab_id: z.string(), workspace_id: z.string(), label: z.string() })),
    layouts: z.array(z.object({
      tab_id: z.string(), zoomed: z.boolean(), focused_pane_id: z.string(), panes: z.array(z.object({ pane_id: z.string() })),
      splits: z.array(z.object({ id: z.string(), direction: z.enum(["right", "down"]), ratio: z.number() })),
    })),
    panes: z.array(z.object({
      pane_id: z.string(), workspace_id: z.string(), tab_id: z.string(), agent: text, agent_status: z.catch(Status, "unknown"),
      label: text, title: text, terminal_title: text, foreground_cwd: text, cwd: text,
      scroll: z.nullish(z.object({ max_offset_from_bottom: z.number() })),
    })),
    agents: z._default(z.array(z.object({ pane_id: z.string(), terminal_id: z.string(), state_change_seq: z._default(z.number(), 0), agent_session: Session })), []),
  }),
});

const Info = z.object({
  pane: z.object({
    pane_id: z.string(), terminal_id: z.string(), foreground_cwd: text, cwd: text, agent_session: Session,
    scroll: z.nullish(z.object({ offset_from_bottom: z.number(), viewport_rows: z.number() })),
  }),
});
const Agents = z.object({
  agents: z.array(z.object({ pane_id: z.string(), terminal_id: z.string(), agent: text, agent_status: z.catch(Status, "unknown"), state_change_seq: z._default(z.number(), 0) })),
});
const Processes = z.object({
  process_info: z.object({ shell_pid: z.nullish(z.number()), foreground_process_group_id: z.nullish(z.number()), foreground_processes: z.array(z.object({ pid: z.number(), argv: z.nullish(z.array(z.string())) })) }),
});
const Layout = z.object({ layout: z.object({ focused_pane_id: z.string(), area: z.object({ width: z.number(), height: z.number() }), zoomed: z.boolean(), panes: z.array(z.object({ pane_id: z.string(), rect: z.looseObject({ width: z.number(), height: z.number() }) })) }) });
const Made = z.object({ pane_id: z.string() });
const markOf = ({ terminal_id, state_change_seq }: { terminal_id: string; state_change_seq: number }): string => `${terminal_id}.${state_change_seq}`;
const Read = z.object({ read: z.object({ text: z.string() }) });

/** herdr names each split by the way to it (`split_1_01`: first, then second), and tells the panes in their order. */
function shapeOf({ panes, splits }: z.infer<typeof Snapshot>["snapshot"]["layouts"][number]): Shape {
  const left = [...panes], at = new Map(splits.map((split) => [split.id.replace(/^split_\d+_(?:root)?/, ""), split]));
  const shape = (path: string): Shape => {
    const split = at.get(path);
    if (!split) return { pane: left.shift()!.pane_id };
    return { split: split.direction, share: split.ratio, first: shape(`${path}0`), second: shape(`${path}1`) };
  };
  return shape("");
}

const Listed = z.object({ path: z.string(), branch: text, is_detached: z.boolean(), is_prunable: z.boolean(), open_workspace_id: text });
/** A checkout of a large repository takes its time. */
const GIT_MS = 55_000;

/** What herdr lays its panes out in while no window of its own is open. */
const NO_WINDOW = { width: 120, height: 40 };
const hasWindow = ({ width, height }: { width: number; height: number }): boolean => width !== NO_WINDOW.width || height !== NO_WINDOW.height;

/** herdr 1, over its socket. `command`: how its program is started, which alone opens a terminal, on Windows in a way of its own. */
export function herdr(socket: string, command: readonly string[] = [process.env["OVIS_HERDR_BIN"] || "herdr"], windows = process.platform === "win32"): Runtime {
  let last: Promise<unknown> = Promise.resolve();
  /** One after the other, 1 ms each: of calls that come together herdr lets some wait for its next look, 100 ms later. */
  const ask = (method: string, params?: object, access?: AbortSignal): Promise<unknown> => {
    const answer = last.then(() => { access?.throwIfAborted(); return askOne(socket, method, params); });
    last = answer.catch(() => {});
    return answer;
  };
  const info = async (pane_id: string) => Info.parse(await ask("pane.get", { pane_id })).pane;
  const text = async (pane_id: string, how: object): Promise<string> => Read.parse(await ask("pane.read", { pane_id, ...how })).read.text.replaceAll("\r\n", "\n");
  /** The pane's own program first, then what that runs. */
  const processes = async (pane_id: string) => {
    const { shell_pid, foreground_process_group_id: own, foreground_processes: all } = Processes.parse(await ask("pane.process_info", { pane_id })).process_info;
    return { shell: shell_pid ?? null, running: all.map(({ pid, argv }) => ({ pid, argv: argv ?? [] })).sort((a, b) => Number(b.pid === own) - Number(a.pid === own)) };
  };
  /** Which agent it is that herdr calls `told`: one that is built on another it takes for that one. */
  const named = async (pane_id: string, told: string): Promise<string> => {
    const others = AGENTS.filter(({ builtOn }) => builtOn?.id === told);
    if (others.length === 0) return told;
    const own = await processes(pane_id).then(({ running }) => running[0], () => undefined);
    return others.find(({ builtOn }) => builtOn!.runs(own?.argv ?? []))?.id ?? told;
  };
  /** The last pane of a repository's only own workspace takes the workspaces of its worktrees with it, in a herdr that was set to ask nothing. */
  const keepsWorktrees = async (closes: (pane: { pane_id: string; tab_id: string; workspace_id: string }) => boolean): Promise<void> => {
    const { workspaces, panes } = Snapshot.parse(await ask("session.snapshot")).snapshot, workspace = panes.find(closes)?.workspace_id;
    // herdr itself still knows a pane by the id it had in another workspace
    if (!workspace) throw new Error("There is no such pane any more");
    const own = workspaces.find(({ workspace_id }) => workspace_id === workspace)?.worktree;
    const others = workspaces.filter(({ workspace_id, worktree }) => workspace_id !== workspace && worktree && worktree.repo_key === own?.repo_key);
    if (own && !own.is_linked_worktree && others.length > 0 && others.every(({ worktree }) => worktree!.is_linked_worktree) && panes.every((pane) => pane.workspace_id !== workspace || closes(pane))) {
      throw new Error("The workspaces of its worktrees would close with it. Close those first");
    }
  };
  const places = new Homes();
  const layout = async (pane_id: string) => Layout.parse(await ask("pane.layout", { pane_id })).layout;
  return {
    kind: "herdr",
    async read() {
      const { version, workspaces, tabs, layouts, panes, agents } = Snapshot.parse(await ask("session.snapshot")).snapshot;
      return {
        version,
        marks: new Map(agents.map((agent) => [agent.pane_id, markOf(agent)])),
        workspaces: workspaces.map(({ workspace_id: id, label, active_tab_id, worktree }) => {
          const own = panes.filter((pane) => pane.workspace_id === id);
          return {
            kind: "workspace", id, name: label, panes: own.map((pane) => pane.pane_id),
            tabs: tabs.filter((tab) => tab.workspace_id === id).map((tab) => tab.tab_id),
            front: layouts.find(({ tab_id }) => tab_id === active_tab_id)?.focused_pane_id ?? undefined,
            // herdr knows the checkouts it opened as such. Of the others the shell's folder counts: a program may have gone into another one
            folder: worktree?.checkout_path ?? (places.of(id, own.map(({ cwd }) => cwd || "")) || undefined),
            repo: worktree ? { id: worktree.repo_key, linked: worktree.is_linked_worktree } : undefined,
            // it deletes no checkout but one that it opened itself
            ...worktree?.is_linked_worktree ? { worktrees: "deletes", checkout: worktree.checkout_path } : { worktrees: "starts" },
          };
        }),
        tabs: tabs.flatMap(({ tab_id: id, workspace_id, label }) => {
          const layout = layouts.find((one) => one.tab_id === id), place = tabs.filter((tab) => tab.workspace_id === workspace_id).findIndex((tab) => tab.tab_id === id);
          // herdr calls a tab without a name by its place
          return layout ? [{ kind: "tab" as const, id, name: label && label !== String(place + 1) ? label : null, shape: shapeOf(layout), alone: layout.zoomed ? layout.focused_pane_id : null }] : [];
        }),
        panes: await Promise.all(panes.map(async (pane) => {
          const agent = pane.agent ? agentNamed(await named(pane.pane_id, pane.agent)) : null;
          const folder = pane.foreground_cwd || pane.cwd || "", runs = agents.find(({ pane_id }) => pane_id === pane.pane_id);
          return {
            kind: "pane", id: pane.pane_id, agent, status: pane.agent_status, folder,
            given: pane.label || null, ...pane.label ? { named: true as const } : {}, titled: pane.title || pane.terminal_title || null, terminal: `${runs?.terminal_id}.${runs?.agent_session?.value}`,
            ...agent && pane.scroll?.max_offset_from_bottom === 0 ? { whole: true } : {},
          };
        })),
      };
    },
    async state(pane) {
      const found = Agents.parse(await ask("agent.list")).agents.find(({ pane_id }) => pane_id === pane);
      return found?.agent ? { agent: await named(pane, found.agent), status: found.agent_status, mark: markOf(found), since: null } : null;
    },
    async screen(pane) {
      const [{ scroll }, visible] = await Promise.all([info(pane), text(pane, { source: "visible", format: "ansi", strip_ansi: false })]);
      // `visible` is what somebody scrolled to; `recent` ends where the screen does, and may begin above a screen with empty rows
      return scroll?.offset_from_bottom ? await text(pane, { source: "recent", format: "ansi", strip_ansi: false, lines: scroll.viewport_rows }) : visible;
    },
    // asked for its colours, herdr leaves a program's wheel alone: for the bare text it turns the wheel of an idle agent, in front of whoever looks
    history: async (pane, lines) => Bun.stripANSI(await text(pane, { source: "recent_unwrapped", format: "ansi", strip_ansi: false, lines })),
    async type(pane_id, input, access) {
      if ("key" in input) await ask("pane.send_keys", { pane_id, keys: [input.key] }, access);
      else await ask("pane.send_text", { pane_id, text: "command" in input ? `${input.command}\r` : pasted(input.text) }, access);
    },
    async running(pane) {
      const [{ foreground_cwd, cwd, agent_session }, { running }] = await Promise.all([info(pane), processes(pane)]);
      return { folder: foreground_cwd || cwd || "", session: agent_session?.value ?? null, processes: running };
    },
    async open(pane_id, wanted, take) {
      const [{ terminal_id: terminal }, shell] = await Promise.all([info(pane_id), windows ? null : processes(pane_id).then(({ shell }) => shell)]);
      const stands = async () => {
        for (let tries = 1; ; tries++) {
          // it has another name in another workspace, and answers to the first one still
          const { pane_id: own, scroll } = await info(pane_id), { zoomed, focused_pane_id, area, panes } = await layout(own);
          const rect = zoomed && focused_pane_id === own ? area : panes.find((pane) => pane.pane_id === own)?.rect;
          if (rect) return { scroll, area, rect: { zoomed, panes: panes.length, ...rect } };
          // it went there between the two
          if (tries === 3) throw new Error(`${pane_id} has no place`);
        }
      };
      /**
       * herdr tells the rows, and the place it has for the pane, which a scrollbar and maybe borders take from. With a
       * window of its own open the rows count: of two it tells the places in the one in front. While none is, they may be
       * what somebody left who looked, and the place is the size to go by: several panes have borders, unless one has all
       * the rows of its place. A pane that shares a border with the one under it has only its upper one.
       */
      const size = async (): Promise<Grid> => {
        const { scroll, area, rect: { width, height, panes } } = await stands(), rows = scroll?.viewport_rows ?? 0, open = hasWindow(area);
        const near = rows === height - 2 || rows === height - 1, framed = open ? near : panes > 1 && rows !== height;
        // what somebody left who looked at it wider goes no further than its borders
        const most = width - (framed && !open ? 2 : 0);
        // a full screen has no scrollbar, which nobody tells: it is as wide as what stands there
        const shown = (await text(pane_id, { source: "visible", format: "ansi", strip_ansi: false })).split("\n").map((line) => Bun.stringWidth(line));
        return {
          columns: Math.min(most, Math.max(width - (framed ? 3 : 1), ...shown)),
          rows: rows && (open || (framed && near)) ? rows : height - (framed ? 2 : 0),
        };
      };
      return await herdrTerminal({
        hold: (windows ? controlling : attaching)(command, socket, terminal), size: () => windows ? size() : sizeOf(shell),
        place: async () => JSON.stringify((await stands()).rect),
      }, wanted, take);
    },
    async worktrees(workspace_id) {
      return z.object({ worktrees: z.array(Listed) }).parse(await ask("worktree.list", { workspace_id })).worktrees.map(({ path, branch, is_detached, is_prunable, open_workspace_id: open }) =>
        ({ path, branch: branch ?? null, ...is_detached && { detached: true as const }, ...is_prunable && { gone: true as const }, ...open && { open } }));
    },
    async change(change, access) {
      /** Not one after the other: git may take a while, and herdr answers others meanwhile. */
      const byGit = async (method: string, params: object): Promise<unknown> => { access?.throwIfAborted(); return await askOne(socket, method, { workspace_id: "workspace" in change && change.workspace, ...params }, GIT_MS); };
      const act = (method: string, params: object): Promise<unknown> => ask(method, params, access);
      switch (change.do) {
        case "new_workspace": return z.object({ root_pane: Made }).parse(await act("workspace.create", { cwd: change.folder, label: change.name })).root_pane.pane_id;
        case "close_workspace": await keepsWorktrees(({ workspace_id }) => workspace_id === change.workspace); await act("workspace.close", { workspace_id: change.workspace }); break;
        case "new_tab": return z.object({ root_pane: Made }).parse(await act("tab.create", { workspace_id: change.workspace, cwd: change.folder ?? null, label: change.name })).root_pane.pane_id;
        case "new_worktree": return z.object({ root_pane: Made }).parse(await byGit("worktree.create", { branch: change.branch, base: change.base, label: change.name, focus: false })).root_pane.pane_id;
        case "open_worktree": return z.object({ root_pane: Made }).parse(await byGit("worktree.open", { path: change.path, focus: false })).root_pane.pane_id;
        case "delete_worktree": {
          const { workspaces } = Snapshot.parse(await act("session.snapshot", {})).snapshot, shown = workspaces.find(({ workspace_id }) => workspace_id === change.workspace);
          if (shown?.worktree?.checkout_path !== change.folder) throw new Error(`${shown?.label ?? "This workspace"} is not on a worktree at ${change.folder} any more`);
          await byGit("worktree.remove", { force: change.force ?? false });
          break;
        }
        case "split": return z.object({ pane: Made }).parse(await act("pane.split", { target_pane_id: change.pane, direction: change.to })).pane.pane_id;
        case "close": await keepsWorktrees(({ pane_id }) => pane_id === change.pane); await act("pane.close", { pane_id: change.pane }); break;
        case "close_tab": await keepsWorktrees(({ tab_id }) => tab_id === change.tab); await act("tab.close", { tab_id: change.tab }); break;
        case "name": await act("pane.rename", { pane_id: change.pane, label: change.name || null }); break;
        case "name_tab": await act("tab.rename", { tab_id: change.tab, label: change.name }); break;
        case "name_workspace": await act("workspace.rename", { workspace_id: change.workspace, label: change.name }); break;
        case "place_tab": {
          const { tabs } = Snapshot.parse(await ask("session.snapshot")).snapshot, own = tabs.find(({ tab_id }) => tab_id === change.tab)?.workspace_id;
          const order = tabs.filter(({ workspace_id }) => workspace_id === own).map(({ tab_id }) => tab_id), at = change.before === null ? order.length : order.indexOf(change.before);
          if (!own || at < 0) throw new Error("There is no such tab any more");
          // herdr counts the places between the tabs as they stand before this one leaves its own
          await act("tab.move", { tab_id: change.tab, insert_index: at });
          break;
        }
        case "share": await act("layout.set_split_ratio", { tab_id: change.tab, path: change.path, ratio: change.share }); break;
        case "alone": await act("pane.zoom", { pane_id: change.pane, mode: change.on ? "on" : "off" }); break;
      }
      return null;
    },
    watched: async (pane) => hasWindow((await layout(pane)).area),
    // only a look in its own window counts for herdr
    seen: async () => false,
    find: (pane, asked, access) => find((method, params) => ask(method, params, access), pane, asked),
  };
}
