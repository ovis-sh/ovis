import { afterEach, beforeEach, expect, it, spyOn } from "bun:test";
import type { TerminalWord } from "../../protocol/v1.ts";
import { TerminalConnection } from "./connection.ts";

/** What was typed into the terminal, whether an agent runs there, which question the list of its PC tells of (undefined: that is not here), and whether the screen asks for a password. */
let typed: string, agent: boolean, question: string | null | undefined, hides: boolean;
/** The line to the PC: whether one gets through, and what waits on a slow one. */
let up: boolean, slow: (() => void)[] | null, sockets: Socket[], line: TerminalConnection;
/** How much was typed before this viewer came. */
let from: number;

/** The connection of the browser, with the PC behind it. */
class Socket {
  static readonly OPEN = 1;
  readyState = 1;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;
  constructor(url: string) {
    sockets.push(this);
    setTimeout(() => {
      if (!up) return this.cut();
      const known = new URL(url).searchParams.has("mark");
      if (!known) from = typed.length;
      this.#says({ type: "here", mark: "one", typed: known ? typed.length - from : null, goes_on: false, types: true });
      this.#says({ type: "screen", columns: 80, rows: 24, yours: false });
      this.prints("$ ");
      this.#says({ type: "shown" });
    });
  }
  #says(word: TerminalWord): void { this.onmessage?.({ data: JSON.stringify(word) }); }
  prints(text: string): void { this.onmessage?.({ data: new TextEncoder().encode(text).buffer }); }
  send(said: string | Uint8Array): void {
    const comes = (): void => {
      if (typeof said !== "string") typed += new TextDecoder().decode(said);
      if (typeof said !== "string" || said.includes("there")) this.#says({ type: "typed", bytes: typed.length - from });
    };
    if (slow) slow.push(comes); else queueMicrotask(comes);
  }
  close(): void { this.onmessage = null; }
  cut(): void { this.close(); this.onclose?.(); }
}

const real = Date.now.bind(Date), clock = spyOn(Date, "now"), before = { window: globalThis.window, document: globalThis.document, location: globalThis.location, WebSocket: globalThis.WebSocket };
/** Time that has gone by, though nobody waits for it here. */
let ahead = 0;
beforeEach(async () => {
  [typed, agent, question, hides, up, slow, sockets] = ["", true, null, false, true, null, []];
  clock.mockImplementation(() => real() + ahead);
  Object.assign(globalThis, { window: new EventTarget(), document: Object.assign(new EventTarget(), { hidden: false, hasFocus: () => true }), location: { origin: "http://desk.test" }, WebSocket: Socket });
  opens();
  await there();
});
afterEach(() => { line.close(); clock.mockReset(); Object.assign(globalThis, before); });

const opens = (left?: number): void => { line = new TerminalConnection("/v1/panes/p/terminal", { show: async () => {}, print: async () => {}, resized() {} }, { columns: 80, rows: 24 }, 0, "alone", { hasAgent: () => agent, hides: () => hides, question: () => question }, left); };
const there = async (): Promise<void> => { while (line.line().state !== "live" || !line.line().caught) await Bun.sleep(1); };
/** Each of these is a key, but `whole` ones are a line that is sent. */
const press = (keys: readonly string[], { secret = false, whole = false } = {}): void => { for (const key of keys) line.type(new TextEncoder().encode(key), secret, whole); };
/** The line is gone for so long, and this is pressed as it goes. */
const gap = async (ms: number, ...keys: string[]): Promise<void> => {
  up = false;
  sockets.at(-1)!.cut();
  press(keys);
  ahead += ms;
  up = true;
  window.dispatchEvent(new Event("online"));
  await there();
};
/** What is typed there, and what is left to the person. */
const is = async (there: string, here: string | null = null): Promise<void> => { await Bun.sleep(0); expect([typed, line.line().held]).toEqual([there, here]); };

it("types what was pressed before the first screen as it is, and leaves an Enter of a gap to the person, with all that came after it", async () => {
  line.close();
  opens();
  press(["l", "s", "\r"]);
  expect(line.line().held).toBe("ls⏎");
  await there();
  await is("ls\r");
  await gap(2_000, "rm x", "\r", "ls");
  await is("ls\rrm x", "⏎ls");
  line.settle(true);
  await is("ls\rrm x\rls");
});

