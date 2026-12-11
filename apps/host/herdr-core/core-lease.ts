import { type HcConnection, HcError } from "../../../packages/hc/connection.ts";
import { layoutCalls } from "../../../packages/hc/layout-ops.ts";
import { isRecord } from "../../../packages/hc/record.ts";

/**
 * One Ovis server serves a herdr-core. Two on one core (each on a state folder of its own, which state-folder.ts
 * keeps apart) would both serve it: an agent's approval cards reach only the server that started it, a device
 * subscribed to both is told each finish twice, and both write resume reports into the same terminals. The server
 * that serves a core names itself in the core's `ovis-server` document, written at the version it read (hc's
 * `doc.set` compare-and-set, as layout-ops.ts `editLayout` writes Ovis's layout), and writes it again every BEAT_MS.
 * A second server reads it and refuses to start, naming the first one and where to open it. A server that ended
 * without letting go (killed, crashed) holds the core until its record is LEASE_MS old, and a server on its own state
 * folder takes the core at once: that folder's lock, taken before, proves the previous server on it is gone.
 */
export const SERVER_DOC = "ovis-server";
export const BEAT_MS = 5_000;
export const LEASE_MS = 15_000;

/** The Ovis that serves a core, as its `ovis-server` document names it. */
export interface CoreHolder {
  /** this run of the server: a new random id at each start */
  id: string;
  pid: number;
  /** the state folder it serves from */
  state: string;
  /** the desktop app's own server */
  desktop: boolean;
  /** where to open it, once it listens */
  url: string | null;
  /** its last write, in ms since the epoch: every server on a core runs on the core's PC and reads that PC's clock */
  beat: number;
  /** how long after `beat` it still holds the core */
  lease_ms: number;
}

/** Another Ovis serves the core: this server does not start (it is no failure to reach herdr-core, so no fallback to herdr either). */
export class CoreLeaseRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CoreLeaseRefusal";
  }
}

/** The record a server wrote, or null for anything else (none, a server's release, a record no Ovis writes). */
export function parseHolder(value: unknown): CoreHolder | null {
  if (!isRecord(value)) return null;
  const { id, pid, state, desktop, url, beat, lease_ms } = value;
  if (typeof id !== "string" || typeof pid !== "number" || typeof state !== "string" || typeof beat !== "number" || !Number.isFinite(beat)) return null;
  if (typeof lease_ms !== "number" || !Number.isFinite(lease_ms) || lease_ms <= 0) return null;
  return { id, pid, state, desktop: desktop === true, url: typeof url === "string" ? url : null, beat, lease_ms };
}

/**
 * The other server that still holds the core by its document's `value`, or null where `me` may take it: no record, its
 * own, one of a server on the same state folder, or one whose lease ran out (a clock that jumped by more than a lease
 * either way ends it too).
 */
export function servingOther(value: unknown, me: { id: string; state: string }, now: number): CoreHolder | null {
  const holder = parseHolder(value);
  if (holder === null || holder.id === me.id || holder.state === me.state) return null;
  return Math.abs(now - holder.beat) < holder.lease_ms ? holder : null;
}

const named = (holder: CoreHolder): string => `${holder.desktop ? "the Ovis app" : "an Ovis server"} (pid ${holder.pid}, state folder ${holder.state})`;

/** What a server that may not start says: which Ovis serves the core, where to open it, and when a killed one lets go. */
export function refusalText(holder: CoreHolder, socket: string): string {
  const open = holder.url ? `open it at ${holder.url}` : "open that one";
  return `Another Ovis serves this herdr-core (${socket}): ${named(holder)}. One Ovis serves a herdr-core: ${open}, or stop it and start this one again. A server that ended without stopping lets go of the core ${Math.ceil(holder.lease_ms / 1000)} s after it last wrote its hold`;
}

/** This server's hold on its core. */
export interface CoreLease {
  /** where this server opens, named in its record from now on: written at once, and never fails (a failure is logged) */
  listening: (url: string) => Promise<void>;
  /** told why once another Ovis serves the core: it took the core after this one's hold ran out, or held it when this server first reached a core that did not answer at its start */
  lost: Promise<string>;
  /** lets go of the core: the next server starts at once. Never fails */
  release: () => Promise<void>;
}

