/**
 * Keeps each mute (`muted_panes`, packages/protocol/preferences.ts) on the pane it was made for. The list names panes by
 * their ID, which a move changes and which is given out again once its pane is gone; a terminal's ID does neither. So the
 * terminal behind each muted pane is kept beside the list: a mute goes where its terminal goes, leaves with it, and
 * never passes to another terminal under the same pane ID. The file is `pane-mutes-file.ts`'s.
 */
import { LOCAL_MACHINE, paneStorageId, type MachineEvent } from "../../../../packages/protocol/machines.ts";

export interface MuteRow { readonly pane_id: string; readonly terminal_id?: string | undefined }

export interface PaneMutesPorts {
  /** the shared list as it is saved now */
  muted(): readonly string[];
  /** saves a changed list for every browser; `changed` may be told of it before this returns */
  mute(keys: string[]): void;
  /** the terminals kept by an earlier start, by the muted pane's key */
  terminals(): Readonly<Record<string, string>>;
  /** whether they were saved */
  keep(terminals: Readonly<Record<string, string>>): boolean;
}

const same = (left: readonly string[], right: readonly string[]): boolean => left.length === right.length && left.every((key, index) => key === right[index]);
const onPc = (key: string, machineId: string): boolean => machineId === LOCAL_MACHINE ? !key.startsWith("remote:") : key.startsWith(paneStorageId(machineId, ""));

/** the terminal under each pane, by the pane's key: "" where it has none */
const terminalsOf = (machineId: string, panes: readonly MuteRow[]): Map<string, string> => new Map(panes.map((pane) => [paneStorageId(machineId, pane.pane_id), pane.terminal_id ?? ""]));

export class PaneMutes {
  private listed: readonly string[];
  private terminals: ReadonlyMap<string, string>;
  /** the last save of them failed: the next roster tries again */
  private unsaved = false;
  /** when each pane no roster has shown yet was muted: a roster asked for before then says nothing of it */
  private readonly unseen = new Map<string, number>();
  /** the terminal under each pane as last told, by the pane's key */
  private readonly shown = new Map<string, ReadonlyMap<string, string>>();
  /** the same for this PC as its pages were last shown it: they read it on their own, and can be ahead of the collector's roster */
  private onPages: ReadonlyMap<string, string> = new Map();

  constructor(private readonly ports: PaneMutesPorts) {
    this.listed = [...ports.muted()];
    this.terminals = new Map(Object.entries(ports.terminals()).filter(([key]) => this.listed.includes(key)));
  }

  /** The saved list may have changed: a browser muted or unmuted a pane. */
  changed(at: number): void {
    const next = this.ports.muted();
    if (same(next, this.listed)) return;
    const terminals = new Map([...this.terminals].filter(([key]) => next.includes(key)));
    for (const key of next) {
      if (this.listed.includes(key)) continue;
      const rostered = [...this.shown.values()].find((panes) => panes.has(key))?.get(key);
      const terminal = this.onPages.get(key) ?? rostered;
      if (rostered === undefined || terminal !== rostered) this.unseen.set(key, at);
      if (terminal !== undefined && terminal !== "") terminals.set(key, terminal);
    }
    this.listed = [...next];
    this.bind(terminals);
  }

  /**
   * Every pane of a PC as just read, asked for at `askedAt`: one muted since then is left as it is. A move needs no word of
   * its own: each brings a roster, which has the terminal under its new pane ID, and a move heard after that roster is old
   * news. A roster with no pane at all changes nothing: a herdr that is starting has none yet.
   */
  roster(machineId: string, panes: readonly MuteRow[], askedAt = Infinity): void {
    const at = terminalsOf(machineId, panes), where = new Map<string, string>();
    for (const [key, terminal] of at) if (terminal !== "" && !where.has(terminal)) where.set(terminal, key);
    this.shown.set(machineId, at);
    if (panes.length === 0) return;
    const next = new Set<string>(), terminals = new Map(this.terminals);
    const newer = (key: string): boolean => (this.unseen.get(key) ?? -Infinity) >= askedAt;
    for (const key of this.listed) {
      if (!onPc(key, machineId) || newer(key)) { next.add(key); continue; }
      this.unseen.delete(key);
      const now = at.get(key), terminal = this.terminals.get(key);
      if (now !== undefined && (now === "" || terminal === undefined || now === terminal)) {
        next.add(key);
        if (now !== "") terminals.set(key, now);
        continue;
      }
      const moved = terminal === undefined ? undefined : where.get(terminal);
      if (terminal === undefined || moved === undefined) continue;
      // that number is another terminal's by now: the next roster has where this one went
      if (newer(moved)) { next.add(key); continue; }
      next.add(moved);
      terminals.set(moved, terminal);
    }
    this.save([...next], terminals);
  }

  /** The PCs this server reaches: its list also holds the mutes of their panes, whose terminals are known before the first mute. One that is away keeps its own. */
  heard(event: MachineEvent): void {
    if (event.type !== "machines") return;
    for (const { id, state, snapshot } of event.machines) {
      if (state !== "connected" || snapshot === null) continue;
      if (id === LOCAL_MACHINE) this.onPages = terminalsOf(id, snapshot.panes);
      else this.roster(id, snapshot.panes);
    }
  }

  /** Another herdr runs here now: the terminals told of were the former one's, and none is known until its first roster. */
  resetLocal(): void { this.shown.delete(LOCAL_MACHINE); this.onPages = new Map(); }

  private save(next: string[], terminals: ReadonlyMap<string, string>): void {
    const before = this.listed;
    if (!same(next, before)) {
      this.listed = next;
      try { this.ports.mute(next); }
      catch (error) { console.warn(`alerts: could not keep a mute with its pane: ${error instanceof Error ? error.message : String(error)}`); }
      // not saved: the next roster finds the same difference again
      if (!same(this.ports.muted(), next)) { this.listed = before; return; }
    }
    this.bind(new Map([...terminals].filter(([key]) => next.includes(key))));
  }

  private bind(terminals: ReadonlyMap<string, string>): void {
    for (const key of this.unseen.keys()) if (!this.listed.includes(key)) this.unseen.delete(key);
    const before = this.terminals;
    if (!this.unsaved && before.size === terminals.size && [...terminals].every(([key, terminal]) => before.get(key) === terminal)) return;
    this.terminals = terminals;
    this.unsaved = !this.ports.keep(Object.fromEntries(terminals));
  }
}
