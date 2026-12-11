import { expect, it } from "bun:test";
import { MirrorSession } from "./mirror.ts";
import { InputLedger, ovisWriter, type ReadMark, typingOf } from "./input-ledger.ts";

// finding 5: the screen a pane.read returns may hold a write made while the read was on its way
it("stamps a screen unknown when the ledger moved between asking for it and getting it", async () => {
  const ledger = new InputLedger();
  ledger.record("p", typingOf("c"));
  const asked = Promise.withResolvers<void>();
  const screen = Promise.withResolvers<string>();
  const sent = Promise.withResolvers<ReadMark>();
  const mirror = new MirrorSession({
    read: () => { asked.resolve(); return screen.promise; },
    write: async () => {},
    mark: () => ledger.read("p"),
    onData: (_frame, read) => sent.resolve(read),
    onExit: () => {},
    cols: 10, rows: 2, activeMs: 60_000, idleMs: 60_000,
  });
  try {
    await asked.promise;
    ledger.record("p", ovisWriter("http"));
    screen.resolve("typed by another");
    expect(ledger.stamp("p", 1, await sent.promise, "c")).toEqual({ through: 2, foreign: true, unknown: true });
  } finally { mirror.kill(); }
});
