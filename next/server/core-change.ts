import type { Change, Pane, Tab, Workspace } from "../protocol/v1.ts";
import { Refusal } from "./ask.ts";
import { isOwn, type Kept, OTHER, ownDocument, panesOf, shareAt, splitAt, withPanes } from "./core-layout.ts";

/** herdr-core as it was read last, with what a change of its tabs has to know. */
export interface Seen {
  workspaces: Workspace[];
  tabs: Tab[];
  panes: Pane[];
  terminals: readonly { address: string; labels: Record<string, string> }[];
  /** The Herdr app arranges this core: its document says what stands where, and only the app writes that. */
  byApp: boolean;
  /** Ovis's own document. */
  document: { value?: unknown; version: number };
}

/** What a terminal of the same workspace is labeled with too, so that neither its name nor its worktree goes with the first one that is closed. */
const SHARED = ["ovis.workspace", "ovis.worktree"];
const pick = (labels: Record<string, string>, names: readonly string[]): Record<string, string> => Object.fromEntries(names.flatMap((name) => labels[name] ? [[name, labels[name]]] : []));

/**
 * A change of the tabs on herdr-core, which has none: which one a terminal is in are labels on it, and how a tab is
 * divided is in a document (docs/herdr-core-layout.md).
 */
export async function changeCore(
  ask: (method: string, params: object) => Promise<unknown>, look: () => Promise<Seen>, env: () => Promise<Record<string, string>>, change: Change,
): Promise<string | null> {
  const seen = await look();
  const labelsOf = ({ terminals }: Seen, pane: string): Record<string, string> => terminals.find(({ address }) => address === pane)?.labels ?? {};
  /** One that labels make, which can take another pane, not the place of a terminal by itself. */
  const isMade = (now: Seen, tab: Tab): boolean => labelsOf(now, panesOf(tab.shape)[0]!)["herdr.tab"] === tab.id;
  const label = (panes: readonly string[], labels: Record<string, string>) => Promise.all(panes.map((terminal) => ask("terminal.label", { terminal, labels })));
  const end = (panes: readonly string[]) => Promise.all(panes.map(async (terminal) => {
    await ask("terminal.kill", { terminal });
    await ask("terminal.rm", { terminal });
  }));
  const tabWith = (pane: string): Tab => {
    const tab = seen.tabs.find(({ shape }) => panesOf(shape).includes(pane));
    if (!tab) throw new Error(`There is no pane ${pane}`);
    return tab;
  };
  const tabOf = (id: string): Tab => {
    const tab = seen.tabs.find((one) => one.id === id);
    if (!tab) throw new Error(`There is no tab ${id}`);
    return tab;
  };
  const run = async (cwd: string, labels: Record<string, string>): Promise<string> => {
    const colours: Record<string, string> = process.platform === "win32" ? {} : { TERM: "xterm-256color", COLORTERM: "truecolor" };
    // `keep`: where its program is lost with the core, a shell comes back in its place. `seen`: nothing has finished in it yet
    return (await ask("terminal.run", { keep: true, cwd, env: { ...await env(), ...colours }, labels: { "herdr.seen": "0", ...labels } }) as { address: string }).address;
  };
  const mayChange = (now: Seen): void => {
    if (now.byApp) throw new Error("The Herdr app arranges the tabs on this PC");
    if (!isOwn(now.document.value)) throw new Error("A newer Ovis arranges the tabs on this PC");
  };
  const mayArrange = (now: Seen, id: string): void => {
    mayChange(now);
    const tab = now.tabs.find((one) => one.id === id);
    if (!tab || !isMade(now, tab)) throw new Error("This terminal is in no tab that can be divided");
  };
  /** Writes the document with one tab changed; from the start again where somebody else has written it in between. */
  const arrange = async (id: string, edit: (tab: Tab) => Partial<Tab>, now: Seen, tries = 2): Promise<void> => {
    mayArrange(now, id);
    const workspaces = now.workspaces.filter((workspace) => workspace.id !== OTHER).map((workspace): Kept => ({
      id: workspace.id, name: null, folder: null,
      tabs: now.tabs.filter((tab) => workspace.tabs.includes(tab.id) && isMade(now, tab)).map((tab) => tab.id === id ? { ...tab, ...edit(tab) } : tab),
    }));
    try { await ask("doc.set", { name: "ovis-layout", value: ownDocument(workspaces), version: now.document.version }); } catch (error) {
      if (tries === 1 || !(error instanceof Refusal && error.kind === "conflict")) throw error;
      await arrange(id, edit, await look(), tries - 1);
    }
  };

  switch (change.do) {
    case "new_tab": {
      mayChange(seen);
      const workspace = seen.workspaces.find(({ id }) => id === change.workspace);
      if (!workspace) throw new Error(`There is no workspace ${change.workspace}`);
      const [beside] = workspace.panes, folder = change.folder ?? seen.panes.find(({ id }) => id === beside)!.folder;
      return await run(folder, workspace.id === OTHER ? {} : {
        ...pick(labelsOf(seen, beside!), SHARED), "ovis.workspace": workspace.name, "herdr.space": workspace.id, "herdr.tab": `ovis-${crypto.randomUUID()}`,
      });
    }
    case "split": {
      const tab = tabWith(change.pane), labels = labelsOf(seen, change.pane);
      mayArrange(seen, tab.id);
      const made = await run(seen.panes.find(({ id }) => id === change.pane)!.folder, pick(labels, [...SHARED, "ovis.tab", "herdr.space", "herdr.tab"]));
      const edit = ({ shape }: Tab): Partial<Tab> => {
        const panes = panesOf(shape);
        if (!panes.includes(change.pane) || !panes.includes(made)) throw new Error("somebody moved one of the two");
        return { shape: splitAt(withPanes(shape, panes.filter((pane) => pane !== made)), change.pane, made, change.to), alone: null };
      };
      try { await arrange(tab.id, edit, await look()); } catch (error) {
        throw new Error(`The new terminal runs, but not where it was wanted: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
      }
      return made;
    }
    case "close": await end([change.pane]); break;
    case "close_tab": await end(panesOf(tabOf(change.tab).shape)); break;
    case "name": await label([change.pane], { "ovis.pane": change.name }); break;
    case "name_tab":
      mayChange(seen);
      await label(panesOf(tabOf(change.tab).shape), { "ovis.tab": change.name });
      break;
    case "share": await arrange(change.tab, ({ shape }) => ({ shape: shareAt(shape, change.path, change.share) }), seen); break;
    case "alone": await arrange(tabWith(change.pane).id, () => ({ alone: change.on ? change.pane : null }), seen); break;
  }
  return null;
}
