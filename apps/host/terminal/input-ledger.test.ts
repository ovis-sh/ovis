import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import * as herdr from "../herdr/client.ts";
import { InputLedger, inputLedger, ovisWriter, sendKeys, sendText, typingOf, WRITES_KEPT } from "./input-ledger.ts";

afterEach(() => mock.restore());

describe("InputLedger stamps", () => {
  test("a connection's own typing is not foreign to it, and is to every other connection", () => {
    const ledger = new InputLedger();
    ledger.record("p", typingOf("c"));
    expect(ledger.stamp("p", 0, "c")).toEqual({ through: 1, foreign: false });
    expect(ledger.stamp("p", 0, "d")).toEqual({ through: 1, foreign: true });
  });

  test("a server-side write is foreign even to the connection it came from", () => {
    const ledger = new InputLedger();
    ledger.record("p", ovisWriter("composer", "c"));
    expect(ledger.stamp("p", 0, "c").foreign).toBe(true);
  });

  test("a stamp covers only the writes after the connection's previous one", () => {
    const ledger = new InputLedger();
    ledger.record("p", typingOf("d"));
    const first = ledger.stamp("p", 0, "c");
    expect(first).toEqual({ through: 1, foreign: true });
    ledger.record("p", typingOf("c"));
    expect(ledger.stamp("p", first.through, "c")).toEqual({ through: 2, foreign: false });
  });

  test("a replay covers the whole ledger", () => {
    const ledger = new InputLedger();
    expect(ledger.stamp("p", 0, "c")).toEqual({ through: 0, foreign: false });
    ledger.record("p", typingOf("d"));
    ledger.record("p", typingOf("c"));
    expect(ledger.stamp("p", 0, "c")).toEqual({ through: 2, foreign: true });
  });

  test("writes to another pane neither show nor count as foreign", () => {
    const ledger = new InputLedger();
    ledger.record("other", ovisWriter("http"));
    ledger.record("p", typingOf("c"));
    expect(ledger.stamp("p", 0, "c")).toEqual({ through: 2, foreign: false });
  });

  test("a range reaching past the writes kept reads as foreign", () => {
    const ledger = new InputLedger();
    ledger.record("p", typingOf("d"));
    for (let i = 0; i < WRITES_KEPT; i++) ledger.record("p", typingOf("c"));
    expect(ledger.stamp("p", 1, "c").foreign).toBe(false);
    expect(ledger.stamp("p", 0, "c").foreign).toBe(true);
  });
});

/** A seeded run of small numbers, so each concurrent call yields a different but repeatable number of turns. */
function turns(seed: number): () => number {
  let state = seed;
  return () => { state = (state * 1103515245 + 12345) % 2147483648; return state % 7; };
}

async function yieldTurns(count: number): Promise<void> {
  for (let i = 0; i < count; i++) await Promise.resolve();
}

describe("the recorded sinks", () => {
  test("number writes in the order herdr is handed them, under concurrent sinks", async () => {
    const pane = `order-${crypto.randomUUID()}`;
    const handed: { label: string; seq: number }[] = [];
    const next = turns(7);
    // herdr asks the guard right before it writes the request: that is the hand-over
    const handOver = async (label: string, guard: (() => boolean) | undefined) => {
      await yieldTurns(next());
      if (guard?.()) handed.push({ label, seq: inputLedger.through });
    };
    spyOn(herdr, "paneSendText").mockImplementation(async (_pane, text, _socket, guard) => handOver(text, guard));
    spyOn(herdr, "paneSendKeys").mockImplementation(async (_pane, keys, _socket, guard) => handOver(keys.join("+"), guard));
    const writes: Promise<void>[] = [];
    for (let i = 0; i < 40; i++) {
      if (i % 3 === 0) writes.push(sendText(typingOf("c"), pane, `t${i}`));
      else if (i % 3 === 1) writes.push(sendKeys(ovisWriter("card"), pane, [`k${i}`]));
      // an attach write records and hands its bytes over in the same turn
      else writes.push(yieldTurns(next()).then(() => { inputLedger.record(pane, typingOf("d")); handed.push({ label: `a${i}`, seq: inputLedger.through }); }));
    }
    await Promise.all(writes);
    expect(handed).toHaveLength(40);
    expect(handed.map((write) => write.seq)).toEqual(handed.map((write) => write.seq).toSorted((a, b) => a - b));
    expect(new Set(handed.map((write) => write.seq)).size).toBe(40);
  });

  test("record nothing for a write the guard refuses", async () => {
    const pane = `refused-${crypto.randomUUID()}`;
    spyOn(herdr, "paneSendText").mockImplementation(async (_pane, _text, _socket, guard) => { guard?.(); });
    const before = inputLedger.through;
    await sendText(typingOf("c"), pane, "x", { guard: () => false });
    expect(inputLedger.through).toBe(before);
    expect(inputLedger.stamp(pane, 0, "d").foreign).toBe(false);
  });

  test("record a request herdr writes in parts once, however often it asks the guard", async () => {
    const pane = `parts-${crypto.randomUUID()}`;
    spyOn(herdr, "paneSendKeys").mockImplementation(async (_pane, _keys, _socket, guard) => { guard?.(); guard?.(); guard?.(); });
    const before = inputLedger.through;
    await sendKeys(ovisWriter("http"), pane, ["Enter"]);
    expect(inputLedger.through).toBe(before + 1);
  });
});
