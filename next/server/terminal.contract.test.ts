import { expect, it } from "bun:test";
import { ask } from "./ask.ts";
import { LIVE, until } from "./live.fixture.ts";

/** Reads a paste and keys, asks for cursor keys in their other form as full-screen programs do, and shows what came. */
const PROGRAM = ["sh", "-c", "i=0; while [ $i -lt 90 ]; do echo old $i; i=$((i+1)); done; printf '\\033[?1h\\033[?2004h\\033[2J\\033[Hready \\033[2mgrey\\033[0m\\n'; stty raw -echo; exec cat -v"];

// herdr-core is there with OVIS_TEST_HC_BIN
for (const { name, here, start } of LIVE) {
  it.skipIf(!here)(`${name}: reads the screen with its colours, and types a paste and keys as the program reads them`, async () => {
    await using live = await start();
    const { runtime, root, socket } = live;
    const pane = await live.open(root, PROGRAM);
    const shown = await until(() => runtime.screen(pane), (screen) => screen.includes("grey") && !screen.includes("printf"));
    expect(shown).toMatch(/^ready (?:\x1b\[[\d;]*m)*\x1b\[2mgrey/);

    await runtime.type(pane, { text: "one\ntwo\x1b[201~\x03" });
    for (const key of ["down", "space", "s", "esc", "enter"]) await runtime.type(pane, { key });
    const typed = "^[[200~one^Mtwo[201~^[[201~^[OB s^[^M";
    await until(() => runtime.screen(pane), (screen) => screen.includes(typed));

    if (runtime.kind === "herdr") {
      await ask(socket, "pane.scroll", { pane_id: pane, offset_from_bottom: 20 });
      expect(Bun.stripANSI(await runtime.screen(pane))).toContain(typed);
    }
    expect(await runtime.history(pane, 200)).toContain(typed);
    const running = await until(() => runtime.running(pane), ({ processes }) => processes[0]?.argv[0] === "cat");
    expect(running).toEqual({ folder: root, session: null, processes: [{ pid: expect.any(Number), argv: ["cat", "-v"] }] });
  }, 60_000);
}