it("takes an Enter that is pressed again, or what is written on, for the one that waits, once that was seen", async () => {
  await gap(2_000, "ls", "\r");
  press(["\r"]);
  await is("ls", "⏎⏎");
  // pressed again and again
  for (let times = 0; times < 3; times += 1) { ahead += 600; press(["\r"]); }
  await is("ls\r\r");
  await gap(2_000, "cd", "\r");
  ahead += 1_500;
  press([" a"]);
  await is("ls\r\rcd a");
  // not a line that is sent, nor what goes on after one more line of a message
  await gap(2_000, "make", "\r");
  ahead += 1_500;
  press(["pwd"], { whole: true });
  press(["\r"]);
  await is("ls\r\rcd amake", "⏎pwd⏎");
  for (const [key, shown] of [["\x1b\r", "⇧⏎"], ["\n", "^J"]] as const) {
    line.settle(false);
    await gap(2_000, key);
    ahead += 1_500;
    press(["two"]);
    await is("ls\r\rcd amake", `${shown}two`);
  }
});

it("answers no question with a key that was pressed before it was seen, and the one that was there with it", async () => {
  question = "one";
  sockets.at(-1)!.prints("1. Yes 2. No");
  await gap(2_000, "1");
  await is("1");
  sockets.at(-1)!.prints("1. Yes 2. No");
  setTimeout(() => { question = "two"; }, 50);
  question = undefined;
  await gap(2_000, "1");
  // the list of the PC may come later than the screen
  await is("1");
  while (line.line().held === null) await Bun.sleep(10);
  await is("1", "1");
  line.settle(false);
  // nor on a picture that was left a moment ago
  line.close();
  opens(Date.now() - 3_000);
  press(["\r"]);
  await there();
  await is("1", "⏎");
});

it("leaves to the person what is long ago, and an answer that no screen shows", async () => {
  // whatever the list of the PC has to say of it, which may come later
  question = undefined;
  await gap(12_000, "ls");
  await is("", "ls");
  question = null;
  line.settle(false);
  up = false;
  sockets.at(-1)!.cut();
  press(["pw"], { secret: true });
  up = true;
  window.dispatchEvent(new Event("online"));
  await there();
  await is("", "••");
  line.settle(false);
  // and what was meant for the line where a password is asked by now
  hides = true;
  await gap(2_000, "ls");
  await is("", "ls");
});

it("stops a program at once, and once, and with it what was typed ahead in a shell, but not what is written to an agent", async () => {
  await gap(12_000, "ls");
  press(["\x03", "\x1b"]);
  await is("\x03\x1b", "ls");
  // and an answer that no screen shows is for what asks for it now
  press(["pw"], { secret: true });
  await is("\x03\x1bpw", "ls");
  line.settle(false);
  agent = false;
  await gap(2_000, "rm x", "\r", "\x03", "\x03", "pw");
  // it may be a password that stands behind an Enter
  await is("\x03\x1bpwrm x", "⏎••••");
  press(["\x03"]);
  await is("\x03\x1bpwrm x\x03");
  // pressed again on a line that is dead, though nobody knows it yet, both would come at once
  slow = [];
  press(["\x03", "\x03"]);
  slow = null;
  await gap(2_000);
  await is("\x03\x1bpwrm x\x03\x03");
});

it("asks a PC that was quiet for long before anything goes to it: what was typed on the screen of now goes in whole", async () => {
  const quiet = async (keys: string[], meanwhile = "", secret = false): Promise<void> => {
    slow = [];
    ahead += 11_000;
    press(keys, { secret });
    await is(typed);
    if (meanwhile) sockets.at(-1)!.prints(meanwhile);
    const waited = slow;
    slow = null;
    for (const comes of waited) comes();
    await there();
  };
  await quiet(["ls", "\r"]);
  await is("ls\r");
  await quiet(["pw"], "", true);
  await is("ls\rpw");
  await quiet(["y", "\r"], "Overwrite? [Y/n] ");
  await is("ls\rpwy", "⏎");
  line.settle(false);
  question = "one";
  await quiet(["1"], "1. Yes 2. No");
  await is("ls\rpwy", "1");
  // the same where it is said that it is to be typed
  await gap(2_000);
  question = "two";
  slow = [];
  ahead += 11_000;
  line.settle(true);
  sockets.at(-1)!.prints("1. Yes 2. No");
  const waited = slow;
  slow = null;
  for (const comes of waited) comes();
  await there();
  await is("ls\rpwy", "1");
});

it("gives what is not typed as a text to write on, in a shell only up to an Enter", async () => {
  up = false;
  sockets.at(-1)!.cut();
  press(["one", "\r", "tow", "\x7f", "\x7f", "wo"]);
  expect(line.close()).toBe("one\ntwo");
  up = true;
  opens();
  agent = false;
  press(["sudo make", "\r", "pw"]);
  expect(line.close()).toBe("sudo make");
});
