import { afterEach, expect, it, setSystemTime } from "bun:test";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AskedChat } from "../wire/read-file.ts";
import type { Chat } from "../wire/v1.ts";
import { createNext } from "./index.ts";
import { Chats } from "./chats.ts";
import type { Runtime } from "./runtime.ts";

type Ran = Awaited<ReturnType<NonNullable<Runtime["exec"]>>>;
const told = (body: string | Buffer, { status = 200, type = "application/json", more = false, tag = undefined as string | undefined } = {}): Ran =>
  ({ code: 0, out: Buffer.concat([Buffer.from(`${JSON.stringify({ status, headers: { "content-type": type, etag: tag }, more })}\n`), Buffer.from(body)]), cut: false });
const failed = (code: number): Ran => ({ code, out: Buffer.alloc(0), cut: false });
const page = (conversation: string, more: Partial<Chat> = {}): Chat => ({ from: "record", conversation, entries: [{ type: "text", id: "e1", at: null, text: "It works again." }], before: null, after: "9", fresh: true, ...more } as Chat);

afterEach(() => { setSystemTime(); });

/** A terminal of the machine `lab`, whose Ovis answers what `answer` says. */
function lab(answer: (asked: AskedChat, word: string) => Ran | Promise<Ran>, shows = () => "$ codex\nIt works again.") {
  const asked: AskedChat[] = [], started: string[][] = [];
  const runtime = {
    kind: "herdr-core", elsewhere: "lab", history: async () => shows(), state: async () => ({ agent: "codex", status: "idle", mark: "1", since: 1 }),
    running: async () => ({ folder: "/srv", processes: [], session: null }),
    exec: async (argv: string[], input: string) => { const one = JSON.parse(input) as AskedChat; asked.push(one); started.push(argv); return await answer(one, argv.at(-2)!); },
  } as unknown as Runtime;
  return { runtime, asked, started, chats: new Chats(runtime) };
}

it("shows what the Ovis of that machine reads, and keeps nothing of it on this PC", async () => {
  const words: string[] = [], { runtime, asked } = lab((_, word) => { words.push(word); return told(JSON.stringify(page("c1", { program: "codex" } as Partial<Chat>))); });
  const folder = mkdtempSync(join(tmpdir(), "chats-there-"));
  try {
    const next = createNext(runtime, folder), before = readdirSync(folder, { recursive: true });
    const answer = await next.fetch(new Request("http://ovis/v1/panes/t1/chat?conversation=c1&after=4"));
    expect(await answer!.json()).toEqual({ ...page("c1"), there: true });
    expect([words, asked.map(({ pane, skip }) => [pane, skip]), Object.fromEntries(new URLSearchParams(asked[0]!.query))]).toEqual([["read-chat"], [["t1", 0]], { conversation: "c1", after: "4" }]);
    expect(readdirSync(folder, { recursive: true })).toEqual(before);
    await next.stop();
  } finally { rmSync(folder, { recursive: true, force: true }); }
});

it("shows the terminal where no Ovis there can read it, and does not ask that again at once", async () => {
  for (const none of [failed(127), failed(1), failed(2), { code: 0, out: Buffer.from('{"off":true}\n'), cut: false }]) {
    const { chats, asked } = lab(() => none);
    expect([(await chats.read("t1")).from, (await chats.read("t1")).from, asked.length]).toEqual(["screen", "screen", 1]);
  }
  // it answers, and knows no more than the terminal shows, or not that terminal
  for (const no of [told(JSON.stringify(page("x", { from: "screen", conversation: null } as Partial<Chat>))), told("{}", { status: 404 })]) expect((await lab(() => no).chats.read("t1")).from).toBe("screen");
});

