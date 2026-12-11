import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import * as herdr from "../herdr/client.ts";
import { type HandOff, handOverHeld } from "../herdr/channel.ts";
import { HcError, HcReplyError, hcAnswered } from "../../../packages/hc/connection.ts";
import { InputLedger, joinReads, ovisWriter, PANES_KEPT, promptAgent, sendKeys, sendText, typingOf, type Writer, WRITES_KEPT } from "./input-ledger.ts";

afterEach(() => mock.restore());

/** The stamp of one output chunk read now, for a connection whose previous frame reached `after`. */
const read = (ledger: InputLedger, pane: string, after: number, connection: string) => ledger.stamp(pane, after, ledger.read(pane), connection);
const UNKNOWN = { foreign: true as const, unknown: true as const };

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

  test("numbers each pane's writes on their own: another pane's write moves no watermark here", () => {
    const ledger = new InputLedger();
    ledger.record("p", typingOf("c"));
    ledger.record("q", ovisWriter("http"));
    ledger.record("q", typingOf("d"));
    expect(read(ledger, "p", 0, "c")).toEqual({ through: 1, foreign: false });
  });

  test("output read before a hand-over keeps its read-time number: the hand-over's mark waits for output read after it", () => {
    const ledger = new InputLedger();
    ledger.record("p", typingOf("c"));
    const before = ledger.read("p");
    ledger.record("p", ovisWriter("http"));
    expect(ledger.stamp("p", 1, before, "c")).toEqual({ through: 1, foreign: false });
    expect(read(ledger, "p", 1, "c")).toEqual({ through: 2, foreign: true });
  });

  // (d): no entry is no evidence
  test("a pane this process never saw written is unknown, never a clean zero", () => {
    expect(read(new InputLedger(), "p", 0, "c")).toEqual({ through: 0, ...UNKNOWN });
  });

  test("a replay is unknown, whatever the ledger holds", () => {
    const ledger = new InputLedger();
    ledger.record("p", typingOf("c"));
    expect(ledger.stamp("p", 0, "replay", "c")).toEqual({ through: 1, ...UNKNOWN });
  });

  test("a range reaching past the writes kept is unknown", () => {
    const ledger = new InputLedger();
    ledger.record("p", typingOf("d"));
    for (let i = 0; i < WRITES_KEPT; i++) ledger.record("p", typingOf("c"));
    expect(read(ledger, "p", 1, "c")).toEqual({ through: WRITES_KEPT + 1, foreign: false });
    expect(read(ledger, "p", 0, "c")).toEqual({ through: WRITES_KEPT + 1, ...UNKNOWN });
  });
});

describe("the one rule: an open or lost hand-off is never evidence", () => {
  // finding 1: a held composer send, a frame, then C's own write, then a read while the send is still open
  test("an own write numbered while another writer's hand-off is open does not make the next read clean", () => {
    const ledger = new InputLedger();
    ledger.record("p", typingOf("c"));
    const end = ledger.begin("p", ovisWriter("composer"));
    const first = read(ledger, "p", 1, "c");
    expect(first).toMatchObject(UNKNOWN);
    ledger.record("p", typingOf("c"));
    expect(read(ledger, "p", first.through, "c")).toMatchObject(UNKNOWN);
    end("answered");
    const after = read(ledger, "p", first.through, "c");
    expect(after.foreign).toBe(true);
    expect(read(ledger, "p", after.through, "c")).toEqual({ through: after.through, foreign: false });
  });

  test("a second held writer ending first leaves the first one's hand-off open", () => {
    const ledger = new InputLedger();
    ledger.record("p", typingOf("c"));
    const first = ledger.begin("p", ovisWriter("composer"));
    const second = ledger.begin("p", ovisWriter("card"));
    second("answered");
    expect(read(ledger, "p", 1, "c")).toMatchObject(UNKNOWN);
    first("answered");
    expect(read(ledger, "p", 1, "c")).toEqual({ through: 5, foreign: true });
  });

  // finding 6: a request accepted for processing is no key handed to the terminal
  test("an own held request is no delivery evidence until its outcome is known", () => {
    const ledger = new InputLedger();
    ledger.record("p", typingOf("c"));
    const end = ledger.begin("p", typingOf("c"));
    expect(read(ledger, "p", 1, "c")).toMatchObject(UNKNOWN);
    end("answered");
    expect(read(ledger, "p", 1, "c")).toEqual({ through: 3, foreign: false });
  });

  // finding 2: a local timeout is no answer
  test("a hand-off whose outcome was lost leaves the pane unknown until a later hand-off is answered", () => {
    const ledger = new InputLedger();
    ledger.record("p", typingOf("c"));
    ledger.begin("p", ovisWriter("card"))("lost");
    const lost = read(ledger, "p", 1, "c");
    expect(lost).toMatchObject(UNKNOWN);
    // an unrelated read spends nothing: the pane stays unknown
    expect(read(ledger, "p", lost.through, "c")).toMatchObject(UNKNOWN);
    ledger.record("p", typingOf("c"));
    expect(read(ledger, "p", lost.through, "c")).toMatchObject(UNKNOWN);
    // the recovery boundary: a hand-off begun after the loss that the owner answered
    ledger.begin("p", typingOf("c"))("answered");
    const recovered = read(ledger, "p", lost.through, "c");
    expect(recovered.foreign).toBe(false);
    expect(recovered.unknown).toBeUndefined();
  });

  test("a lost line leaves the pane unknown until a fresh attach, and its writes' ranges unknown after it", () => {
    const ledger = new InputLedger();
    ledger.record("p", typingOf("c"));
    ledger.lose("p");
    expect(read(ledger, "p", 1, "c")).toMatchObject(UNKNOWN);
    ledger.recover("p");
    expect(read(ledger, "p", 0, "c")).toMatchObject(UNKNOWN);
    expect(read(ledger, "p", 1, "c")).toEqual({ through: 1, foreign: false });
  });

  test("a write that may have gone in only in part is lost, and a fresh attach does not end that", () => {
    const ledger = new InputLedger();
    ledger.record("p", typingOf("c"));
    ledger.lost("p", typingOf("c"));
    ledger.recover("p");
    expect(read(ledger, "p", 2, "c")).toMatchObject(UNKNOWN);
  });
});

