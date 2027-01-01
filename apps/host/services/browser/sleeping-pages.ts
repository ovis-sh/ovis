/**
 * The pages of the server before this one (kept-pages.ts), which sleep until somebody looks at the box beside their pane or their agent
 * starts anew. browser-control.ts opens them then, and asks here whose one is until that. What it has open itself is written down for
 * the next server by way of this.
 */
import { type BrowserControl, controlUrl } from "../../../../packages/protocol/browser-control.ts";
import { LOCAL_MACHINE, type Machine } from "../../../../packages/protocol/machines.ts";
import type { HerdrPane, SessionSnapshot } from "../../../../packages/protocol/protocol.ts";
import { BrowserPanelRefused, type BrowserPanels } from "./browser-panels.ts";
import { agentIn, sameAgent } from "./in-pane.ts";
import { type KeptPage, KeptPages } from "./kept-pages.ts";
import type { Control } from "./page-control.ts";

/** As a PC stops Ovis it may stop the browser first: a page whose browser has ended stays written down for so long. */
const GOES_TOO_MS = 10_000;

/** By the pane that somebody looks at, who is told that a page could not be opened there. */
type Seen = ReadonlyMap<string, (error: unknown) => void>;

export class SleepingPages {
  private readonly file: KeptPages | undefined;
  private readonly all = new Map<string, KeptPage>();
  /** those that are being opened again */
  private readonly wakes = new Map<string, Promise<void>>();
  /** those that could not be, until somebody looks anew */
  private readonly tried = new Set<string>();
  /** those whose browser has just ended (GOES_TOO_MS) */
  private readonly lost = new Map<string, KeptPage>();
  private looksAt: () => Seen = () => new Map();
  private stopped = false;
  /** the highest count by which a person chose one of them */
  readonly chosen: number;

  constructor(stateDir: string | undefined, private readonly panels: BrowserPanels, private readonly machines: () => readonly Machine[],
    private readonly open: ReadonlyMap<string, Control>, /** opens it, whose it was: who asks for it meanwhile finds it among the `open` ones at once */ private readonly opens: (page: KeptPage) => Promise<void>, private readonly now: () => number,
    /** this PC's roster read now, while none is kept */ private readonly reads?: (() => Promise<SessionSnapshot>) | undefined) {
    this.file = stateDir === undefined ? undefined : new KeptPages(stateDir);
    for (const page of this.file?.load() ?? []) {
      // one without a panel needs a place of its own
      if ((page.listed && !this.panelLeft(page)) || panels.keeps(page.id)) this.all.set(page.id, page);
    }
    this.chosen = Math.max(0, ...[...this.all.values()].map(({ chosen }) => chosen));
  }

  /** Whether a person has it: then no agent may have it. */
  taken(id: string): boolean {
    const page = this.all.get(id);
    return page !== undefined && (page.taken || (page.until ?? 0) > this.now());
  }

  /** What an agent is told of it: that a person has it, and nothing of where it is. */
  shown(id: string): BrowserControl | null {
    const page = this.all.get(id);
    return !page || !this.taken(id) ? null : {
      panel_id: id, machine_id: LOCAL_MACHINE, runs_in: "pc", profile: "agent", agent: page.agent, target_id: "", holder: "person",
      ...!page.taken && { person_until: page.until! }, url: "", title: "", last_action: null, started_at: 0,
    };
  }

  /** It is there again, or another one is in its place: what is on its way is no more to sleep on. */
  over(id: string): void { for (const before of [this.all, this.lost, this.tried, this.wakes]) before.delete(id); }

  /** Somebody closed it. */
  closes(id: string): void {
    this.over(id);
    if (!this.open.has(id)) this.panels.release(id);
    this.writes();
  }

  /** Another look at all of them: some may be gone, and somebody may wait for others. */
  observe(): void {
    this.forgets();
    this.wakesSeen();
  }

  shows(panes: () => Seen): void {
    this.looksAt = panes;
    this.wakesSeen();
  }

  /**
   * Waits for that one where it is on its way, and opens it for its agent if it `goesOn` in it; says whether it did one of them. It fails
   * where there is no browser, and the page sleeps on.
   */
  async starts(id: string, goesOn: (page: KeptPage) => boolean): Promise<boolean> {
    let roster = this.local()?.snapshot, waited = false;
    while (!this.stopped) {
      const wakes = this.wakes.get(id), page = this.all.get(id);
      if (wakes) {
        await wakes.catch(() => undefined);
        waited = true;
      } else if (!page || this.taken(id) || !goesOn(page)) break;
      else if (!roster) {
        roster = await this.reads?.().catch(() => undefined);
        if (!roster) break;
      } else {
        if (!this.paneWas(page, roster)) break;
        await this.wake(page);
        return true;
      }
    }
    return waited;
  }

