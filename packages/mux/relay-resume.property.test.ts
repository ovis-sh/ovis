import { expect, it } from "bun:test";
import type { MuxClock, MuxEngine } from "./relay-mux-engine.ts";
import { decodeFrame, encodeFrame, FrameType } from "./relay-mux.ts";
import { ResumeAdapter } from "./relay-resume.ts";

const idle: MuxClock = { now: () => 0, setTimeout: () => () => {} };

/** A deterministic generator, so a failing seed is a schedule that can be read again. */
function generator(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/** One end: its adapter, what its engine dispatched, and the peer's acknowledgements as its engine would take them. */
function end() {
  const engine = { stats: { acknowledged: 0n }, receive(bytes: Uint8Array) {
    const frame = decodeFrame(bytes);
    if (frame.type === FrameType.RECEIVED && frame.payload > engine.stats.acknowledged) engine.stats.acknowledged = frame.payload;
  } };
  const adapter = new ResumeAdapter(idle, true);
  return { engine, adapter, dispatched: [] as bigint[], sent: 0 };
}

const ping = (n: number): Uint8Array => encodeFrame({ type: FrameType.PING, flags: 0, stream_id: 0, payload: BigInt(n) });

it.each(Array.from({ length: 60 }, (_, seed) => seed + 1))("Exactly once (property), seed %p: after every resume each side read the other's frames once, in order, with no gap", async (seed) => {
  const random = generator(seed);
  const a = end();
  const b = end();
  const flight = { toB: [] as ArrayBuffer[], toA: [] as ArrayBuffer[] };
  // a carrier generation: a write on a carrier that was cut goes nowhere
  let generation = 0;
  const carrier = (queue: "toB" | "toA") => {
    const own = generation;
    return { send: async (data: ArrayBuffer) => { if (own === generation) flight[queue].push(data); } };
  };
  a.adapter.bind(a.engine as unknown as MuxEngine, carrier("toB"));
  b.adapter.bind(b.engine as unknown as MuxEngine, carrier("toA"));
  const deliver = (to: typeof a, data: ArrayBuffer): void => {
    to.adapter.inbound(data);
    const frame = decodeFrame(new Uint8Array(data));
    if (frame.type === FrameType.PING) to.dispatched.push(frame.payload);
  };
  let resumes = 0;
  for (let step = 0; step < 400 || resumes < 3; step++) {
    const roll = random();
    if (roll < 0.3) void a.adapter.send(ping(++a.sent));
    else if (roll < 0.6) void b.adapter.send(ping(++b.sent));
    else if (roll < 0.75) { const data = flight.toB.shift(); if (data) deliver(b, data); }
    else if (roll < 0.9) { const data = flight.toA.shift(); if (data) deliver(a, data); }
    else if (roll < 0.97) {
      // a receipt from one end to the other, as its engine sends one
      if (random() < 0.5) a.engine.stats.acknowledged = a.engine.stats.acknowledged > b.adapter.received ? a.engine.stats.acknowledged : b.adapter.received;
      else b.engine.stats.acknowledged = b.engine.stats.acknowledged > a.adapter.received ? b.engine.stats.acknowledged : a.adapter.received;
    } else {
      // the carrier is cut at this position: what is in flight is lost, both ends suspend, and both resume on a new one
      generation++;
      flight.toA.length = 0;
      flight.toB.length = 0;
      a.adapter.suspend();
      b.adapter.suspend();
      if (random() < 0.5) void a.adapter.send(ping(++a.sent));
      const [aReceived, bReceived] = [a.adapter.received, b.adapter.received];
      a.adapter.acknowledge(bReceived);
      b.adapter.acknowledge(aReceived);
      a.adapter.resume(carrier("toB"), bReceived);
      b.adapter.resume(carrier("toA"), aReceived);
      resumes++;
    }
  }
  await Promise.resolve();
  while (flight.toB.length || flight.toA.length) {
    const toB = flight.toB.shift();
    if (toB) deliver(b, toB);
    const toA = flight.toA.shift();
    if (toA) deliver(a, toA);
  }
  expect(b.dispatched).toEqual(Array.from({ length: a.sent }, (_, i) => BigInt(i + 1)));
  expect(a.dispatched).toEqual(Array.from({ length: b.sent }, (_, i) => BigInt(i + 1)));
  expect(resumes).toBeGreaterThanOrEqual(3);
});
