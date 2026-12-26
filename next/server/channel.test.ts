import { afterEach, expect, it, setSystemTime } from "bun:test";
import { appendFileSync, chmodSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Channel, type Place } from "./channel.ts";
import { collieFolder, runtimeFor, runtimeOf, until } from "./collie.fixture.ts";

// it runs in a pipe with a name, which Windows has otherwise
const runs = it.skipIf(process.platform === "win32"), open: { close: () => void }[] = [];
afterEach(() => { setSystemTime(); for (const one of open.splice(0).reverse()) one.close(); });
const there = () => { const made = collieFolder(); open.push({ close: made.clear }); return made; };
const channelIn = ({ place }: { place: Place }, runtime = runtimeOf()): Channel => { const channel = new Channel(runtime, place); open.push(channel); return channel; };
/** As if twenty times as much time went by until it is there. */
const soon = async <Of>(what: Promise<Of>): Promise<Of> => { const tick = setInterval(() => setSystemTime(new Date(Date.now() + 1_000)), 50); try { return await what; } finally { clearInterval(tick); } };
const init = { type: "system", subtype: "init", session_id: "one" }, over = { type: "result", subtype: "success" };
const told = (line: any): string => line.request?.subtype ?? line.response?.request_id ?? line.message.content.slice(0, 6);

runs("sends each line whole and one after the other: one that has begun first, then Stop, an answer and the messages", async () => {
  const program = there(), channel = channelIn(program), long = "long. ".repeat(40_000);
  program.says(init);
  const first = channel.say(long);
  await Bun.sleep(60);
  program.says(program.asks("ask", "Bash", { command: "ls" }));
  await until(() => channel.asks.length === 1);
  const second = channel.say("second"), answer = channel.answer(channel.asks[0]!, { behavior: "allow" }), stop = channel.stop();
  expect((await program.hears(4)).map(told)).toEqual(["long. ", "interrupt", "ask", "second"]);
  expect(await Promise.all([first, answer, second])).toEqual(["all", "all", "all"]);
  program.says(over);
  expect(await stop).toBe("all");
});

runs("gives up a line for which there is no room for ten seconds, and never the rest of one that has begun", async () => {
  const program = there(), channel = channelIn(program), first = channel.say("long. ".repeat(40_000));
  await Bun.sleep(60);
  const second = channel.say("second");
  await Bun.sleep(60);
  setSystemTime(new Date(Date.now() + 11_000));
  expect(await Promise.all([first, second])).toEqual(["part", "none"]);
  const third = channel.say("third.");
  expect((await program.hears(2)).map(told)).toEqual(["long. ", "third."]);
  expect(await third).toBe("all");
});

runs("ends a program that never hears of Stop, and the next message goes to a new one in the same conversation", async () => {
  const program = there(), runtime = runtimeFor(program);
  program.ranIn("w0:0");
  runtime.workspaces.push(["Collie", program.home]);
  const channel = channelIn(program, runtime);
  program.says(init);
  await until(() => channel.status === "working");
  const long = channel.say("long. ".repeat(40_000));
  await Bun.sleep(60);
  const stop = channel.stop();
  expect(await soon(Promise.all([stop, long]))).toEqual(["all", "part"]);
  setSystemTime();
  expect([runtime.did, channel.status]).toEqual([[{ do: "close_workspace", workspace: "w0" }], "done"]);
  expect(await channel.say("next")).toBe("all");
  expect((await program.hears(1)).map(told)).toEqual(["next"]);
  expect(readFileSync(join(program.folder, "start"), "utf8")).toContain("--resume 'one'");
}, 10_000);

runs("says that a stop is not certain where the program goes on and cannot be ended either", async () => {
  const program = there(), channel = channelIn(program);
  program.says(init);
  await until(() => channel.status === "working");
  expect(await soon(channel.stop())).toBe("part");
  expect(channel.status).toBe("working");
});