it("leaves what somebody reads as it is while the line fails", async () => {
  let up = true;
  const beside: Partial<Chat> = { waits: true, queue: ["and then this"], later: 1_798_444_800_000 };
  const { chats } = lab(() => up ? told(JSON.stringify(page("c1", { ...beside, now: true }))) : failed(3));
  // "Send now" goes by what is read on that machine alone, so it is not offered here
  expect(await chats.read("t1")).toEqual(page("c1", beside));
  up = false;
  expect(await chats.read("t1", { conversation: "c1", after: "9" })).toEqual({ from: "record", conversation: "c1", entries: [], before: null, after: "9", fresh: false, ...beside } as Chat);
});

it("fails for a page before that cannot be read, and shows no terminal in its place", async () => {
  for (const [no, stays] of [[failed(3), "c1"], [told("{}", { status: 404 }), "c1"], [failed(127), null], [{ code: 0, out: Buffer.from('{"off":true}\n'), cut: false }, null]] as const) {
    let up = true;
    const { chats } = lab(() => up ? told(JSON.stringify(page("c1", { before: "older" }))) : no);
    await chats.read("t1");
    up = false;
    await expect(chats.read("t1", { conversation: "c1", before: "older" })).rejects.toThrow("did not read it");
    expect((await chats.read("t1", { conversation: "c1", after: "9" })).conversation).toBe(stays);
  }
});

it("goes by what was asked last, though an earlier answer comes after it", async () => {
  for (const late of [told(JSON.stringify(page("c1", { queue: ["old"] }))), told("{}", { status: 404 })]) {
    const first = Promise.withResolvers<Ran>();
    let times = 0;
    const { chats } = lab(() => { times += 1; return times === 1 ? first.promise : times === 2 ? told(JSON.stringify(page("c1", { queue: ["new"] }))) : failed(3); });
    const slow = chats.read("t1", { conversation: "c1", after: "1" });
    await chats.read("t1", { conversation: "c1", after: "2" });
    first.resolve(late);
    await slow;
    expect((await chats.read("t1", { conversation: "c1", after: "9" })).queue).toEqual(["new"]);
  }
});

it("tries again after a read that failed, though one that was asked for before it comes through later", async () => {
  const start = Date.now(), late = Promise.withResolvers<Ran>();
  setSystemTime(start);
  let answer: () => Ran | Promise<Ran> = () => told(JSON.stringify(page("c1")));
  const { chats } = lab(() => answer()), mark = async (): Promise<string | undefined> => (await chats.marks(["t1"])).get("t1");
  await chats.read("t1");
  answer = () => late.promise;
  const older = chats.read("t1", { conversation: "c1", after: "1" });
  await Bun.sleep(1);
  answer = () => told("{}", { status: 404 });
  await chats.read("t1", { conversation: "c1", after: "9" });
  late.resolve(told(JSON.stringify(page("c1"))));
  await older;
  await mark();
  setSystemTime(start + 3_000);
  const rest = await mark();
  setSystemTime(start + 31_000);
  expect(await mark()).not.toBe(rest);
});

it("takes no answer that is too much, also where its last part makes it so", async () => {
  const part = Buffer.alloc(8_000_000, 32), { chats, asked } = lab(({ skip }) => told(part, { more: skip < 56_000_000 + part.length, tag: "a" }));
  expect((await chats.read("t1")).from).toBe("screen");
  expect(asked.length).toBe(9);
});

it("tells of itself when a machine that could not be read is worth another try, though its terminal stands still", async () => {
  const start = Date.now();
  for (const [none, first] of [[failed(127), false], [failed(3), false], [failed(3), true], [told("{}", { status: 404 }), true]] as const) {
    let up = first, at = start;
    const { chats, asked } = lab(() => up ? told(JSON.stringify(page("c1"))) : none), after = (ms: number): void => { setSystemTime(at += ms); };
    const mark = async (): Promise<string | undefined> => (await chats.marks(["t1"])).get("t1");
    setSystemTime(at);
    // one that was read, and whose last words then could not be
    if (first) { await chats.read("t1"); await mark(); after(3_000); }
    up = false;
    await chats.read("t1", first ? { conversation: "c1", after: "9" } : {});
    const rest = await mark();
    after(29_000);
    expect(await mark()).toBe(rest);
    after(2_000);
    const again = await mark(), before = asked.length;
    expect(again).not.toBe(rest);
    // once, until somebody has tried
    after(60_000);
    expect(await mark()).toBe(again);
    up = true;
    expect([(await chats.read("t1")).from, asked.length - before]).toEqual(["record", 1]);
    const read = await mark();
    after(3_000);
    const rested = await mark();
    after(60_000);
    expect([await mark(), read === undefined]).toEqual([rested, false]);
  }
});