describe("joinReads: one frame from several reads", () => {
  // finding 4: two reads on opposite sides of a write
  test("is clean only when every read was and nothing was numbered between them", () => {
    const ledger = new InputLedger();
    ledger.record("p", typingOf("c"));
    const old = ledger.read("p");
    const same = ledger.read("p");
    expect(ledger.stamp("p", 0, joinReads(old, same)!, "c")).toEqual({ through: 1, foreign: false });
    ledger.record("p", typingOf("c"));
    const newer = ledger.read("p");
    expect(ledger.stamp("p", 0, joinReads(old, newer)!, "c")).toEqual({ through: 2, ...UNKNOWN });
    expect(joinReads(null, newer)).toBe(newer);
  });
});

describe("eviction", () => {
  // finding 9
  test("never drops the pane being written, even when every other kept pane holds a hand-off", () => {
    const ledger = new InputLedger();
    for (let i = 0; i < PANES_KEPT; i++) ledger.begin(`held-${i}`, ovisWriter("composer"));
    ledger.record("p", typingOf("c"));
    expect(read(ledger, "p", 0, "c")).toEqual({ through: 1, foreign: false });
  });

  test("lends an untouched pane no number of an evicted one", () => {
    const ledger = new InputLedger();
    for (let i = 0; i < 100; i++) ledger.record("q", typingOf("c"));
    for (let i = 0; i < PANES_KEPT; i++) ledger.record(`other-${i}`, typingOf("c"));
    expect(ledger.read("p").seq).toBe(0);
    // q itself numbers on above what it had
    ledger.record("q", typingOf("c"));
    expect(ledger.read("q").seq).toBe(101);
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
    expect(guard).not.toHaveBeenCalled();
    await sendKeys(ovisWriter("card"), "p", ["Enter"]);
    expect(hand.writer()).toEqual(ovisWriter("card"));
    await promptAgent(ovisWriter("composer", "c"), "p", "hello");
    expect(hand.writer()).toEqual(ovisWriter("composer", "c"));
  });
});

describe("handOverHeld: only the owner's answer is an outcome", () => {
  // finding 2: hc's own reply (a refusal, an acknowledged cancel) is an answer; a local timeout or a dead line is not
  test.each([
    ["a reply", () => Promise.resolve(), "answered"],
    ["hc's refusal", () => Promise.reject(new HcReplyError("cancelled", "dropped")), "answered"],
    ["a local timeout", () => Promise.reject(new HcError("timeout", "no answer")), "lost"],
    ["a line that went", () => Promise.reject(new HcError("closed", "gone")), "lost"],
  ] as const)("%s", async (_label, write, outcome) => {
    const ended: string[] = [];
    const hand: HandOff = { now() {}, lost() {}, begin: () => (how) => { ended.push(how); } };
    await handOverHeld(hand, write, hcAnswered).catch(() => {});
    expect(ended).toEqual([outcome]);
  });
});
