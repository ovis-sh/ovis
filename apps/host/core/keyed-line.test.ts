import { afterEach, describe, expect, it, mock, spyOn } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as herdr from "../herdr/client.ts";
import { inputLedger, ovisWriter } from "../terminal/input-ledger.ts";
import { createSubmitText } from "./composer.ts";
import { queueBoxEnds } from "./native-queue.ts";
import { WindowsCodex } from "./windows-codex.fake.ts";

afterEach(() => mock.restore());

const recorded = (name: string): string => readFileSync(join(import.meta.dir, "../fixtures", name), "utf8");

const SHORT = "hello codex", LONG = "one line of some length ".repeat(16).trim();
const CARD = "  Would you like to run the following command?\n\n  $ dir\n\n› 1. Yes, proceed (y)\n  2. No (esc)\n\n  Press enter to confirm or esc to cancel";

/** `speed`: how much faster the clock of the waits runs, for the ones that go to their end. */
function setup({ platform = "win32", agent = "codex", keyMs = 1, speed = 1, draft = "", otherPc = false }: { platform?: NodeJS.Platform; agent?: string | null; keyMs?: number; speed?: number; draft?: string; otherPc?: boolean } = {}) {
  const real = Object.getOwnPropertyDescriptor(process, "platform")!;
  Object.defineProperty(process, "platform", { configurable: true, value: platform });
  const clock = performance.now.bind(performance), start = clock();
  spyOn(performance, "now").mockImplementation(() => start + (clock() - start) * speed);
  const codex = new WindowsCodex(keyMs, clock);
  codex.text = draft;
  const pane = { pane_id: "w:p1", terminal_id: "t", agent, agent_status: agent ? "idle" : "unknown", cwd: "/tmp" };
  const reads = { count: 0, fail: false }, writes: string[] = [];
  const hooks: { read?: () => void; pasted?: () => void } = {};
  spyOn(herdr, "paneGet").mockImplementation(async () => pane as Awaited<ReturnType<typeof herdr.paneGet>>);
  spyOn(herdr, "paneProcessInfo").mockImplementation(async () => ({ pane_id: "w:p1", shell_pid: 41000, foreground_processes: agent ? [{ pid: 41001, name: agent, argv: [agent] }] : [{ pid: 41000, name: "pwsh", argv: ["pwsh"] }], ...(otherPc ? { other_machine: true } : {}) }) as Awaited<ReturnType<typeof herdr.paneProcessInfo>>);
  spyOn(herdr, "paneRead").mockImplementation(async () => {
    reads.count++;
    if (reads.fail) throw new herdr.HerdrError("timeout", "herdr pane.read timed out");
    const text = codex.screen();
    hooks.read?.();
    return { text } as Awaited<ReturnType<typeof herdr.paneRead>>;
  });
  const mayWrite = async (guard?: () => boolean, confirm?: () => Promise<boolean>) => {
    if ((confirm && !await confirm()) || (guard && !guard())) throw new herdr.HerdrError("cancelled", "the write was called off");
  };
  spyOn(herdr, "paneSendText").mockImplementation(async (_pane, text, _socket, guard, confirm) => {
    await mayWrite(guard, confirm);
    writes.push("text");
    codex.paste(text);
    hooks.pasted?.();
  });
  spyOn(herdr, "paneSendKeys").mockImplementation(async (_pane, keys, _socket, guard, confirm) => {
    await mayWrite(guard, confirm);
    for (const key of keys) codex.key(key);
  });
  // the runtime's own way for a long line: its paste, a fixed pause and its Enter (300 ms on Herdr 1)
  spyOn(herdr, "agentPrompt").mockImplementation(async (_pane, text, _socket, guard) => {
    await mayWrite(guard);
    writes.push("prompt");
    codex.paste(text);
    codex.key("Enter", clock() + 300);
  });
  const submit = createSubmitText({
    options: { submitDelayMs: 120 }, lastTyped: new Map(), attachments: new Map(), terminalAttach: async () => true,
    SUBMIT_DEADLINE_MS: 20_000, TYPED_SETTLE_MS: 0, DRAFT_CLEAR_WAIT_MS: 0, DRAFT_CLEAR_POLL_MS: 0, SUBMIT_DELAY_MS: 120,
  });
  const type = (text: string, authorize?: () => void) => submit("w:p1", text, text.replaceAll("\n", "\r"), Date.now(), true, authorize).then(() => "ok", (error: { code?: string }) => error.code);
  return { codex, reads, writes, hooks, type, [Symbol.dispose]: () => Object.defineProperty(process, "platform", real) };
}

