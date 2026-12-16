/**
 * A browser's TCP forward to a port on a PC reached over SSH. MachineManager keeps each PC's open and pending forwards on
 * its runtime; this opens them.
 */
import { MAX_PANELS_PER_PC } from "../../../../packages/protocol/browser-panel.ts";
import { LOCAL_MACHINE, type Machine } from "../../../../packages/protocol/machines.ts";
import type { SshConnection, SshForward } from "./ssh.ts";

/**
 * The ports of one PC forwarded at once: as many as the browser panels one PC keeps, each of which needs at most one.
 * So a panel within its PC's limit always has a place, and no page is shown through a port that opening another ended.
 */
const WEB_FORWARDS_PER_MACHINE = MAX_PANELS_PER_PC;

export class MachineForwardError extends Error {
  constructor(readonly code: "machine_not_found" | "forward_not_ssh" | "machine_offline" | "forward_busy" | "forward_full" | "forward_cancelled" | "forward_failed", message: string) {
    super(message);
  }
}

/**
 * Who a forward is open for: a request (POST /api/machines/<id>/forward), whose forward lasts as long as the
 * connection or until a later one needs its place, and a browser panel, which ends it with its last owner.
 */
export type ForwardHolder = "request" | "panel";

interface WebForward { port: number; ssh: SshForward; retiring?: true; holders: Set<ForwardHolder> }

/** One opening shared by every request for the same bind and port: cancelled only once all of them left. */
interface PendingWebForward { opening: Promise<number>; waiters: number; abort: AbortController; holders: Set<ForwardHolder> }

export interface WebForwards {
  open: Map<string, WebForward>;
  pending: Map<string, PendingWebForward>;
  tail: Promise<unknown>;
}

/** What a forward reads of the PC's runtime, each time: it holds the forwards and stops when the connection changes. */
interface ForwardedPc {
  readonly machine: Pick<Machine, "kind" | "state">;
  readonly ssh?: SshConnection | undefined;
  webForwards?: WebForwards | undefined;
}

/**
 * A failed cancellation keeps the entry: counted against the cap, never returned as a working forward, and cancelled
 * again by the next retirement.
 */
async function retire(forwards: WebForwards, key: string, forward: WebForward): Promise<void> {
  forward.retiring = true;
  await forward.ssh.close();
  forwards.open.delete(key);
}

/**
 * Ends the forward to `remotePort` once no panel shows that port any more (a browser panel's last owner let go,
 * apps/host/services/browser/browser-panels.ts): its listener and the master's forward. It is not handed out again
 * from this call on, and ends in its turn behind what this connection is opening: a request for the same port after
 * it opens a new one. False where none was open, and for a forward a request asked for too: that one is no panel's
 * to end, and lasts from here on as a request's does.
 */
export function closeWebForward(runtime: Pick<ForwardedPc, "webForwards"> | undefined, remotePort: number, bind: string): Promise<boolean> {
  const forwards = runtime?.webForwards;
  const key = `${bind}:${remotePort}`;
  const open = forwards?.open.get(key);
  if (!forwards || !open) return Promise.resolve(false);
  open.holders.delete("panel");
  if (open.holders.has("request")) return Promise.resolve(false);
  open.retiring = true;
  const closing = forwards.tail.then(async () => {
    if (forwards.open.get(key) === open) await retire(forwards, key, open);
    return true;
  });
  forwards.tail = closing.catch(() => undefined);
  return closing;
}