  /** The browser of that one has ended, and this server may be about to: it `ends`, and has its place until that is known. */
  loses(control: Control, ends: () => void): void {
    const id = control.panelId, page = this.open.get(id) === control ? this.written(control) : undefined;
    ends();
    if (!page) return;
    this.lost.set(id, page);
    if (!page.listed) this.panels.keeps(id);
    this.writes();
    setTimeout(() => { if (this.lost.get(id) === page) this.closes(id); }, GOES_TOO_MS).unref();
  }

  writes(now = false): void {
    if (this.stopped) return;
    this.file?.save(() => [...[...this.all.values(), ...this.lost.values()].filter(({ id }) => !this.open.has(id)), ...[...this.open.values()].flatMap((control) => this.written(control) ?? [])], now);
  }

  /** What becomes of the pages as this server stops says nothing of them. */
  stop(): void {
    this.writes(true);
    this.file?.stop();
    this.stopped = true;
  }

  private written(control: Control): KeptPage | undefined {
    const { panelId: id, agent: { tab_id, pane_id, terminal_id }, kind, conversation, keyHash, opened, listed, chosen, fresh, own, page, holder, personUntil } = control;
    const url = control.address = controlUrl(page?.tabs()[0]?.url()) ?? control.address ?? opened;
    // not that of the roster by now: it may be another herdr's, in which a person has the page still
    const lifetime = control.lifetime ??= this.local()?.snapshot?.herdr_lifetime;
    if (fresh || own !== undefined || !terminal_id || url === null) return undefined;
    return {
      id, url, agent: { tab_id, pane_id, terminal_id }, ...lifetime !== undefined && { lifetime }, ...kind !== undefined && { kind }, conversation, taken: personUntil === Infinity,
      ...holder === "person" && personUntil !== Infinity && { until: personUntil }, opened: opened !== null && keyHash === null, listed, chosen,
    };
  }

  private local(): Machine | undefined { return this.machines().find(({ id }) => id === LOCAL_MACHINE); }

  /** The pane beside which it was, as the roster has it by now: it may have another ID. */
  private paneWas({ agent, lifetime }: KeptPage, now = this.local()?.snapshot): HerdrPane | undefined {
    return lifetime !== undefined && now?.herdr_lifetime !== undefined && lifetime !== now.herdr_lifetime ? undefined : now?.panes.find((pane) => sameAgent(agent, agentIn(pane)));
  }

  private panelLeft({ id, listed }: KeptPage): boolean {
    if (listed) try { this.panels.get(id); } catch { return true; }
    return false;
  }

  /** They are gone with their terminal, and with their panel unless a person had them. */
  forgets(): void {
    const local = this.local(), known = local?.state === "connected" && local.snapshot !== null, before = this.all.size;
    for (const page of [...this.all.values()]) {
      if ((!known || this.paneWas(page)) && (page.taken || !this.panelLeft(page))) continue;
      this.all.delete(page.id);
      this.panels.release(page.id);
    }
    if (this.all.size !== before) this.writes();
  }

  private wakesSeen(): void {
    if (this.all.size === 0 || this.stopped) return;
    const seen = this.looksAt();
    for (const page of [...this.all.values()]) {
      const pane = this.paneWas(page), fails = pane && seen.get(pane.pane_id);
      if (!fails) this.tried.delete(page.id);
      else if (!this.tried.has(page.id)) void this.wake(page).catch(fails);
    }
  }

  private wake(page: KeptPage): Promise<void> {
    const { id, listed } = page;
    const woken: Promise<void> = this.opens(page).catch((error: unknown) => {
      // one that did not start may the next time; one that somebody closed meanwhile is closed
      if (!this.stopped && this.wakes.get(id) === woken && !this.open.has(id) && error instanceof BrowserPanelRefused && error.code === "browser_control_unavailable") {
        this.all.set(id, page);
        this.tried.add(id);
        if (!listed) this.panels.keeps(id);
        this.forgets();
        this.writes();
      }
      throw error;
    }).finally(() => { if (this.wakes.get(id) === woken) this.wakes.delete(id); });
    this.wakes.set(id, woken);
    return woken;
  }
}