it("types into a terminal only while the Ovis there says for itself that it is still in this conversation", async () => {
  let now: () => Ran = () => told('{"left":false}');
  const { chats, asked, started } = lab(() => now()), left = (): Promise<boolean> => chats.hasLeft("t1", "c1", "half a line", { stopping: true });
  const answers = [await left()];
  // an older one shows the conversation, which is no word on whether it is sure
  for (const other of [() => told('{"left":true}'), () => told(JSON.stringify(page("c1"))), () => failed(3), () => told("<html>"), () => told("{}", { status: 502 })]) { now = other; answers.push(await left()); }
  expect(answers).toEqual([false, true, true, true, true, true]);
  expect(asked[0]!.left).toEqual({ conversation: "c1", said: "half a line", stopping: true });
  expect(started.flat().join(" ")).not.toContain("half a line");
  // two that ask at once get a look each
  now = () => told('{"left":false}');
  asked.length = 0;
  await Promise.all([left(), left()]);
  expect(asked.length).toBe(2);
});

it("answers another PC by its own check, not by what it shows", async () => {
  const asked: unknown[] = [], chats = { hasLeft: async (...one: unknown[]) => { asked.push(one); return true; }, read: async () => page("c1") } as unknown as Chats;
  const next = createNext({ kind: "herdr-core" } as unknown as Runtime, null, null, chats);
  expect(await (await next.fetch(new Request("http://ovis/v1/panes/t1/chat", { method: "POST", body: JSON.stringify({ conversation: "c1", said: "ab", stopping: true }) })))!.json()).toEqual({ left: true });
  expect(asked).toEqual([["t1", "c1", "ab", { program: undefined, stopping: true }]]);
});

it("puts together what comes in parts, and gives a picture only as one", async () => {
  const whole = JSON.stringify(page("c1")), { chats, asked } = lab(({ skip, n }) => n === undefined ? told(whole.slice(skip, skip + 40), { more: skip + 40 < whole.length, tag: "s1" }) : told("png", { type: n === 0 ? "image/png" : "text/html" }));
  expect(await chats.read("t1")).toEqual(page("c1"));
  expect(asked.map(({ skip }) => skip).slice(0, 3)).toEqual([0, 40, 80]);
  expect([await chats.picture("t1", "c1", "e1", 0), await chats.picture("t1", "c1", "e1", 1)]).toEqual([{ type: "image/png", data: Buffer.from("png").toString("base64") }, null]);
});

it("says what the clock of that machine does, by which its entries have their times, also while the line fails, and nothing where that is not known", async () => {
  let up = true, tells = true;
  const at = Date.UTC(2026, 11, 30), { runtime } = lab(({ skip }) => up ? { code: 0, out: Buffer.from(`${JSON.stringify({ status: 200, headers: { etag: "s1" }, more: skip === 0, ...tells && { clock: 1_000 + skip } })}\n${skip === 0 ? JSON.stringify(page("c1")).slice(0, 40) : JSON.stringify(page("c1")).slice(40)}`), cut: false } : failed(3));
  const next = createNext(runtime), clock = async (query = ""): Promise<unknown> => (await (await next.fetch(new Request(`http://ovis/v1/panes/t1/chat${query}`)))!.json() as Chat).clock;
  setSystemTime(at);
  expect(await clock()).toBe(1_040);
  up = false;
  setSystemTime(at + 5_000);
  expect(await clock("?conversation=c1&after=9")).toBe(6_040);
  [up, tells] = [true, false];
  expect(await clock()).toBeUndefined();
  up = false;
  expect(await clock("?conversation=c1&after=9")).toBeUndefined();
  await next.stop();
});