/** A browser's local TCP forward is separate from the bridge and belongs to this SSH connection. */
export async function openWebForward(runtime: ForwardedPc | undefined, id: string, remotePort: number, bind: string, ovisPort: number, signal: AbortSignal, holder: ForwardHolder = "request"): Promise<number> {
  const cancelled = () => new MachineForwardError("forward_cancelled", "Opening this SSH port forward was cancelled");
  if (signal.aborted) throw cancelled();
  if (id === LOCAL_MACHINE || (runtime && runtime.machine.kind !== "ssh")) throw new MachineForwardError("forward_not_ssh", "This PC is not connected over SSH");
  if (!runtime) throw new MachineForwardError("machine_not_found", "PC not found");
  const ssh = runtime.ssh;
  const offline = () => new MachineForwardError("machine_offline", "Connect this PC over SSH first");
  if (!ssh?.connected() || runtime.machine.state !== "connected") throw offline();
  const forwards: WebForwards = runtime.webForwards ??= { open: new Map(), pending: new Map(), tail: Promise.resolve() };
  const key = `${bind}:${remotePort}`;
  // Each request waits on its own signal; an aborted one alone is told so.
  const wait = async (entry: PendingWebForward): Promise<number> => {
    entry.waiters++;
    const left = Promise.withResolvers<never>();
    left.promise.catch(() => undefined);
    const leave = () => {
      if (--entry.waiters === 0) entry.abort.abort();
      left.reject(cancelled());
    };
    signal.addEventListener("abort", leave, { once: true });
    try { return await Promise.race([entry.opening, left.promise]); }
    finally { signal.removeEventListener("abort", leave); }
  };
  const pending = forwards.pending.get(key);
  if (pending) {
    // for the forward that opening opens, which starts with everyone it is for; and for one it found open instead
    pending.holders.add(holder);
    const port = await wait(pending);
    forwards.open.get(key)?.holders.add(holder);
    return port;
  }
  const holders = new Set<ForwardHolder>([holder]);
  const reuse = () => {
    const existing = forwards.open.get(key);
    if (!existing || existing.retiring) return undefined;
    if (existing.ssh.listening()) {
      for (const each of holders) existing.holders.add(each);
      return existing.port;
    }
    // one that stopped still holds the master's forward until a retirement ends it, and counts against the cap until then
    existing.retiring = true;
  };
  const existing = reuse();
  if (existing !== undefined) return existing;
  if (forwards.pending.size >= WEB_FORWARDS_PER_MACHINE) throw new MachineForwardError("forward_busy", "Too many ports are being opened for this PC");

  const current = () => runtime.ssh === ssh && runtime.webForwards === forwards && runtime.machine.state === "connected" && ssh.connected();
  const shared = new AbortController();
  const check = () => {
    if (shared.signal.aborted) throw cancelled();
    if (!current()) throw offline();
  };
  const opening = forwards.tail.then(async () => {
    try {
      check();
      const cached = reuse();
      if (cached !== undefined) return cached;
      check();
      const same = forwards.open.get(key);
      if (same?.retiring) await retire(forwards, key, same);
      else if (forwards.open.size >= WEB_FORWARDS_PER_MACHINE) {
        // the oldest forward no panel shows makes room, as the oldest always did, and so does one that stopped. One a
        // panel shows is never ended for another port: its page would stop loading with nothing said
        const spare = [...forwards.open].find(([, forward]) => forward.retiring || !forward.ssh.listening() || !forward.holders.has("panel"));
        if (!spare) throw new MachineForwardError("forward_full", "Every port Ovis forwards to this PC at once shows a page. Close one of them first.");
        await retire(forwards, ...spare);
      }
      check();
      const tunnel = await ssh.forward(remotePort, true, bind);
      // If Ovis listens only on another interface, the forward may still get its port number there.
      if (!current() || !tunnel.listening() || tunnel.port === ovisPort) {
        await tunnel.close();
        throw new Error("The port forward is no longer listening, or took Ovis's port number");
      }
      const { port } = tunnel;
      const opened: WebForward = { port, ssh: tunnel, holders };
      forwards.open.set(key, opened);
      if (shared.signal.aborted) {
        await retire(forwards, key, opened);
        throw cancelled();
      }
      return port;
    } catch (error) {
      if (error instanceof MachineForwardError && error.code === "forward_full") throw error;
      check();
      throw new MachineForwardError("forward_failed", "Ovis could not open this SSH port forward");
    }
  }).finally(() => forwards.pending.delete(key));
  const entry: PendingWebForward = { opening, waiters: 0, abort: shared, holders };
  forwards.pending.set(key, entry);
  forwards.tail = opening.catch(() => undefined);
  return wait(entry);
}
