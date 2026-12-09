import type { HerdrSubscription, SubscribeHandlers, Subscription } from "./client.ts";

/** A runtime's answer to one call, as herdr's socket carries it: the result, or the runtime's own refusal. */
export type WireReply = { result: unknown } | { error: { code: string; message: string } };

/**
 * A runtime that answers herdr's calls inside this process (herdr-core). The client (client.ts) reaches it by the
 * address it is served under, where herdr's own server is reached over its socket, so a caller names a runtime the
 * same way for both and never learns which one answers.
 *
 * `call` answers one request; a throw is a failure of the runtime itself, not its refusal. `subscribe` streams events
 * as herdr's `events.subscribe` does: `onStarted` once the stream is open, then `onEvent`, and an end is `onError`
 * (if it failed) then `onClose`. The client keeps the caller's side as it does over herdr's socket: the time limit,
 * the sender's confirm and guard on a later turn than the call, the copies of params, answers and events, and every
 * handler called on a turn of its own, never on the runtime's stack.
 */
export interface HerdrWire {
  call(method: string, params: Record<string, unknown>): Promise<WireReply>;
  subscribe(subscriptions: HerdrSubscription[], handlers: SubscribeHandlers): Subscription;
}

const served = new Map<string, HerdrWire>();

/** Serves `wire` under `address` until the returned function is called; an address serves one wire at a time. */
export function serveWire(address: string, wire: HerdrWire): () => void {
  if (served.has(address)) throw new Error(`a herdr runtime is served at ${address} already`);
  served.set(address, wire);
  return () => { if (served.get(address) === wire) served.delete(address); };
}

export function wireAt(address: string): HerdrWire | null {
  return served.get(address) ?? null;
}