const message = (error: unknown): string => error instanceof Error ? error.message : String(error);

/**
 * Takes the core for this server, or throws CoreLeaseRefusal naming the server that holds it. A core whose hello names
 * no `doc.set` keeps no documents: there is no hold to take, and the server serves it as before (null). A core that
 * does not answer yet does not stop the start, as no call of a starting server does: the hold is taken at a later beat,
 * and a server that then finds the core served by another is told so (`lost`).
 */
export async function takeCoreLease(hc: Pick<HcConnection, "call" | "hello">, me: Pick<CoreHolder, "pid" | "state" | "desktop">, socket: string, clock: () => number = Date.now): Promise<CoreLease | null> {
  const id = crypto.randomUUID();
  let url: string | null = null;
  /** the version of this server's last write, null until it wrote one */
  let version: number | null = null;
  const record = (): CoreHolder => ({ id, ...me, url, beat: clock(), lease_ms: LEASE_MS });
  const write = async (at: number): Promise<void> => {
    version = (await hc.call("doc.set", { name: SERVER_DOC, value: record(), version: at }, BEAT_MS)).version;
  };
  const conflict = (error: unknown) => error instanceof HcError && error.kind === "conflict";
  /**
   * Writes this server's record: at the version it wrote last, else read afresh, when the core is free for it. Answers
   * the server that holds the core instead, `no_documents` for a core that keeps none, or null once written. Another
   * writer coming first between the read and the write is read again, once.
   */
  const claim = async (): Promise<CoreHolder | "no_documents" | null> => {
    if (!layoutCalls(await hc.hello())) return "no_documents";
    if (version !== null) {
      try { await write(version); return null; }
      catch (error) { if (!conflict(error)) throw error; }
    }
    for (let attempt = 0; ; attempt++) {
      const doc = await hc.call("doc.get", { name: SERVER_DOC }, BEAT_MS);
      const other = servingOther(doc.value, { id, state: me.state }, clock());
      if (other !== null) return other;
      try { await write(doc.version); return null; }
      catch (error) { if (!conflict(error) || attempt > 0) throw error; }
    }
  };
  const noDocuments = () => console.warn("[herdr-core] this herdr-core keeps no documents, so nothing stops a second Ovis from serving it beside this one");

  let failing = false;
  try {
    const first = await claim();
    if (first === "no_documents") { noDocuments(); return null; }
    if (first !== null) throw new CoreLeaseRefusal(refusalText(first, socket));
  } catch (error) {
    if (error instanceof CoreLeaseRefusal) throw error;
    console.warn(`[herdr-core] the core did not answer, so this server takes its hold on it once it does: ${message(error)}`);
    failing = true;
  }

  const lost = Promise.withResolvers<string>();
  let held = true;
  /** the write under way: one at a time, and each one ends without throwing */
  let writing: Promise<void> = Promise.resolve();
  const renew = (): Promise<void> => {
    writing = writing.then(async () => {
      if (!held) return;
      try {
        const taken = await claim();
        failing = false;
        if (taken === null) return;
        held = false;
        clearInterval(timer);
        if (taken === "no_documents") noDocuments();
        else lost.resolve(`another Ovis serves this herdr-core: ${named(taken)}`);
      } catch (error) {
        // the core is away (restarting, gone): the next beat writes again, and this is said once until one goes through
        if (!failing) console.warn(`[herdr-core] this server's hold on the core was not renewed: ${message(error)}`);
        failing = true;
      }
    });
    return writing;
  };
  const timer = setInterval(() => void renew(), BEAT_MS);
  timer.unref();
  return {
    listening: (at) => {
      url = at;
      return renew();
    },
    lost: lost.promise,
    release: async () => {
      clearInterval(timer);
      const wasHeld = held;
      held = false;
      await writing;
      if (!wasHeld || version === null) return;
      try { await hc.call("doc.set", { name: SERVER_DOC, value: null, version }, BEAT_MS); }
      catch (error) {
        // a conflict: another server holds the core by now, and its record stays
        if (!conflict(error)) console.warn(`[herdr-core] this server could not let go of the core (the next server starts once its hold runs out): ${message(error)}`);
      }
    },
  };
}
