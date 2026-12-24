import { panesIn } from "../protocol/shape.ts";
import type { Pane, Pc, Question, Stopped, Tab, Workspace } from "../protocol/v1.ts";
import { keep } from "./kept.ts";
import { isSaid, PcConnection, type PcKept, type PcView } from "./pc.ts";
import { oldPane, recall, remember } from "./remember.ts";
import { fits, runOf } from "./run.ts";
import { onHidden, settings, touch } from "./settings.ts";
import { HOME, isElsewhere, isReached, type Reached, reached, SERVED } from "./way.ts";
import { t } from "./words.ts";
import { lastOf } from "./workspaces.ts";

const KEEP_EVERY_MS = 1_000;

/** Every PC of the list, and what is kept of each between two visits. */
export class Pcs {
  /** Of each PC this device reaches by itself, by its address. */
  #connections = new Map<string, PcConnection>();
  #reached: readonly Reached[] = [];
  /** In the order somebody gave them on this device. */
  #views: readonly PcView[] | null = null;
  #changed = new Set<() => void>();
  #keeping: ReturnType<typeof setTimeout> | undefined;
  /** How old what was written last is: a tab that has heard nothing since has nothing to write, and another one may. */
  #written: Map<string, number>;

  /** `before` is what was kept of each PC, by its address. */
  constructor(private readonly before: Map<string, PcKept>, private readonly usage = false) {
    this.#written = new Map([...before].map(([address, { seen }]) => [address, seen]));
    this.#open();
    reached?.follow(this.#open);
    onHidden(this.#tell);
    // why a PC is not reached is another matter then
    for (const turned of ["online", "offline"]) window.addEventListener(turned, this.#tell);
  }

  readonly views = (): readonly PcView[] => this.#views ??= arranged(this.#known());
  readonly subscribe = (changed: () => void): (() => void) => {
    this.#changed.add(changed);
    return () => { this.#changed.delete(changed); };
  };
  wake(): void { for (const connection of this.#connections.values()) connection.wake(); }

  /** Writes down what the PCs show, at once: a page put away may never come back. */
  keepNow = (): void => {
    clearTimeout(this.#keeping);
    this.#keeping = undefined;
    const views = this.views();
    for (const { address, entities, seen, watch } of views) {
      if (seen === null || seen === this.#written.get(address)) continue;
      this.#written.set(address, seen);
      void keep(`pc:${address}`, { entities: [...entities.values()].map((entity) => entity.kind === "question" ? { ...entity, screen: undefined } : entity), seen, watch } satisfies PcKept);
    }
    for (const address of this.#written.keys()) if (!views.some((view) => view.address === address)) {
      this.#written.delete(address);
      if (!isElsewhere(address)) void keep(`pc:${address}`, undefined);
    }
  };

  #open = (): void => {
    this.#reached = reached?.list() ?? [{ address: "", id: null, name: "" }];
    for (const [address, connection] of this.#connections) if (!this.#reached.some((pc) => pc.address === address)) { connection.close(); this.#connections.delete(address); }
    for (const pc of this.#reached) {
      const open = this.#connections.get(pc.address);
      if (open) { open.name(pc); continue; }
      const connection = new PcConnection(pc, undefined, this.before, this.usage);
      this.#connections.set(pc.address, connection);
      connection.subscribe(this.#tell);
    }
    this.#tell();
  };

  #tell = (): void => {
    this.#views = null;
    this.#keeping ??= setTimeout(this.keepNow, KEEP_EVERY_MS);
    for (const changed of this.#changed) changed();
  };

  /**
   * One that this device reaches by itself may stand behind another too: an address there opens it as well. The list shows
   * it by its own way alone, also while that is away: what waits to be sent, and what is written, is kept by address.
   */
  #known(): readonly PcView[] {
    const views = this.#reached.flatMap(({ address }) => this.#connections.get(address)!.views());
    // on a page that a PC serves two may say the same of themselves, as a copied machine does, and both are shown
    const itself = new Set(reached ? views.flatMap(({ address, server }) => server && isReached(address) ? [server] : []) : []);
    return views.map((pc) => pc.server && itself.has(pc.server) && !isReached(pc.address) ? { ...pc, twin: true } : pc);
  }
}

/** By the old client's name for each; one that was added since stands after those. Of two that go by one name each says the first signs of what it is by itself, four or as many as tell them apart. */
function arranged(pcs: readonly PcView[]): PcView[] {
  const place = ({ id }: PcView): number => { const at = settings.pcOrder.indexOf(id ?? "local"); return at < 0 ? settings.pcOrder.length : at; };
  const same = ({ name }: PcView): string => name.trim().toLowerCase();
  return [...pcs].sort((a, b) => place(a) - place(b)).map((pc) => {
    const others = shownOf(pcs).filter((other) => same(other) === same(pc) && other.server && other.server !== pc.server);
    if (!pc.server || others.length === 0) return pc;
    let signs = 4;
    while (signs < 12 && others.some(({ server }) => server!.slice(0, signs) === pc.server!.slice(0, signs))) signs += 1;
    return { ...pc, name: `${pc.name} · ${pc.server.slice(0, signs)}` };
  });
}

/** The PC the page belongs to. */
export const ownOf = (pcs: readonly PcView[]): PcView => pcs.find(({ id }) => id === null) ?? pcs[0]!;
/** The PC of a place, as `address|pane`. */
export const pcAt = (pcs: readonly PcView[], place: string | undefined): PcView | undefined => pcs.find(({ address }) => place?.startsWith(`${address}|`));
/** Those that are not hidden on this device, in the old client; a link and an alert open a pane of any. */
export function shownOf(pcs: readonly PcView[]): readonly PcView[] {
  const all = pcs.filter(({ twin }) => !twin), shown = all.filter(({ id }) => !settings.hiddenPcs.includes(id ?? "local"));
  return shown.length > 0 ? shown : all;
}
export const isOn = ({ connection, brief }: PcView): boolean => connection === "live" || brief;
/** It does not answer, and that is not for this device having no connection: what stood there last asks nobody now. */
export const isAway = (pcs: readonly PcView[], pc: PcView): boolean => !isOn(pc) && pc.connection !== "connecting" && (isSaid(pc) || pcs.some(isOn));
/** Why what is shown of `pc` may be old, or nothing of it is, and what to do; empty while it tells all. */
export function troubleOf(pc: PcView): string {
  const { id, connection, cause, update, cut } = pc, now = pcOf(pc);
  if (isOn(pc)) return !now?.problem ? "" : now.off ? t.runtimeOff[now.runtime] : t.runtimeSilent(now.runtime);
  if (cut) return t.cut;
  if (update === "runs") return t.updatesOvis;
  if (connection === "signed_out") return id === null ? t.signIn : t.away.shut;
  if (connection === "refused") return t.away.refused;
  if (connection !== "lost" && connection !== "off") return t.connection[connection];
  // on the PC itself its own page needs none, and those behind it do. Some phones say that they have none while they do: what a relay has told is so
  const none = navigator.onLine === false && (SERVED && /^(?:localhost|127\.|\[::1\])/.test(location.hostname) ? id !== null : connection === "lost");
  return none && (!cause || cause === "relay") ? t.away.network : t.away[cause ?? "pc"];
}
/** The same for who looks at something there: with a PC that is lost those behind it are, of which nobody knows more. `at` is the one it is about, which is named then. */
export function troubleAt(pcs: readonly PcView[], pc: PcView): { why: string; at: PcView } {
  const { address, connection } = pc, before = (connection === "lost" || connection === "signed_out") && !isReached(address) && pcs.find((other) => address.startsWith(`${other.address}/pc/`) && other !== pc);
  return before ? { why: `${before.name}: ${troubleOf(before)}`, at: before } : { why: troubleOf(pc), at: pc };
}
/** Why there is nothing to see of a pane of `pc`, which may not be in the list. A runtime that does not answer has not said that it is closed. */
export const whyNone = (pcs: readonly PcView[], pc = ownOf(pcs)): string => troubleAt(pcs, pc).why || t.gone;

export const pcOf = ({ entities }: PcView): Pc | undefined => entities.get("pc") as Pc | undefined;
export const paneOf = ({ entities }: PcView, id: string): Pane | undefined => entities.get(`pane:${id}`) as Pane | undefined;
/** The id by which the pane is told that herdr itself has as `own`, where that is another one: it went to another workspace. */
export const toldBy = ({ entities }: PcView, own: string): string | undefined => [...entities.values()].find((entity): entity is Pane => entity.kind === "pane" && entity.own === own)?.id;
export const panesOf = (pc: PcView, workspace: Workspace): Pane[] => workspace.panes.flatMap((id) => paneOf(pc, id) ?? []);
export const workspacesOf = (pc: PcView): Workspace[] =>
  (pcOf(pc)?.workspaces ?? []).flatMap((id) => pc.entities.get(`workspace:${id}`) as Workspace | undefined ?? []);
export const tabOf = ({ entities }: PcView, { id }: Pane): Tab | undefined => [...entities.values()].find((entity): entity is Tab => entity.kind === "tab" && panesIn(entity.shape).includes(id));
export const questionIn = ({ entities }: PcView, pane: string): Question | undefined =>
  [...entities.values()].find((entity): entity is Question => entity.kind === "question" && entity.pane === pane);
export const tabsOf = (pc: PcView, workspace: Workspace): Tab[] => workspace.tabs.flatMap((id) => pc.entities.get(`tab:${id}`) as Tab | undefined ?? []);
/** What is left beside `pane`, which ended: in its tab, or else in the next one or the one before, as they stood while it `was` there, or in a newer one. undefined: nothing in its workspace. */
export function besideOf(was: PcView, now: PcView, pane: string): string | undefined {
  const workspace = workspacesOf(was).find(({ panes }) => panes.includes(pane)), tabs = workspace ? tabsOf(was, workspace).map(({ shape }) => panesIn(shape)) : [];
  const at = Math.max(0, tabs.findIndex((panes) => panes.includes(pane))), newer = workspacesOf(now).find(({ id }) => id === workspace?.id)?.panes ?? [];
  const left = [...tabs.slice(at), ...tabs.slice(0, at).reverse(), newer].map((panes) => panes.filter((id) => paneOf(now, id)));
  return lastOf(now.address, left.find((panes) => panes.length > 0) ?? []);
}
/** What a restart ended there, and this device may start again: a terminal that is gone, or in which an agent runs again, offers none. */
export const stoppedIn = (pc: PcView): Stopped["panes"] => pc.watch || !isOn(pc) ? [] : (pcOf(pc)?.stopped?.panes ?? []).filter(({ pane }) => paneOf(pc, pane)?.agent === null);

/** The face each pane was looked at with last, since the page was opened. Another one is somebody's choice, and kept where the old client keeps it. */
const faces = new Map<string, string>(), CHOSEN = "ovis:view:";
export function seenWith(address: string, pane: string, face: string): void {
  const chat = `${address}|${pane}`;
  if ((faces.get(chat) ?? face) !== face) remember(CHOSEN + oldPane(chat), face || "chat");
  faces.set(chat, face);
}
/** As the old client opens one that was not looked at yet: with what was `chosen` for it, by the setting, or an agent's chat on a phone and the terminal on a PC. */
export const agentsFace = (chosen: string | null = null): string => (chosen ?? settings.opensWith ?? (touch ? "chat" : "terminal")) === "chat" ? "" : "terminal";
const firstFace = (pc: PcView, pane: string): string => paneOf(pc, pane)?.agent !== null ? agentsFace(fits(pc.address, runOf(pc)) ? recall(CHOSEN + oldPane(`${pc.address}|${pane}`)) : null) : "terminal";

export const faceOf = (pc: PcView, pane: string): string => faces.get(`${pc.address}|${pane}`) ?? firstFace(pc, pane);

export const linkTo = (pc: PcView, pane: string, face = faceOf(pc, pane)): string => `${HOME}${pc.address}/pane/${encodeURIComponent(pane)}${face && `/${face}`}`;
/** Where new work begins in a new tab of `workspace`. */
/** Whether new work can be begun on a PC from this device. */
export const canBegin = (pcs: readonly PcView[], pc: PcView): boolean => !ownOf(pcs).watch && !pc.watch && !isSaid(pc);
export const linkToNew = (pc: PcView, workspace: string): string => `${HOME}${pc.address}/new/${encodeURIComponent(workspace)}`;
/** How many agents go no further until somebody looks, as the title and the icon of the app say it: one that asks, and one whose turn failed. */
export const inNeed = (pcs: readonly PcView[]): number => shownOf(pcs).filter((pc) => isOn(pc) || pc.connection !== "connecting" && !isAway(pcs, pc)).flatMap((pc) => workspacesOf(pc).flatMap((workspace) => panesOf(pc, workspace))).filter(({ agent, status, failed }) => agent && (status === "blocked" || failed)).length;
/** Where agents wait for an answer, from `place` (`address|pane`) on and round again, so that one after the other has its turn. On a PC that is hidden they do while somebody is there. */
export function waitingAfter(pcs: readonly PcView[], place: string | undefined): string[] {
  const there = pcs.find(({ address }) => place?.startsWith(`${address}|`)), other = there?.twin && !isAway(pcs, there) ? there.server : undefined, shown = shownOf(pcs).filter(({ server }) => !other || server !== other);
  const all = pcs.filter((pc) => (pc === there || shown.includes(pc)) && !isAway(pcs, pc)).flatMap((pc) => workspacesOf(pc).flatMap((workspace) => panesOf(pc, workspace)).map((pane) => ({ pc, pane }))), here = all.findIndex(({ pc, pane }) => `${pc.address}|${pane.id}` === place);
  return [...all.slice(here + 1), ...all.slice(0, Math.max(0, here))].filter(({ pane }) => pane.agent && pane.status === "blocked").map(({ pc, pane }) => linkTo(pc, pane.id));
}