runs("begins no second program beside one that does not end", async () => {
  const program = there(), runtime = runtimeFor(program), channel = channelIn(program, { ...runtime, change: async (wanted) => wanted.do === "close_workspace" ? null : runtime.change(wanted) });
  // whom nobody has signed in is started anew
  program.says({ type: "assistant", error: "authentication_failed" });
  await until(() => channel.status === "idle" && channel.pid === null);
  await Bun.sleep(1_100);
  expect(await soon(channel.say("Hello").catch((error: Error) => error.message))).toBe("What Collie ran in cannot be ended");
  expect(runtime.did).toEqual([]);
});

runs("starts anew where an Ovis before it wrote half a line: the program would end at the next one", async () => {
  const program = there();
  program.ranIn("w0:0");
  const before = channelIn(program), long = before.say("long. ".repeat(40_000));
  await Bun.sleep(60);
  before.close();
  const runtime = runtimeFor(program);
  runtime.workspaces.push(["Collie", program.home]);
  const after = channelIn(program, runtime);
  expect([await after.say("next"), await long]).toEqual(["all", "part"]);
  expect((await program.hears(1)).map(told)).toEqual(["next"]);
  after.close();
  // one that went in whole leaves the program as it is
  expect(await channelIn(program).say("more")).toBe("all");
});

runs("says nothing that was taken back by Stop while the program was starting", async () => {
  const program = there(), { promise, resolve } = Promise.withResolvers<void>(), channel = channelIn(program, runtimeFor(program, () => promise));
  program.ends();
  const say = channel.say("Hello");
  await Bun.sleep(60);
  expect(await channel.stop()).toBe("all");
  resolve();
  expect(await say).toBe("none");
  expect([channel.status, await channel.say("Again"), (await program.hears(1)).map(told)]).toEqual(["idle", "all", ["Again"]]);
});

runs("takes away what the program said once it was read and is long, also in the middle of a turn, but never an open question or words that go on", async () => {
  const program = there(), channel = channelIn(program), much = { type: "noise", text: "x".repeat(1_100_000) }, part = (event: object): object => ({ type: "stream_event", event });
  program.says(init, program.asks("ask", "Bash", { command: "ls" }), much);
  await until(() => channel.asks.length === 1);
  await Bun.sleep(1_500);
  expect(program.said().length).toBeGreaterThan(1_100_000);
  program.says(part({ type: "content_block_start", content_block: { type: "text" } }));
  await Promise.all([channel.answer(channel.asks[0]!, { behavior: "deny" }), program.hears(1)]);
  await Bun.sleep(500);
  expect(program.said().length).toBeGreaterThan(1_100_000);
  program.says(part({ type: "content_block_stop" }));
  await until(() => program.said() === "");
  // whoever starts now knows that it still works, and hears what comes after that
  channel.close();
  const after = channelIn(program);
  expect([after.status, after.session]).toEqual(["working", "one"]);
  program.says(over, { ...init, session_id: "two" }, over);
  await until(() => after.session === "two" && after.status === "done");
});

runs("reads a line that is longer than it reads at once, and all that stands around it", async () => {
  const program = there(), channel = channelIn(program), picture = { type: "noise", text: "가".repeat(3_000_000) };
  program.says(init, picture, picture, program.asks("ask", "Bash", {}), picture, program.asks("more", "Bash", {}));
  await until(() => channel.asks.length === 2);
  expect(channel.session).toBe("one");
});

runs("knows all again after a restart: the conversation, the words, and which question was answered and which was not", async () => {
  const program = there(), before = channelIn(program), delta = (text: string): object => ({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text } } });
  program.says(init, { type: "stream_event", event: { type: "content_block_start", content_block: { type: "text" } } }, delta("half "), delta("an answer"), program.asks("a", "Bash", {}), program.asks("b", "Write", {}));
  await until(() => before.asks.length === 2);
  await Promise.all([before.answer(before.asks[0]!, { behavior: "allow" }), program.hears(1)]);
  before.close();
  // cut off by a crash, and whole a moment later
  appendFileSync(program.out, '{"type":"control_cancel_request",');
  const after = channelIn(program);
  expect(after).toMatchObject({ session: "one", status: "blocked", asks: [{ id: "b", tool: "Write" }], words: { text: "half an answer" } });
  appendFileSync(program.out, '"request_id":"b"}\n');
  await until(() => after.asks.length === 0);
  expect(after.status).toBe("working");
});

