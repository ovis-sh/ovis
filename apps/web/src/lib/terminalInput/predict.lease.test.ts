import { afterEach, describe, expect, test } from "bun:test";
import { LEASE_PANE, leaseRig, patchCells, predictHarness, PROMPT, RUN, type PredictHarness } from "./predict.test-support.ts";

let opened: PredictHarness[] = [];
afterEach(() => {
  for (const harness of opened) harness.dispose();
  opened = [];
});

async function harness(): Promise<PredictHarness> {
  const made = await predictHarness();
  opened.push(made);
  return made;
}

/**
 * A bash prompt on a PC that grants the typing lease: "l" asked for it and went unguessed, which gave that line up;
 * the grant came, Enter drew a new prompt on row 1, and "s", the first key there, began the epoch its echo confirmed.
 * The grant was asked for at 0; "s" went at 100 and was echoed at 200.
 */
async function leasedPrompt(ttl = 60_000) {
  const h = await harness();
  const rig = leaseRig(h);
  h.server(PROMPT);
  h.frame();
  h.type("l");
  expect(rig.sent).toEqual([{ type: "lease-request", pane_id: LEASE_PANE, id: expect.any(Number) }]);
  expect(patchCells(h.frame().patch)).toEqual([]);
  h.clock.advance(50);
  rig.grant(1, ttl);
  h.server("l");
  h.type("\r");
  h.clock.advance(50);
  h.server(`${RUN}${PROMPT}`);
  h.frame();
  h.type("s");
  expect(patchCells(h.frame().patch)).toEqual([]);
  h.clock.advance(100);
  h.server("s");
  expect(h.frame().rows[1]).toBe("$ s");
  return { h, rig };
}

describe("the lease is the permission", () => {
  test("the first key at a prompt asks for the lease and is not guessed; the first key sent while it is held begins the epoch", async () => {
    const { h } = await leasedPrompt();
    h.type("x");
    const drawn = h.frame();
    expect([drawn.rows[1], patchCells(drawn.patch)]).toEqual(["$ sx", ["1:3:x"]]);
  });

  test("a key sent before the grant gives its line up: the grant draws nothing on that prompt", async () => {
    const h = await harness();
    const rig = leaseRig(h);
    h.server(PROMPT);
    h.frame();
    h.type("l");
    rig.grant(1);
    for (const key of "ls") {
      h.type(key);
      expect(patchCells(h.frame().patch)).toEqual([]);
      h.clock.advance(100);
      h.server(key);
      expect(patchCells(h.frame().patch)).toEqual([]);
    }
    h.type("x");
    expect(patchCells(h.frame().patch)).toEqual([]);
  });

  test("a lease refused: no key begins an epoch, and nothing is ever drawn", async () => {
    const h = await harness();
    const rig = leaseRig(h);
    h.server(PROMPT);
    for (const key of "abcd") {
      h.type(key);
      rig.receive({ type: "lease-end", pane_id: LEASE_PANE, reason: "refused", id: rig.requested() });
      expect(patchCells(h.frame().patch)).toEqual([]);
      h.clock.advance(100);
      h.server(key);
      expect(patchCells(h.frame().patch)).toEqual([]);
    }
  });

  test("while it is held, another viewer and another client sizing the pane close nothing: the lease supersedes those gates", async () => {
    const { h } = await leasedPrompt();
    h.state.shared = true;
    h.state.typists++;
    h.type("x");
    expect(patchCells(h.frame().patch)).toEqual(["1:3:x"]);
    expect(h.predictor.status()).toBe("active");
  });

  test("input this page sent outside typing (an input row's Enter) ends the line though the lease holds: the PC counts it as the holder's own", async () => {
    const { h } = await leasedPrompt();
    h.type("x");
    expect(patchCells(h.frame().patch)).toEqual(["1:3:x"]);
    h.state.untyped++;
    expect(patchCells(h.frame().patch)).toEqual([]);
    h.type("y");
    expect(patchCells(h.frame().patch)).toEqual([]);
  });

  test("a write the PC never saw that deletes the confirmed `s` right of the cursor (raw Left, then an erase to the end of the line) leaves nothing predicted", async () => {
    const { h } = await leasedPrompt();
    h.type("\x1b[D");
    h.server("\b");
    h.frame();
    h.server("\x1b[K");
    h.frame();
    h.type("x");
    const drawn = h.frame();
    expect([drawn.rows[1], patchCells(drawn.patch), drawn.patch.cursor]).toEqual(["$", [], null]);
  });

  test("the same deletion, the next key typed before any frame showed it: the key's edit never claims the deleted cells", async () => {
    const { h } = await leasedPrompt();
    h.type("\x1b[D");
    h.server("\b");
    h.frame();
    h.server("\x1b[K");
    h.type("x");
    const drawn = h.frame();
    expect([drawn.rows[1], patchCells(drawn.patch), drawn.patch.cursor]).toEqual(["$", [], null]);
  });

  test("confirmed text deleted by a write the PC never saw leaves real blanks: an insert typed before the next frame never takes them for its own", async () => {
    const { h } = await leasedPrompt();
    h.type("t");
    h.frame();
    h.clock.advance(100);
    h.server("t");
    h.frame();
    h.type("\x01");
    h.server("\b\b");
    h.frame();
    h.server("\x1b[K");
    h.type("x");
    const drawn = h.frame();
    expect([drawn.rows[1], patchCells(drawn.patch), drawn.patch.cursor]).toEqual(["$", [], null]);
  });

  test("a write the PC never saw that erases the confirmed part of the line (Backspace over `s`) erases the guesses in the frame that shows it", async () => {
    const { h } = await leasedPrompt();
    h.type("x");
    expect(patchCells(h.frame().patch)).toEqual(["1:3:x"]);
    h.server("\b \b");
    const drawn = h.frame();
    expect([drawn.rows[1], patchCells(drawn.patch), drawn.patch.cursor]).toEqual(["$", [], null]);
  });

  test("a PC that grants no lease (or a forwarder on the way that did not vouch for it) keeps today's gates", async () => {
    const h = await harness();
    h.server(PROMPT);
    h.frame();
    h.type("l");
    h.frame();
    h.clock.advance(100);
    h.server("l");
    h.frame();
    h.type("s");
    expect(patchCells(h.frame().patch)).toEqual(["0:3:s"]);
    h.state.typists++;
    expect(patchCells(h.frame().patch)).toEqual([]);
    h.state.shared = true;
    h.type("x");
    expect([patchCells(h.frame().patch), h.predictor.status()]).toEqual([[], "viewer"]);
  });

  test("an epoch begun under the lease ends once the PC no longer offers it", async () => {
    const { h } = await leasedPrompt();
    h.type("x");
    h.frame();
    h.state.lease = null;
    expect(patchCells(h.frame().patch)).toEqual([]);
  });

  test("the grant's time, counted from its request's send, is checked at each frame: once it ran out the frame erases, with no timer run", async () => {
    const { h, rig } = await leasedPrompt(400);
    // at 200, half the grant went: this key renews, and the renewal goes unanswered
    h.type("x");
    expect(rig.sent.at(-1)).toEqual({ type: "lease-request", pane_id: LEASE_PANE, id: expect.any(Number) });
    expect(rig.requested()).not.toBe(rig.sent.flatMap((frame) => (frame.type === "lease-request" ? [frame.id] : []))[0]);
    expect(patchCells(h.frame().patch)).toEqual(["1:3:x"]);
    h.clock.skip(199);
    expect(patchCells(h.frame().patch)).toEqual(["1:3:x"]);
    h.clock.skip(1);
    const drawn = h.frame();
    expect([drawn.rows[1], patchCells(drawn.patch)]).toEqual(["$ s", []]);
  });
});