it("puts no parts of two answers together, though they would be one", async () => {
  const one = JSON.stringify(page("c1")), other = one.replace("It works again.", "It broke, again.".slice(0, 15));
  for (const tags of [["s1", "s2"], [undefined, undefined]]) {
    const { chats, asked } = lab(({ skip }) => told((skip === 0 ? one : other).slice(skip, skip === 0 ? 100 : undefined), { more: skip === 0, ...tags[skip === 0 ? 0 : 1] !== undefined && { tag: tags[skip === 0 ? 0 : 1]! } }));
    expect([(await chats.read("t1")).from, asked.length]).toEqual(["screen", 2]);
  }
});

it("tells of something new when the terminal shows it, and once more when that rests", async () => {
  let shows = "one";
  const { chats } = lab(() => told(JSON.stringify(page("c1"))), () => shows), mark = async (): Promise<string | undefined> => (await chats.marks(["t1"])).get("t1");
  await chats.read("t1");
  const first = await mark();
  shows = "two";
  const second = await mark();
  setSystemTime(Date.now() + 2_600);
  const rest = await mark();
  expect([new Set([first, second, rest]).size, await mark()]).toEqual([3, rest]);
});

it("keeps a chat that somebody still has from before a new start, where the first read of it fails", async () => {
  let no = failed(3);
  const { chats } = lab(() => no);
  for (no of [failed(3), told("{}", { status: 404 })]) await expect(chats.read("t1", { conversation: "c1", after: "9" })).rejects.toThrow("did not read it");
  // who has none yet sees the terminal, and so does everybody where no Ovis can read it
  expect((await chats.read("t1")).from).toBe("screen");
  no = failed(127);
  expect((await chats.read("t1", { conversation: "c1", after: "9" })).from).toBe("screen");
});

it("asks the Ovis there also about a chat without a name yet, and nobody where the terminal is all there is", async () => {
  const unsaid = told(JSON.stringify(page("", { conversation: null, entries: [], after: null } as Partial<Chat>))), left = told('{"left":true}'), stays = told('{"left":false}');
  let read: Ran = unsaid, says = left;
  const { chats, asked } = lab((one) => one.left ? says : read), hasLeft = (): Promise<boolean> => chats.hasLeft("t1", null, "half a line");
  expect(await chats.read("t1")).toMatchObject({ from: "record", conversation: null });
  expect(await hasLeft()).toBe(true);
  expect(asked.at(-1)!.left).toEqual({ conversation: null, said: "half a line" });
  says = stays;
  expect(await hasLeft()).toBe(false);
  // one that has a name by now is another one for whoever still sees the empty chat
  read = told(JSON.stringify(page("c1")));
  await chats.read("t1");
  says = left;
  expect(await hasLeft()).toBe(true);
  for (const none of [failed(3), told(JSON.stringify(page("x", { from: "screen", conversation: null } as Partial<Chat>))), failed(127)]) {
    const terminal = lab((one) => one.left ? left : none);
    expect((await terminal.chats.read("t1")).from).toBe("screen");
    expect([await terminal.chats.hasLeft("t1", null), terminal.asked.some((one) => one.left)]).toEqual([false, false]);
  }
});

it("answers another PC also about a chat without a name", async () => {
  const asked: unknown[] = [], chats = { hasLeft: async (...one: unknown[]) => { asked.push(one); return false; } } as unknown as Chats, next = createNext({ kind: "herdr-core" } as unknown as Runtime, null, null, chats);
  const ask = async (conversation: unknown): Promise<number> => (await next.fetch(new Request("http://ovis/v1/panes/t1/chat", { method: "POST", body: JSON.stringify({ conversation, said: "" }) })))!.status;
  expect([await ask(null), await ask(""), await ask(undefined)]).toEqual([200, 400, 400]);
  expect(asked).toEqual([["t1", null, "", { program: undefined }]]);
});
