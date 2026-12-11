import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import * as herdr from "../herdr/client.ts";
import type { HandOff } from "../herdr/channel.ts";
import { InputLedger, ovisWriter, PANES_KEPT, promptAgent, sendKeys, sendText, typingOf, type Writer, WRITES_KEPT } from "./input-ledger.ts";

afterEach(() => mock.restore());

/** The stamp of one output chunk read now, for a connection whose previous frame reached `after`. */
const read = (ledger: InputLedger, pane: string, after: number, connection: string) => ledger.stamp(pane, after, ledger.mark(pane), connection);

describe("InputLedger stamps", () => {
  test("a connection's own typing is not foreign to it, and is to every other connection", () => {
    const ledger = new InputLedger();
    ledger.record("p", typingOf("c"));
    expect(read(ledger, "p", 0, "c")).toEqual({ through: 1, foreign: false });
    expect(read(ledger, "p", 0, "d")).toEqual({ through: 1, foreign: true });
  });

  test("a server-side write is foreign even to the connection it came from", () => {
    const ledger = new InputLedger();
    ledger.record("p", ovisWriter("composer", "c"));
    expect(read(ledger, "p", 0, "c").foreign).toBe(true);
  });

  test("a stamp covers only the writes after the connection's previous frame", () => {
    const ledger = new InputLedger();
    ledger.record("p", typingOf("d"));
    const first = read(ledger, "p", 0, "c");
    expect(first).toEqual({ through: 1, foreign: true });
    ledger.record("p", typingOf("c"));
    expect(read(ledger, "p", first.through, "c")).toEqual({ through: 2, foreign: false });
  });

  test("numbers each pane's writes on their own: another pane's write moves no watermark here", () => {
    const ledger = new InputLedger();
    ledger.record("q", ovisWriter("http"));
    ledger.record("q", typingOf("d"));
    expect(read(ledger, "p", 0, "c")).toEqual({ through: 0, foreign: false });
    ledger.record("p", typingOf("c"));
    expect(read(ledger, "p", 0, "c")).toEqual({ through: 1, foreign: false });
  });

  test("output read before a hand-over keeps its read-time number: the hand-over's mark waits for output read after it", () => {
    const ledger = new InputLedger();
    const before = ledger.mark("p");
    ledger.record("p", ovisWriter("http"));
    expect(ledger.stamp("p", 0, before, "c")).toEqual({ through: 0, foreign: false });
    expect(read(ledger, "p", before, "c")).toEqual({ through: 1, foreign: true });
    // nor does an own key make output read before it look like its echo
    const older = ledger.mark("p");
    ledger.record("p", typingOf("c"));
    expect(ledger.stamp("p", 1, older, "c").through).toBe(1);
    expect(read(ledger, "p", 1, "c")).toEqual({ through: 2, foreign: false });
  });

  test("every read while another writer's bytes may still be held is foreign, and the first read after it ends", () => {
    const ledger = new InputLedger();
    const end = ledger.begin("p", ovisWriter("composer", "c"));
    const first = read(ledger, "p", 0, "c");
    expect(first.foreign).toBe(true);
    // hc may type the held bytes between two reads: the second read is foreign as well
    const second = read(ledger, "p", first.through, "c");
    expect(second.foreign).toBe(true);
    end();
    const after = read(ledger, "p", second.through, "c");
    expect(after.foreign).toBe(true);
    expect(read(ledger, "p", after.through, "c")).toEqual({ through: after.through, foreign: false });
  });

  test("a connection's own held write is never foreign to it", () => {
    const ledger = new InputLedger();
    const end = ledger.begin("p", typingOf("c"));
    const first = read(ledger, "p", 0, "c");
    expect(read(ledger, "p", first.through, "c").foreign).toBe(false);
    end();
    expect(read(ledger, "p", first.through, "c").foreign).toBe(false);
    expect(read(ledger, "p", 0, "d").foreign).toBe(true);
  });

  test("a replay is unknown, never foreign: false, whatever the ledger holds", () => {
    const ledger = new InputLedger();
    // a restarted bridge: the terminal's screen holds writes no ledger here saw
    expect(ledger.replay("p")).toEqual({ through: 0, foreign: true, unknown: true });
    ledger.record("p", typingOf("c"));
    expect(ledger.replay("p")).toEqual({ through: 1, foreign: true, unknown: true });
  });

  test("a range reaching past the writes kept is unknown", () => {
    const ledger = new InputLedger();
    ledger.record("p", typingOf("d"));
    for (let i = 0; i < WRITES_KEPT; i++) ledger.record("p", typingOf("c"));
    expect(read(ledger, "p", 1, "c")).toEqual({ through: WRITES_KEPT + 1, foreign: false });
    expect(read(ledger, "p", 0, "c")).toEqual({ through: WRITES_KEPT + 1, foreign: true, unknown: true });
  });

  test("a pane forgotten past PANES_KEPT numbers its next write above every number it had, and a range from before it is unknown", () => {
    const ledger = new InputLedger();
    ledger.record("p", typingOf("d"));
    for (let i = 0; i < 4; i++) ledger.record("p", typingOf("c"));
    const old = read(ledger, "p", 0, "c").through;
    for (let i = 0; i < PANES_KEPT; i++) ledger.record(`other-${i}`, typingOf("c"));
    ledger.record("p", typingOf("c"));
    // the watermark a viewer kept still counts: nothing after it was lost
    expect(read(ledger, "p", old, "c")).toEqual({ through: old + 1, foreign: false });
    // d's write, before it, is no longer kept
    expect(read(ledger, "p", 0, "c")).toEqual({ through: old + 1, foreign: true, unknown: true });
  });
});

describe("the recorded sinks", () => {
  /** The hand-off a write passes to herdr's client, and the writer it names. */
  const handed = (): { writer: () => Writer | undefined; pane: () => string | undefined } => {
    let hand: (HandOff & { paneId?: string; writer?: Writer }) | undefined;
    const take = (given: unknown) => { hand = given as typeof hand; };
    spyOn(herdr, "paneSendText").mockImplementation(async (...args: unknown[]) => take(args[6]));
    spyOn(herdr, "paneSendKeys").mockImplementation(async (...args: unknown[]) => take(args[6]));
    spyOn(herdr, "agentPrompt").mockImplementation(async (...args: unknown[]) => take(args[4]));
    return { writer: () => hand?.writer, pane: () => hand?.paneId };
  };

  test("hand herdr's client the pane and writer to record at the hand-over, never recording at the guard", async () => {
    const hand = handed();
    const guard = mock(() => true);
    await sendText(typingOf("c"), "p", "x", { guard });
    expect([hand.pane(), hand.writer()]).toEqual(["p", typingOf("c")]);
    // the guard is herdr's to ask once connected: the sink itself never asks it
    expect(guard).not.toHaveBeenCalled();
    await sendKeys(ovisWriter("card"), "p", ["Enter"]);
    expect(hand.writer()).toEqual(ovisWriter("card"));
    await promptAgent(ovisWriter("composer", "c"), "p", "hello");
    expect(hand.writer()).toEqual(ovisWriter("composer", "c"));
  });
});