describe("revoke", () => {
  test("the frame after it draws no guess, and the ack leaves only once that frame is painted", async () => {
    const { h, rig } = await leasedPrompt();
    h.type("x");
    expect(patchCells(h.frame().patch)).toEqual(["1:3:x"]);
    const asked = h.state.frames;
    rig.receive({ type: "lease-revoke", pane_id: LEASE_PANE, seq: 1 });
    expect(h.state.frames).toBe(asked + 1);
    const acks = () => rig.sent.filter((frame) => frame.type === "lease-ack");
    expect(patchCells(h.predictor.frame())).toEqual([]);
    expect(acks()).toEqual([]);
    h.predictor.painted();
    expect(acks()).toEqual([{ type: "lease-ack", pane_id: LEASE_PANE, seq: 1 }]);
    // guessing stays off: a key now asks for the lease anew and draws nothing
    h.type("y");
    expect(patchCells(h.frame().patch)).toEqual([]);
  });

  test("with nothing drawn, the ack leaves at once", async () => {
    const h = await harness();
    const rig = leaseRig(h);
    h.server(PROMPT);
    h.frame();
    h.type("l");
    rig.grant(3);
    h.type("s");
    h.frame();
    rig.receive({ type: "lease-revoke", pane_id: LEASE_PANE, seq: 3 });
    expect(rig.sent.at(-1)).toEqual({ type: "lease-ack", pane_id: LEASE_PANE, seq: 3 });
  });
});

describe("suspension", () => {
  test("a page hidden erases in the next frame, gives the lease back after it, and the line draws nothing more until a new prompt", async () => {
    const { h, rig } = await leasedPrompt();
    h.type("x");
    h.frame();
    rig.page.hide();
    expect(patchCells(h.frame().patch)).toEqual([]);
    expect(rig.sent.at(-1)).toEqual({ type: "lease-release", pane_id: LEASE_PANE, seq: 1 });
    h.clock.advance(100);
    h.server("x");
    h.frame();
    h.type("y");
    rig.grant(2);
    h.type("z");
    expect(patchCells(h.frame().patch)).toEqual([]);
  });
});