describe("a line of the terminal's own input line, to Codex on Windows", () => {
  it.each([["a short line", SHORT, ""], ["a long line", LONG, ""], ["a short line behind a draft", SHORT, "a draft, "], ["a long line behind a draft", LONG, "a draft, "], ["a line the draft already ends with", "again", "again"], ["a shell command", "!dir", ""]])(
    "gets its one Enter once the box ends with it (%s)", async (_, line, draft) => {
      using rig = setup({ keyMs: 4, draft });
      expect(await rig.type(line)).toBe("ok");
      expect(rig.codex.sent).toEqual([draft + line]);
      expect(rig.codex.keys).toEqual(["Enter"]);
      // no way of the runtime's own, which presses its Enter after a fixed pause
      expect(rig.writes).toEqual(["text"]);
    });

  it("gets no Enter while the box ends with something else, and stays there with what stood before it", async () => {
    using rig = setup({ speed: 60, draft: "a draft, " });
    rig.codex.typed = " and a word somebody typed in Codex itself";
    expect(await rig.type(SHORT)).toBe("pasted_not_sent");
    expect(rig.codex.keys).toEqual([]);
    expect(rig.codex.text).toBe(`a draft, ${SHORT}`);
  });

  it.each([["alone", ""], ["with more typed after it", " and more"]])("is not called sent while the box still holds it after the one Enter (%s)", async (_, more) => {
    using rig = setup({ speed: 8, draft: "a draft, " });
    rig.codex.swallows = true;
    const press = rig.codex.key.bind(rig.codex);
    rig.codex.key = (name) => { press(name); rig.codex.typed = more; };
    expect(await rig.type(SHORT)).toBe("pasted_not_sent");
    expect(rig.codex.keys).toEqual(["Enter"]);
  });

  it("is not called sent while the box still holds it with more behind it, also where the hint of the empty box was a new one", async () => {
    using rig = setup({ speed: 8 });
    rig.codex.hint = "Explain this codebase";
    rig.codex.swallows = true;
    const press = rig.codex.key.bind(rig.codex);
    rig.codex.key = (name) => { press(name); rig.codex.typed = " and more"; };
    expect(await rig.type(SHORT)).toBe("pasted_not_sent");
    expect(rig.codex.keys).toEqual(["Enter"]);
  });

  it("is sent when a question of Codex that has its word comes up in the place of the box after the Enter", async () => {
    using rig = setup({ speed: 8 });
    const press = rig.codex.key.bind(rig.codex);
    rig.codex.key = (name) => { press(name); rig.codex.over = CARD; };
    expect(await rig.type("proceed")).toBe("ok");
    expect(rig.codex.sent).toEqual(["proceed"]);
  });

  it("gets no Enter when somebody writes into the pane right behind it, before the first look", async () => {
    using rig = setup();
    rig.hooks.pasted = () => { setTimeout(() => inputLedger.record("w:p1", ovisWriter("http")), 20); };
    expect(await rig.type(SHORT)).toBe("pasted_not_sent");
    expect(rig.codex.keys).toEqual([]);
  });

  it("ends its wait at once for a sender that lost its access, and answers why", async () => {
    using rig = setup();
    rig.codex.typed = " and a word somebody typed in Codex itself";
    const authorize = () => { if (rig.codex.text !== "") throw new herdr.HerdrError("device_revoked", "this device's access was revoked"); };
    const at = Date.now();
    expect(await rig.type(SHORT, authorize)).toBe("device_revoked");
    expect(Date.now() - at).toBeLessThan(2_000);
    expect(rig.codex.keys).toEqual([]);
  });

  it("goes as before to a Codex on another PC", async () => {
    using rig = setup({ otherPc: true });
    expect(await rig.type(SHORT)).toBe("ok");
    expect(rig.codex.keys).toEqual(["Enter"]);
    expect(rig.reads.count).toBe(0);
  });

  it("gets no Enter when a card comes up over the box after it", async () => {
    using rig = setup();
    let shown = 0;
    // the first look that has the line ends the wait; the one right before the key has to see the card
    rig.hooks.read = () => { if (rig.codex.screen().includes(SHORT) && ++shown === 1) rig.codex.over = CARD; };
    expect(await rig.type(SHORT)).toBe("pasted_not_sent");
    expect(rig.codex.keys).toEqual([]);
  });

  it("is unconfirmed when the box cannot be read after the Enter", async () => {
    using rig = setup({ speed: 8 });
    const press = rig.codex.key.bind(rig.codex);
    rig.codex.key = (name) => { press(name); rig.reads.fail = true; };
    expect(await rig.type(SHORT)).toBe("timeout");
    expect(rig.codex.keys).toEqual(["Enter"]);
  });

  it("gets no Enter from a sender that lost its access during the wait, and answers why", async () => {
    using rig = setup();
    const authorize = () => { if (rig.codex.text !== "") throw new herdr.HerdrError("device_revoked", "this device's access was revoked"); };
    expect(await rig.type(SHORT, authorize)).toBe("device_revoked");
    expect(rig.codex.keys).toEqual([]);
  });

  // the box is what it waits for: none of these has one, and their Enter comes after the fixed pause as it always did
  it.each([
    ["an answer to a question on Codex's screen", "1", CARD, "codex", 1],
    ["a line while a Side Chat is open, in front", SHORT, recorded("codex-btw-side-no-id-0.179.0.txt"), "codex", 1],
    ["a line while a Side Chat is open, behind", SHORT, recorded("codex-btw-main-no-id-0.179.0.txt"), "codex", 1],
    ["a line to a shell", SHORT, "PS C:\\work> ", null, 0],
    ["an Enter alone", "", null, "codex", 0],
  ] as const)("goes as before when it is %s", async (_, line, over, agent, reads) => {
    using rig = setup({ agent });
    rig.codex.over = over;
    const at = Date.now();
    expect(await rig.type(line)).toBe("ok");
    expect(Date.now() - at).toBeLessThan(1_000);
    expect(rig.codex.keys).toEqual(["Enter"]);
    expect(rig.reads.count).toBe(reads);
  });

  it.each(["linux", "darwin"] as const)("costs nothing on %s: no look at the pane, and a long line goes to the agent as its prompt", async (platform) => {
    using rig = setup({ platform });
    expect([await rig.type(SHORT), await rig.type(LONG)]).toEqual(["ok", "ok"]);
    expect(rig.writes).toEqual(["text", "prompt"]);
    expect(rig.reads.count).toBe(0);
    expect(herdr.paneGet).not.toHaveBeenCalled();
  });
});

