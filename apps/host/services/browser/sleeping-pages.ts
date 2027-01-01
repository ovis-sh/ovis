/**
 * The pages of the server before this one (kept-pages.ts), which sleep until somebody looks at the box beside their pane or their agent
 * starts anew. browser-control.ts opens them then, and asks here whose one is until that. What it has open itself is written down for
 * the next server by way of this.
 */
import { controlUrl, type ControlAgent } from "../../../../packages/protocol/browser-control.ts";
import { LOCAL_MACHINE, type Machine } from "../../../../packages/protocol/machines.ts";
import type { HerdrPane, SessionSnapshot } from "../../../../packages/protocol/protocol.ts";
import { BrowserPanelRefused, type BrowserPanels } from "./browser-panels.ts";
import type { ControlledPage } from "./controlled-page.ts";
import { agentIn, sameAgent } from "./in-pane.ts";
import { type KeptPage, KeptPages } from "./kept-pages.ts";

/** As a PC stops Ovis it may stop the browser first: a page whose browser has ended stays written down for so long. */
const GOES_TOO_MS = 10_000;

/** What of a control says what the next server is to know of its page. */
interface Open {
  readonly panelId: string;
  readonly agent: ControlAgent;
  readonly kind: string | undefined;
  readonly conversation: string | null;
  readonly opened: string | null;
  readonly listed: boolean;
  readonly chosen: number;
  readonly fresh: boolean;
  readonly own: string | undefined;
  readonly page: ControlledPage | null;
  readonly personUntil: number;
  address: string | null;
}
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
  /** of the herdr whose roster was read last */
  private lifetime: string | undefined;
  private looksAt: () => Seen = () => new Map();
  private stopped = false;
  /** the highest count by which a person chose one of them */
  readonly chosen: number;

  constructor(stateDir: string | undefined, private readonly panels: BrowserPanels, private readonly machines: () => readonly Machine[],
    private readonly open: ReadonlyMap<string, Open>, /** opens it, whose it was: who asks for it meanwhile finds it among the `open` ones at once */ private readonly opens: (page: KeptPage) => Promise<void>,
    /** this PC's roster read now, while none is kept */ private readonly reads?: (() => Promise<SessionSnapshot>) | undefined) {
    this.file = stateDir === undefined ? undefined : new KeptPages(stateDir);
    for (const page of this.file?.load() ?? []) {
      this.all.set(page.id, page);
      if (!page.listed) panels.keeps(page.id);
    }
    this.chosen = Math.max(0, ...[...this.all.values()].map(({ chosen }) => chosen));
  }

  /** Whether a person had it: then no agent may have it. */
  taken(id: string): boolean { return this.all.get(id)?.taken === true; }

  /** It is there again, or another one is in its place. */
  over(id: string): void { for (const before of [this.all, this.lost, this.tried]) before.delete(id); }

  /** Another look at all of them: some may be gone, and somebody may wait for others. */
  observe(): void {
    this.forgets();
    this.wakesSeen();
  }

  shows(panes: () => Seen): void {
    this.looksAt = panes;
    this.wakesSeen();
  }

  /** Waits for that one where it is on its way, and opens it for its agent if it `goesOn` in it. It fails where there is no browser, and the page sleeps on. */
  async starts(id: string, goesOn: (page: KeptPage) => boolean): Promise<void> {
    await this.wakes.get(id)?.catch(() => undefined);
    if (!this.all.has(id)) return;
    const roster = this.local()?.snapshot ?? await this.reads?.().catch(() => undefined), page = this.all.get(id);
    // somebody may have looked meanwhile
    if (!page) await this.wakes.get(id)?.catch(() => undefined);
    else if (!page.taken && !this.stopped && goesOn(page) && this.paneWas(page, roster)) await this.wake(page);
  }

  /** The browser of that one has ended, and this server may be about to. */
  loses(control: Open): void {
    const page = this.open.get(control.panelId) === control ? this.written(control) : undefined;
    if (!page) return;
    this.lost.set(page.id, page);
    setTimeout(() => { if (this.lost.get(page.id) === page) { this.lost.delete(page.id); this.writes(); } }, GOES_TOO_MS).unref();
  }

  writes(now = false): void {
    if (this.stopped) return;
    this.lifetime = this.local()?.snapshot?.herdr_lifetime ?? this.lifetime;
    this.file?.save(() => [...[...this.all.values(), ...this.lost.values()].filter(({ id }) => !this.open.has(id)), ...[...this.open.values()].flatMap((control) => this.written(control) ?? [])], now);
  }

  /** What becomes of the pages as this server stops says nothing of them. */
  stop(): void {
    this.writes(true);
    this.file?.stop();
    this.stopped = true;
  }

  private written(control: Open): KeptPage | undefined {
    const { panelId: id, agent: { tab_id, pane_id, terminal_id }, kind, conversation, opened, listed, chosen, fresh, own, page, personUntil } = control;
    const url = control.address = controlUrl(page?.tabs()[0]?.url()) ?? control.address ?? opened;
    if (fresh || own !== undefined || !terminal_id || url === null) return undefined;
    return { id, url, agent: { tab_id, pane_id, terminal_id }, ...this.lifetime !== undefined && { lifetime: this.lifetime }, ...kind !== undefined && { kind }, conversation, taken: personUntil === Infinity, opened: opened !== null, listed, chosen };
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
      if (!page.listed) this.panels.release(page.id);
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
    const woken = this.opens(page).catch((error: unknown) => {
      // one that did not start may the next time; one that somebody closed meanwhile is closed
      if (!this.stopped && !this.open.has(id) && error instanceof BrowserPanelRefused && error.code === "browser_control_unavailable") {
        this.all.set(id, page);
        this.tried.add(id);
        if (!listed) this.panels.keeps(id);
        this.forgets();
        this.writes();
      }
      throw error;
    }).finally(() => { this.wakes.delete(id); });
    this.wakes.set(id, woken);
    return woken;
  }
}
