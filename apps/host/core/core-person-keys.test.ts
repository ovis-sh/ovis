import { afterEach, expect, it, mock, spyOn } from "bun:test";
import * as client from "../herdr/client.ts";
import { type Client, connectionData } from "./connections.ts";
import { createInputLane } from "./input.ts";
import { KEY_SETTLE_MS, TYPED_SETTLE_MS } from "../index.ts";
import { CoreAttachSession } from "../herdr-core/attach-session.ts";
import { HcConnection } from "../../../packages/hc/connection.ts";
import { FakeHcCore } from "../../../packages/hc/core.fake.ts";

afterEach(() => mock.restore());

/**
 * A person's named keys (the key bar's, a sticky Ctrl or Alt chord) on herdr-core, through a real attach on the fake
 * hc. hc's `terminal.keys` holds a key until nobody has typed for HC_QUIET_MS (3 s): the person's own key waited
 * behind their own typing (#6311). The fake does not model that hold, so this checks the path and the bytes: typed
 * through the person's attach in the program's current modes, never through `pane.send_keys`.
 */
async function attachedLane() {
  const core = new FakeHcCore();
  const terminal = core.spawn({ argv: ["sh"] }).address;
  const program = core.program(terminal);
  let received = "";
  let reached: { want: string; done: () => void } | null = null;
  program.onInput = (bytes) => {
    received += Buffer.from(bytes).toString("latin1");
    if (reached && received.endsWith(reached.want)) reached.done();
  };
  let heard = "";
  let heardWait: { want: string; done: () => void } | null = null;
  const painted = Promise.withResolvers<void>();
  const session = new CoreAttachSession({
    hc: new HcConnection(() => core.transport()), terminal, cols: 80, rows: 24,
    onData: (data) => { heard += data; if (heardWait && heard.includes(heardWait.want)) heardWait.done(); },
    onPaintEnd: () => painted.resolve(), onExit: () => {},
  });
  await painted.promise;
  const sentKeys: string[][] = [];
  spyOn(client, "paneSendKeys").mockImplementation(async (_pane, keys) => { sentKeys.push(keys); });
  spyOn(client, "paneSendText").mockImplementation(async () => { throw new Error("no text goes through herdr here"); });
  const socket: Client = { data: connectionData({ deviceId: undefined, readOnly: false }), readyState: WebSocket.OPEN, send: () => 1, getBufferedAmount: () => 0, close: () => {} };
  const facts = { attached: true, origin: true, sameAttachment: true, samePty: true, sameClaim: true, claimed: true, member: true, ready: true, held: false, currentHeld: false, mirror: false, cols: 80 };
  const sighting = { origin: "attach", pty: session, claim: "claim", facts: () => facts, write: (data: string, automatic?: boolean) => session.write(data, automatic) };
  const { inputFrames } = createInputLane({
    TYPED_SETTLE_MS, KEY_SETTLE_MS, clients: new Set([socket]), sight: () => sighting, poke: () => {},
    terminalAttach: async () => false, terminalAttachKnown: () => true, mayType: () => true, authorizeSocket: () => {},
  });
  return {
    session, sentKeys,
    received: () => received,
    type: (text: string) => inputFrames.input(socket, { type: "input", pane_id: "w:p1", text }),
    keys: (keys: string[]) => inputFrames.keys(socket, { type: "keys", pane_id: "w:p1", keys }),
    /** the program prints `text`, and the attach has heard it */
    prints: (text: string) => {
      const { promise, resolve } = Promise.withResolvers<void>();
      heardWait = { want: text, done: resolve };
      if (heard.includes(text)) resolve();
      program.output(text);
      return promise;
    },
    /** the program has read input ending in `bytes` */
    reads: (bytes: string) => {
      const { promise, resolve } = Promise.withResolvers<void>();
      reached = { want: bytes, done: resolve };
      if (received.endsWith(bytes)) resolve();
      return promise;
    },
  };
}

const MODES = [
  { mode: "legacy", program: "", bytes: ["\x1b", "\x03", "\x1b[A"] },
  { mode: "DECCKM", program: "\x1b[?1h", bytes: ["\x1b", "\x03", "\x1bOA"] },
  { mode: "kitty", program: "\x1b[>1u", bytes: ["\x1b[27u", "\x1b[99;5u", "\x1b[A"] },
] as const;

for (const { mode, program, bytes } of MODES) {
  it(`types a person's Esc, Ctrl+C and Up right after their typing through their attach in ${mode} mode, never through hc's held keys`, async () => {
    const lane = await attachedLane();
    if (program) await lane.prints(`${program}$ `);
    lane.type("abc");
    await lane.keys(["Escape"]);
    await lane.keys(["ctrl+c"]);
    await lane.keys(["up"]);
    expect(lane.sentKeys).toEqual([]);
    await lane.reads(bytes.join(""));
    expect(lane.received()).toBe(`abc${bytes.join("")}`);
    lane.session.kill();
  });
}

it("leaves a key to hc's terminal.keys while the attach is paused, when hc may hold output that changed the program's modes", async () => {
  const lane = await attachedLane();
  lane.type("abc");
  await lane.reads("abc");
  lane.session.pause();
  await lane.keys(["ctrl+c"]);
  expect(lane.sentKeys).toEqual([["ctrl+c"]]);
  lane.session.resume();
  await lane.keys(["ctrl+c"]);
  expect(lane.sentKeys).toEqual([["ctrl+c"]]);
  await lane.reads("\x03");
  expect(lane.received()).toBe("abc\x03");
  lane.session.kill();
});

it("leaves a key Ovis cannot type in the program's modes to hc, in its turn after the typing before it", async () => {
  const lane = await attachedLane();
  await lane.prints("\x1b[>15u$ ");
  lane.type("abc");
  await lane.keys(["ctrl+c"]);
  expect(lane.sentKeys).toEqual([["ctrl+c"]]);
  expect(lane.received()).toBe("abc");
  lane.session.kill();
});
