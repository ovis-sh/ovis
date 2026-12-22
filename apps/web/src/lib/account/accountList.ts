import type { AccountSession } from "../../../../../packages/account/store.ts";

/** How long a read may keep the next one waiting. A later one then takes its place, so an answer that never comes (a phone that slept) stops nothing. */
export const READ_HOLDS_MS = 10_000;

/** One of the account's lists as last read. All three undefined: no sign-in is stored. */
export interface AccountRead<T> {
  /** the sign-in it was read with; undefined too when the stored one could not be read */
  readonly session: AccountSession | undefined;
  /** the last answer, kept through reads that fail; undefined while there was none */
  readonly value: T | undefined;
  /** why the last read failed; undefined once one answered */
  readonly error: unknown;
}

export const SIGNED_OUT: AccountRead<never> = { session: undefined, value: undefined, error: undefined };

export interface AccountListHost {
  /** the stored sign-in (AccountService.session) */
  readonly signIn: () => Promise<AccountSession | undefined>;
  /** whether two copies are one sign-in (service-wire.ts, sameSignIn); given, as the model (formal/account-list.tla.ts) cannot load that module */
  readonly same: (a: AccountSession, b: AccountSession) => boolean;
  readonly now: () => number;
  /** runs `run` after `ms`; answers how to call it off */
  readonly later: (run: () => void, ms: number) => () => void;
}

/** A read under way: `serves` is the last call it answers, and `over` ends with it, landed or not. */
interface Out {
  readonly session: AccountSession;
  readonly serves: number;
  readonly over: PromiseWithResolvers<void>;
  /** `over`, or READ_HOLDS_MS gone by */
  readonly free: PromiseWithResolvers<void>;
  readonly cancel: () => void;
  slow: boolean;
}

/**
 * One of the account's lists, for everything on the page that shows it (accountLists.ts), under the rules a read of the
 * account has (relay/accountRefresh.ts):
 * - only the stored sign-in's answer is shown: one that comes after a sign-out or another sign-in goes unseen, and
 *   another account's list goes before its own is read;
 * - one read at a time. It answers every call made before it asked the service, and one more answers those made since;
 * - a read that fails keeps the list last read, and says that it failed.
 * It is read and kept only while something shows it.
 */
export class AccountList<T> {
  private shown: AccountRead<T> | null = null;
  private out: Out | null = null;
  private calls = 0;
  /** the last call answered */
  private served = 0;
  private last: { readonly at: number; readonly read: Promise<AccountRead<T> | null> } | null = null;
  private readonly watchers = new Set<() => void>();

  constructor(private readonly ask: (session: AccountSession) => Promise<T>, private readonly host: AccountListHost) {}

  /** The list as last read; null until a read ended. */
  readonly get = (): AccountRead<T> | null => this.shown;

  readonly watch = (changed: () => void): (() => void) => {
    this.watchers.add(changed);
    return () => {
      this.watchers.delete(changed);
      if (this.watchers.size === 0) { this.end(); this.show(null); }
    };
  };

  /** Reads the list again, and answers what is shown once a read that began after this call ended. Never rejects. */
  read(): Promise<AccountRead<T> | null> {
    const read = this.answer(++this.calls);
    this.last = { at: this.host.now(), read };
    return read;
  }

  /** `read`, or the read last asked for when that was within `ms`: for a window that came back. */
  readAfter(ms: number): Promise<AccountRead<T> | null> {
    return this.last !== null && this.host.now() - this.last.at < ms ? this.last.read : this.read();
  }

  private async answer(call: number): Promise<AccountRead<T> | null> {
    while (this.watchers.size > 0) {
      let session: AccountSession | undefined;
      try { session = await this.host.signIn(); }
      catch (error) {
        this.show({ session: this.shown?.session, value: this.shown?.value, error });
        break;
      }
      if (this.watchers.size === 0 || this.served >= call) break;
      if (session === undefined) { this.signedOut(); break; }
      const under = this.out;
      const out = under !== null && this.host.same(under.session, session) && (!under.slow || under.serves >= call) ? under : this.start(session);
      await (out.serves >= call ? out.over : out.free).promise;
      if (this.served >= call) break;
    }
    return this.shown;
  }

  /** No sign-in is stored any more: its list goes now, with any answer still on its way. */
  signedOut(): void {
    this.end();
    this.show(SIGNED_OUT);
  }

  private start(session: AccountSession): Out {
    this.end();
    if (this.shown !== null && this.shown.session?.account !== session.account) this.show(null);
    const free = Promise.withResolvers<void>();
    const out: Out = { session, serves: this.calls, over: Promise.withResolvers<void>(), free, slow: false,
      cancel: this.host.later(() => { out.slow = true; free.resolve(); }, READ_HOLDS_MS) };
    this.out = out;
    void this.land(out);
    return out;
  }

  private async land(out: Out): Promise<void> {
    let value = this.shown?.value;
    let error: unknown;
    try { value = await this.ask(out.session); } catch (failed) { error = failed; }
    // the answer was on its way while another sign-in was stored, or none: its calls are answered by a read of that one
    const still = await this.host.signIn().catch(() => out.session);
    if (this.out !== out) return;
    if (still !== undefined && this.host.same(still, out.session)) {
      this.served = out.serves;
      this.show({ session: out.session, value, error });
    }
    this.end();
  }

  /** Ends the read under way: an answer it still gets goes unseen. */
  private end(): void {
    const out = this.out;
    this.out = null;
    out?.cancel();
    out?.free.resolve();
    out?.over.resolve();
  }

  private show(read: AccountRead<T> | null): void {
    if (read === this.shown) return;
    this.shown = read;
    for (const changed of [...this.watchers]) changed();
  }
}