describe("queueBoxEnds, on what Codex 0.179.0 drew on Windows", () => {
  const rule = "─".repeat(119), sign = "[Pasted Content 1200 chars]", line = "x".repeat(1200);
  const herdrCore = (box: string) => `• ok\n\n\n› ${box}\n\n  stub default · C:\\work · hello there\n${" ".repeat(74)}⚠ 2 warnings · f2 to view`;
  const herdr = (box: string) => `• ok\n\n${rule}\n› ${box}\n${rule}\n  stub default · C:\\work · hello there\n${" ".repeat(93)}⚠ 2 warnings · f2 to view`;
  it.each([["herdr-core", herdrCore], ["Herdr 1", herdr]] as const)("tells a line behind a draft, twice the same length, and in front of a text (%s)", (_, drawn) => {
    const ends = (before: string, after: string, sent = line) => queueBoxEnds("codex", drawn(before), drawn(after), sent);
    expect(ends("a draft,", `a draft, ${sign}`)).toBe("ours");
    expect(ends(`a draft, ${sign}`, `a draft, ${sign}${sign} #2`)).toBe("ours");
    // not drawn yet
    expect(ends(`a draft, ${sign}`, `a draft, ${sign}`)).toBe("other");
    expect(ends("a draft,", "a draft, [Pasted Content 1300 chars]")).toBe("other");
    // Codex puts an unknown command back into the box with the cursor in front of it
    expect(ends("/foo", "two rows/foo", "two rows")).toBe("more");
    expect(ends("a draft,", "a draft, hello and more", "hello")).toBe("more");
    expect(ends("a draft,", `a draft, ${sign} and more`)).toBe("more");
    expect(ends("Ask Codex to do anything", "[Image #1] and more", "C:\\work\\photo.png")).toBe("more");
    expect(ends("Explain this codebase", "hello codex and more", "hello codex")).toBe("more");
    // once it went, the status line under the box may still end with it
    expect(ends("Ask Codex to do anything", "Ask Codex to do anything", "hello there")).toBe("other");
  });

  describe("of a box taller than its room", () => {
    const boxes = recorded("codex-boxes-windows-80.txt"), at = boxes.indexOf("## rows60\n");
    const tall = boxes.slice(at, boxes.indexOf("\n## rows60, sent")), end = tall.lastIndexOf("row 60") + "row 60".length;
    const typed = (more: string) => tall.slice(0, end) + more + tall.slice(end);
    const rows = Array.from({ length: 60 }, (_, i) => `row ${i + 1}`).join("\n");

    it("sees no line in a draft that did not change, though it ends with the same words", () => {
      expect(queueBoxEnds("codex", tall, tall, "row 60")).toBe("other");
      expect(queueBoxEnds("codex", tall, typed("row 60"), "row 60")).toBe("ours");
      expect(queueBoxEnds("codex", typed("\n  [Pasted Content 1200 chars]"), typed("\n  [Pasted Content 1200 chars]"), line)).toBe("other");
    });

    it("tells the line that is still there with more behind it", () => {
      expect(queueBoxEnds("codex", herdrCore("Ask Codex to do anything"), tall, rows)).toBe("ours");
      expect(queueBoxEnds("codex", herdrCore("Ask Codex to do anything"), typed(" and more"), rows)).toBe("more");
    });
  });
});