runs("waits for nobody any more once the program has ended, and says nothing to it then", async () => {
  const program = there(), channel = channelIn(program);
  program.says(init, program.asks("ask", "Bash", {}));
  await until(() => channel.status === "blocked");
  const [ask] = channel.asks;
  program.ends();
  await until(() => channel.status === "done");
  expect([channel.asks, channel.pid, await channel.answer(ask!, { behavior: "allow" })]).toEqual([[], null, "none"]);
});

runs("takes for its own the workspace alone that has the one terminal it was begun in, and leaves out that from the first moment", async () => {
  const program = there(), { home } = program, somebodys = { id: "w0:0", folder: home }, own = { id: "w1:0", folder: home }, seen: boolean[][] = [];
  const looks = (channel: Channel) => [[somebodys], [own], [{ ...own, folder: "" }], [own, somebodys], [{ ...own, folder: "/shop" }], []].flatMap((panes) => [channel.hides("Collie", panes), channel.owns("Collie", panes)]);
  const runtime = runtimeFor(program, async () => { seen.push(looks(channel)); }), channel = channelIn(program, runtime);
  // called as it is, and in its folder, but somebody has made it
  runtime.workspaces.push(["Collie", home]);
  program.ends();
  expect(await channel.say("Hello")).toBe("all");
  const its = [false, false, true, true, true, false, false, false, false, false, false, false];
  expect(seen).toEqual([its.with(3, false)]);
  expect([looks(channel), channel.hides("Shop", [own]), looks(channelIn(program))]).toEqual([its, false, its]);
  program.ends();
  await until(() => channel.pid === null);
  expect(await channel.say("Again")).toBe("all");
  expect(runtime.did.map((change) => change.do === "close_workspace" ? change.workspace : change.do)).toEqual(["new_workspace", "w1", "new_workspace"]);
});

runs("closes to it where keys and passwords lie and all that is Ovis's, and works outside of that", async () => {
  const program = there(), channel = channelIn(program), ovis = join(program.folder, "..");
  program.ends();
  await channel.say("Hello").catch(() => {});
  const { permissions } = JSON.parse(readFileSync(join(program.folder, "settings.json"), "utf8")) as { permissions: Record<"allow" | "ask" | "deny", string[]> };
  // of a search from above `ask` leaves nothing out, so none of these may be there
  expect(permissions.ask.filter((rule) => rule.startsWith("Read"))).toEqual([]);
  for (const place of ["~/.ssh/**", "~/.aws/**", "~/.claude*/**", "~/.codex*/**", "//**/.env", "//**/.env.*", "//**/*.key", "//**/devices.json", "//proc/**", `/${ovis}/**`, `/${program.folder}/**`]) expect(permissions.deny).toContain(`Read(${place})`);
  expect(channel.home.startsWith(`${ovis}/`)).toBe(false);
});

runs("lets no message past a question that came up while it waited, and nothing at all once whoever wants it may not any more", async () => {
  const program = there(), channel = channelIn(program), ends = new AbortController(), first = channel.say("long. ".repeat(40_000));
  await Bun.sleep(60);
  const second = channel.say("second"), third = channel.say("third", ends.signal);
  await Bun.sleep(60);
  ends.abort();
  program.says(init, program.asks("ask", "Bash", {}));
  expect((await program.hears(1)).map(told)).toEqual(["long. "]);
  expect(await Promise.all([first, second, third])).toEqual(["all", "question", "none"]);
  expect(await channel.stop(ends.signal).catch(() => "nothing")).toBe("nothing");
  expect(channel.status).toBe("blocked");
});

runs("says that an answer went also where it cannot be written down", async () => {
  const program = there(), channel = channelIn(program);
  program.says(init, program.asks("ask", "Bash", {}));
  await until(() => channel.asks.length === 1);
  chmodSync(program.folder, 0o500);
  try { expect(await channel.answer(channel.asks[0]!, { behavior: "allow" })).toBe("all"); } finally { chmodSync(program.folder, 0o700); }
  expect(channel.asks).toEqual([]);
});
