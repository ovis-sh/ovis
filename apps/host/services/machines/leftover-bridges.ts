/**
 * The older bridges left running on a PC beside the new one, from the moment one is found (prepare-run.ts, pc-install.ts)
 * until that PC says its process is gone (Machine.leftover_bridge). `gone` asks the PC over a connection to it: only a
 * true answer lets a bridge go. A refusal, a silence and an answer over a connection that has ended since keep it. The PC
 * is asked when it connects and when a page asks for the PCs (machines.ts checkLeftovers), never on a timer.
 *
 * The turns of a check are verified by formal/leftover-bridges.tla.ts.
 */
export class LeftoverBridges<Bridge extends { readonly pid: number }, Link extends object> {
  private left: Bridge[] = [];
  private round: { readonly link: Link; again: boolean } | undefined;

  constructor(private readonly gone: (link: Link, bridge: Bridge) => Promise<boolean>, private readonly changed: () => void) {}

  /** the one the PC's row names: the first found that still runs */
  shown(): Bridge | undefined { return this.left[0]; }

  /**
   * An older bridge was found running: whether it is news. One found again takes the place of what was kept under its pid,
   * so an answer still on its way about the process before it there says nothing of this one.
   */
  found(bridge: Bridge): boolean {
    const others = this.left.filter(({ pid }) => pid !== bridge.pid);
    const news = others.length === this.left.length;
    this.left = [...others, bridge];
    return news;
  }

  /**
   * Asks the PC at the other end of `link` which of them are gone, while `current` holds. Asked again meanwhile, it asks
   * the PC once more: a bridge stopped just after the first question would otherwise stay on the row.
   */
  async check(link: Link, current: () => boolean): Promise<void> {
    if (this.left.length === 0) return;
    if (this.round?.link === link) { this.round.again = true; return; }
    const round = this.round = { link, again: false };
    do {
      round.again = false;
      const asked = this.left;
      const ended = await Promise.all(asked.map((bridge) => this.gone(link, bridge).catch(() => false)));
      // another connection's check has taken over, or this one ended: what it heard may be about another PC
      if (this.round !== round) return;
      if (!current()) break;
      const kept = this.left.filter((bridge) => { const at = asked.indexOf(bridge); return at < 0 || !ended[at]; });
      if (kept.length < this.left.length) { this.left = kept; this.changed(); }
    } while (round.again && this.left.length > 0);
    this.round = undefined;
  }
}
