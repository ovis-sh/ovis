import { afterEach, expect, it, setSystemTime } from "bun:test";
import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Channel, type Place } from "./channel.ts";
import { collieFolder, runtimeOf, until } from "./collie.fixture.ts";

// it runs in a pipe with a name, which Windows has otherwise
const runs = it.skipIf(process.platform === "win32"), open: { close: () => void }[] = [];
afterEach(() => { setSystemTime(); for (const one of open.splice(0).reverse()) one.close(); });
const there = () => { const made = collieFolder(); open.push({ close: made.clear }); return made; };
const channelIn = ({ place }: { place: Place }): Channel => { const channel = new Channel(runtimeOf(), place); open.push(channel); return channel; };
const init = { type: "system", subtype: "init", session_id: "one" }, over = { type: "result", subtype: "success" };
const told = (line: any): string => line.request?.subtype ?? line.response?.request_id ?? line.message.content.slice(0, 6);

runs("sends each line whole and one after the other: one that has begun first, then Stop, an answer and the messages", async () => {
  const program = there(), channel = channelIn(program), long = "long. ".repeat(40_000);
  program.says(init, program.asks("ask", "Bash", { command: "ls" }));
  await until(() => channel.asks.length === 1);
  const first = channel.say(long);
  await Bun.sleep(60);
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

runs("says that a stop is not certain where it was told to and goes on", async () => {
  const program = there(), channel = channelIn(program);
  program.says(init);
  await until(() => channel.status === "working");
  const stop = channel.stop();
  await program.hears(1);
  await Bun.sleep(60);
  setSystemTime(new Date(Date.now() + 9_000));
  expect(await stop).toBe("part");
});

runs("takes away what the program said once it was read and is long, though not in the middle of a turn", async () => {
  const program = there(), channel = channelIn(program), much = { type: "noise", text: "x".repeat(1_100_000) };
  program.says(init, program.asks("ask", "Bash", { command: "ls" }), much);
  await until(() => channel.asks.length === 1);
  const answer = channel.answer(channel.asks[0]!, { behavior: "deny" });
  await program.hears(1);
  await answer;
  await Bun.sleep(100);
  expect(program.said().length).toBeGreaterThan(1_100_000);
  program.says(over);
  await until(() => program.said() === "");
  expect(readFileSync(join(program.folder, "answered"), "utf8")).toBe("");
  // and hears what comes after that
  program.says({ ...init, session_id: "two" });
  await until(() => channel.session === "two" && channel.status === "working");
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

runs("takes a workspace for its own by the name and the folder of all its terminals alone", () => {
  const program = there(), channel = channelIn(program), { home } = program;
  expect([channel.owns("Collie", [home]), channel.owns("Collie", [home, "/shop"]), channel.owns("Collie", []), channel.owns("Collie", [""]), channel.owns("Shop", [home]), channel.hides("Collie", [""])]).toEqual([true, false, false, false, false, false]);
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
