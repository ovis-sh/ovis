import { panesIn } from "../protocol/shape.ts";
import type { Pane, Pc, Question, Tab, Workspace } from "../protocol/v1.ts";
import { keep } from "./kept.ts";
import { PcConnection, type PcKept, type PcView } from "./pc.ts";

const KEEP_EVERY_MS = 1_000;

/** Every PC of the list, each on a connection of its own: one that is off takes nothing from the others. */
export class Pcs {
  #connections = new Map<string, PcConnection>();
  #views: readonly PcView[] = [];
  #changed = new Set<() => void>();
  #keeping: ReturnType<typeof setTimeout> | undefined;
  /** How old what was written last is: a tab that has heard nothing since has nothing to write, and another one may. */
  #written = new Map<string, number>();

  /** `before` is what was kept of each PC, by its address. The PC the page came from leads, and names the others. */
  constructor(private readonly before: Map<string, PcKept>, private readonly usage = false) { this.#look(); }

  readonly views = (): readonly PcView[] => this.#views;
  readonly subscribe = (changed: () => void): (() => void) => {
    this.#changed.add(changed);
    return () => { this.#changed.delete(changed); };
  };

  wake(): void { for (const connection of this.#connections.values()) connection.wake(); }

  /** Writes down what the PCs show, at once: a page put away may never come back. */
  keepNow = (): void => {
    clearTimeout(this.#keeping);
    this.#keeping = undefined;
    for (const { address, entities, seen, watch } of this.#views) {
      if (seen === null || seen === (this.#written.get(address) ?? this.before.get(address)?.seen)) continue;
      this.#written.set(address, seen);
      void keep(`pc:${address}`, { entities: [...entities.values()], seen, watch } satisfies PcKept);
    }
  };

  #look = (): void => {
    const own = this.#open("");
    const addresses = ["", ...(pcOf(own.view())?.others ?? []).map(({ id }) => `/pc/${encodeURIComponent(id)}`)];
    for (const [address, connection] of this.#connections) if (!addresses.includes(address)) {
      connection.close();
      for (const known of [this.#connections, this.#written, this.before]) known.delete(address);
      void keep(`pc:${address}`, undefined);
    }
    this.#views = addresses.map((address) => this.#open(address).view());
    this.#keeping ??= setTimeout(this.keepNow, KEEP_EVERY_MS);
    for (const changed of this.#changed) changed();
  };

  #open(address: string): PcConnection {
    const open = this.#connections.get(address);
    if (open) return open;
    const connection = new PcConnection(address, undefined, this.before.get(address), this.usage);
    this.#connections.set(address, connection);
    connection.subscribe(this.#look);
    return connection;
  }
}

export const pcOf = ({ entities }: PcView): Pc | undefined => entities.get("pc") as Pc | undefined;
export const paneOf = ({ entities }: PcView, id: string): Pane | undefined => entities.get(`pane:${id}`) as Pane | undefined;
export const panesOf = (pc: PcView, workspace: Workspace): Pane[] => workspace.panes.flatMap((id) => paneOf(pc, id) ?? []);
export const workspacesOf = (pc: PcView): Workspace[] =>
  (pcOf(pc)?.workspaces ?? []).flatMap((id) => pc.entities.get(`workspace:${id}`) as Workspace | undefined ?? []);
export const tabOf = ({ entities }: PcView, { id }: Pane): Tab | undefined => [...entities.values()].find((entity): entity is Tab => entity.kind === "tab" && panesIn(entity.shape).includes(id));
export const questionIn = ({ entities }: PcView, pane: string): Question | undefined =>
  [...entities.values()].find((entity): entity is Question => entity.kind === "question" && entity.pane === pane);
/** Where new work begins on this PC, in a new tab of `workspace` or in a workspace of its own. */
export const linkToNew = (pc: PcView, workspace = ""): string => `/next${pc.address}/new${workspace && `/${encodeURIComponent(workspace)}`}`;
export const linkTo = (pc: PcView, pane: string, face = ""): string => `/next${pc.address}/pane/${encodeURIComponent(pane)}${face && `/${face}`}`;
/** Where agents wait for an answer, from `place` (`address|pane`) on and round again, so that one after the other has its turn. */
export function waitingAfter(pcs: readonly PcView[], place: string | undefined): string[] {
  const all = pcs.flatMap((pc) => workspacesOf(pc).flatMap((workspace) => panesOf(pc, workspace)).map((pane) => ({ pc, pane }))), here = all.findIndex(({ pc, pane }) => `${pc.address}|${pane.id}` === place);
  return [...all.slice(here + 1), ...all.slice(0, Math.max(0, here))].filter(({ pane }) => pane.agent && pane.status === "blocked").map(({ pc, pane }) => linkTo(pc, pane.id));
}
