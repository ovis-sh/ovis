import { panesIn } from "../protocol/shape.ts";
import type { Pane, Pc, Question, Tab, Workspace } from "../protocol/v1.ts";
import { keep } from "./kept.ts";
import { PcConnection, type PcKept, type PcView } from "./pc.ts";
import { HOME } from "./way.ts";

const KEEP_EVERY_MS = 1_000;

/** Every PC of the list, and what is kept of each between two visits. */
export class Pcs {
  readonly #connection: PcConnection;
  #keeping: ReturnType<typeof setTimeout> | undefined;
  /** How old what was written last is: a tab that has heard nothing since has nothing to write, and another one may. */
  #written: Map<string, number>;

  /** `before` is what was kept of each PC, by its address. */
  constructor(before: Map<string, PcKept>, usage = false) {
    this.#written = new Map([...before].map(([address, { seen }]) => [address, seen]));
    this.#connection = new PcConnection("", undefined, before, usage);
    this.subscribe(() => { this.#keeping ??= setTimeout(this.keepNow, KEEP_EVERY_MS); });
  }

  readonly views = (): readonly PcView[] => this.#connection.views();
  readonly subscribe = (changed: () => void): (() => void) => this.#connection.subscribe(changed);
  wake(): void { this.#connection.wake(); }

  /** Writes down what the PCs show, at once: a page put away may never come back. */
  keepNow = (): void => {
    clearTimeout(this.#keeping);
    this.#keeping = undefined;
    const views = this.views();
    for (const { address, entities, seen, watch } of views) {
      if (seen === null || seen === this.#written.get(address)) continue;
      this.#written.set(address, seen);
      void keep(`pc:${address}`, { entities: [...entities.values()], seen, watch } satisfies PcKept);
    }
    for (const address of this.#written.keys()) if (!views.some((view) => view.address === address)) {
      this.#written.delete(address);
      void keep(`pc:${address}`, undefined);
    }
  };
}

export const pcOf = ({ entities }: PcView): Pc | undefined => entities.get("pc") as Pc | undefined;
export const paneOf = ({ entities }: PcView, id: string): Pane | undefined => entities.get(`pane:${id}`) as Pane | undefined;
export const panesOf = (pc: PcView, workspace: Workspace): Pane[] => workspace.panes.flatMap((id) => paneOf(pc, id) ?? []);
export const workspacesOf = (pc: PcView): Workspace[] =>
  (pcOf(pc)?.workspaces ?? []).flatMap((id) => pc.entities.get(`workspace:${id}`) as Workspace | undefined ?? []);
export const tabOf = ({ entities }: PcView, { id }: Pane): Tab | undefined => [...entities.values()].find((entity): entity is Tab => entity.kind === "tab" && panesIn(entity.shape).includes(id));
export const questionIn = ({ entities }: PcView, pane: string): Question | undefined =>
  [...entities.values()].find((entity): entity is Question => entity.kind === "question" && entity.pane === pane);
export const linkTo = (pc: PcView, pane: string, face = ""): string => `${HOME}${pc.address}/pane/${encodeURIComponent(pane)}${face && `/${face}`}`;
/** Where agents wait for an answer, from `place` (`address|pane`) on and round again, so that one after the other has its turn. */
export function waitingAfter(pcs: readonly PcView[], place: string | undefined): string[] {
  const all = pcs.flatMap((pc) => workspacesOf(pc).flatMap((workspace) => panesOf(pc, workspace)).map((pane) => ({ pc, pane }))), here = all.findIndex(({ pc, pane }) => `${pc.address}|${pane.id}` === place);
  return [...all.slice(here + 1), ...all.slice(0, Math.max(0, here))].filter(({ pane }) => pane.agent && pane.status === "blocked").map(({ pc, pane }) => linkTo(pc, pane.id));
}
