import { expect, it } from "bun:test";
import { ask } from "./ask.ts";
import { LIVE, until } from "./live.fixture.ts";

/** Prints 90 lines and, in these modes, `ready`; then shows every byte it is typed. */
const program = (modes: string): string[] =>
  ["sh", "-c", `stty raw -echo; i=0; while [ $i -lt 90 ]; do printf 'old %s\\r\\n' $i; i=$((i+1)); done; printf '${modes}\\033[?2004h\\033[2J\\033[Hready \\033[2mgrey\\033[0m\\r\\n'; exec cat -v`];
const ready = (screen: string): boolean => screen.startsWith("ready ") && screen.includes("grey");

// herdr-core is there with OVIS_TEST_HC_BIN
for (const { name, here, start } of LIVE) {
  it.skipIf(!here)(`${name}: reads the screen with its colours, and types a paste and keys as the program reads them`, async () => {
    await using live = await start();
    const { runtime, root, socket } = live;
    const pane = await live.open(root, program("\\033[?1h"));
    const shown = await until(() => runtime.screen(pane), ready);
    expect(shown.replaceAll("\x1b[0m", "")).toStartWith("ready \x1b[2mgrey");

    await runtime.type(pane, { text: "one\ntwo\x1b[201~\x03" });
    for (const key of ["down", "space", "s", "esc", "enter"]) await runtime.type(pane, { key });
    const typed = "^[[200~one^Mtwo[201~^[[201~^[OB s^[^M";
    await until(() => runtime.screen(pane), (screen) => screen.includes(typed));

    if (runtime.kind === "herdr") {
      await ask(socket, "pane.scroll", { pane_id: pane, offset_from_bottom: 20 });
      expect(Bun.stripANSI(await runtime.screen(pane))).toContain(typed);
    }
    expect(await runtime.history(pane, 200)).toContain(typed);
    expect((await runtime.history(pane, 1)).split("\n")).toHaveLength(1);
    const running = await until(() => runtime.running(pane), ({ processes }) => processes[0]?.argv[0] === "cat");
    expect(running).toEqual({ folder: root, session: null, processes: [{ pid: expect.any(Number), argv: ["cat", "-v"] }] });
  }, 60_000);

  it.skipIf(!here)(`${name}: gives a program its keys in kitty's way where it asks for that, and leaves one on the alternate screen alone`, async () => {
    await using live = await start();
    const { runtime, root, socket } = live;
    const keys = ["esc", "enter", "shift+tab", "ctrl+u", "alt+enter", "alt+up"];
    for (const [modes, typed] of [["\\033[=1;1u", "^[[27u^M^[[9;2u^[[117;5u^[[13;3u^[[1;3A"], ["\\033[?1049h\\033[?1000h\\033[?1006h", "^[^M^[[Z^U^[^M^[[1;3A"]] as const) {
      const pane = await live.open(root, program(modes));
      await until(() => runtime.screen(pane), ready);
      // where it reads a wheel, asking for more than its screen must not turn it; herdr would, for an idle agent
      if (runtime.kind === "herdr") await ask(socket, "pane.report_agent", { pane_id: pane, source: "test", agent: "claude", state: "idle" });
      if (modes.includes("1049")) expect((await runtime.history(pane, 200)).trim()).toBe("ready grey");
      for (const key of keys) await runtime.type(pane, { key });
      await until(() => runtime.screen(pane), (screen) => Bun.stripANSI(screen).trim() === `ready grey\n${typed}`);
    }
  }, 60_000);
}
