import { afterAll, afterEach, beforeAll, beforeEach, expect, it, type Mock, spyOn } from "bun:test";
import * as fs from "node:fs";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Account } from "../agents/agent.ts";
import { AGENTS } from "../agents/index.ts";
import { fc } from "../protocol/property.test-helpers.ts";
import { Limits } from "./limits.ts";

const MINUTE = 60_000, HOUR = 60 * MINUTE;
/** What the maker says. `refuses` is of a sign-in that holds: of a network that is kept out, or a company's account. */
const ANSWERS = {
  tells: () => Response.json({ five_hour: { utilization: 25 } }), refuses: () => Response.json({ error: { message: "Request not allowed" } }, { status: 403 }),
  ended: () => Response.json({ error: { message: "OAuth token has been revoked." } }, { status: 403 }), waits: () => new Response("", { status: 429, headers: { "retry-after": "1200" } }), busy: () => new Response("", { status: 429 }),
  down: () => new Response("", { status: 503 }), offline: () => { throw new Error("offline"); },
} as const;
type Answer = keyof typeof ANSWERS;
/** So long nobody asks again by themselves after that answer, and so long nobody at all, whoever wants to know. */
const RESTS: Readonly<Record<Answer, readonly [itself: number, anybody: number]>> = { tells: [5, 0.5], refuses: [5, 0.5], ended: [5, 0.5], waits: [20, 20], busy: [5, 5], down: [5, 0.5], offline: [1, 0.5] };
/** Some minutes after the last look somebody looks again, or presses for it. `line`: so many ago the program drew its own numbers last; null: not since. `anew`: Ovis was started again meanwhile. */
interface Look { after: number; pressed: boolean; line: number | null; says: Answer; anew: boolean }

const root = mkdtempSync(join(tmpdir(), "limits-")), home = join(root, "home"), kept = { ...process.env }, platform = process.platform, LINE = join(home, ".herdr", "statusline-last.json");
let maker: Mock<typeof fetch>, clock: Mock<typeof Date.now>, spies: { mockRestore(): void }[];
beforeAll(() => {
  // nor is the keychain asked of whoever runs this on a Mac
  Object.defineProperty(process, "platform", { value: "linux" });
  delete process.env["CLAUDE_CONFIG_DIR"];
  process.env["HOME"] = process.env["USERPROFILE"] = home;
  for (const folder of [".claude", ".herdr"]) mkdirSync(join(home, folder), { recursive: true });
  writeFileSync(join(home, ".claude.json"), JSON.stringify({ oauthAccount: { accountUuid: "one", emailAddress: "one@example.com" } }));
  writeFileSync(join(home, ".claude", ".credentials.json"), JSON.stringify({ claudeAiOauth: { accessToken: "key" } }));
});
afterAll(() => { Object.defineProperty(process, "platform", { value: platform }); Object.assign(process.env, kept); rmSync(root, { recursive: true, force: true }); });
beforeEach(() => {
  [maker, clock] = [spyOn(globalThis, "fetch"), spyOn(Date, "now")];
  spies = [maker, clock, spyOn(console, "warn").mockImplementation(() => {}), spyOn(fs, "fsyncSync").mockImplementation(() => {}), ...AGENTS.flatMap(({ id, limits }) => limits && id !== "claude" ? [spyOn(limits, "accounts").mockImplementation(async () => [])] : [])];
});
afterEach(() => { for (const spy of spies) spy.mockRestore(); });

const look: fc.Arbitrary<Look> = fc.record({
  after: fc.oneof(fc.integer({ min: 1, max: 12 }), fc.integer({ min: 13, max: 400 })), pressed: fc.nat(4).map((n) => n === 0),
  line: fc.oneof(fc.constant(null), fc.integer({ min: 0, max: 30 }), fc.integer({ min: 31, max: 400 })), anew: fc.nat(6).map((n) => n === 0), says: fc.constantFrom<Answer>("tells", "refuses", "refuses", "refuses", "ended", "waits", "busy", "down", "offline"),
});

/** The program draws its own numbers. */
function draws(at: number): void {
  writeFileSync(LINE, JSON.stringify({ rate_limits: { seven_day: { used_percentage: 90 } }, _herdr: { account: { id: "one" } } }));
  utimesSync(LINE, at / 1000, at / 1000);
}

it("asks a maker again no sooner than its last answer lets it, one that refuses seldom while something stands in, and then does (#4940)", async () => {
  let runs = 0;
  await fc.assert(fc.asyncProperty(fc.array(look, { minLength: 1, maxLength: 12 }), async (looks) => {
    const folder = join(root, `${++runs}`);
    mkdirSync(folder);
    let limits = new Limits(folder, () => new Set());
    let now = Date.UTC(2027, 0, 1), asked = 0, says: Answer = "tells", last: { at: number; says: Answer } | undefined, read = 0, drawn = 0, stood = 0, hasNumbers = false, isKnown = true;
    rmSync(LINE, { force: true });
    clock.mockImplementation(() => now);
    maker.mockImplementation((async () => { asked += 1; return ANSWERS[says](); }) as unknown as typeof fetch);
    for (const { after, pressed, line, says: next, anew } of looks) {
      if (anew) {
        limits = new Limits(folder, () => new Set());
        // of an account without numbers it is known only for how long its maker wants to be left alone
        if (!hasNumbers && last?.says !== "waits" && last?.says !== "busy") last = undefined;
        // a maker that could not be reached has said nothing: what it said before that is known
        isKnown &&= last?.says !== "offline";
      }
      now += after * MINUTE;
      says = next;
      if (line !== null && now - line * MINUTE > drawn) draws(drawn = now - line * MINUTE);
      const before = asked;
      await (pressed ? limits.again() : limits.whole());
      const did = asked - before, stands = drawn > 0 && now - drawn < 6 * HOUR && drawn >= read, told = `asked ${did} times ${last ? (now - last.at) / MINUTE : 0} minutes after it ${last?.says}`;
      const [itself, anybody] = last ? RESTS[last.says] : [0, 0], rests = pressed ? anybody : last?.says === "refuses" && stands ? 360 : itself;
      const may = !last || now - last.at >= rests * MINUTE;
      expect(did, told).toBeLessThanOrEqual(may ? 1 : 0);
      // numbers that the program itself has just drawn do for a while, and what stood in at the last look until the next one is due
      const does = now - (stands ? drawn : stood) < 5 * MINUTE;
      if (may && (pressed || (isKnown && !does))) expect(did, told).toBe(1);
      if (stands && !did) stood = now;
      if (did) { last = { at: now, says: next }; isKnown = true; if (next === "tells") read = now; }
      hasNumbers ||= read > 0 || stands;
    }
  }), {
    numRuns: 200,
    // a network where it is refused at any time, with the numbers of the status line for an hour
    examples: [[Array.from({ length: 12 }, (_, i): Look => ({ after: 5, pressed: false, line: i === 0 ? 10 : null, says: "refuses", anew: false }))]],
  });
});

it("knows after a restart what a maker said last, whichever of two Ovis on one folder it said that to: one that refuses is left alone (#4940)", async () => {
  let runs = 0;
  await fc.assert(fc.asyncProperty(fc.array(fc.tuple(fc.constantFrom<0 | 1>(0, 1), look), { minLength: 1, maxLength: 8 }), fc.integer({ min: 21, max: 500 }), async (looks, later) => {
    const folder = join(root, `both-${++runs}`), begin = (): Limits => new Limits(folder, () => new Set());
    mkdirSync(folder);
    rmSync(LINE, { force: true });
    let now = Date.UTC(2027, 0, 1), drawn = 0, says: Answer = "tells", last: { at: number; says: Answer } = { at: now, says }, asked = 0;
    clock.mockImplementation(() => now);
    maker.mockImplementation((async () => { asked += 1; last = { at: now, says }; return ANSWERS[says](); }) as unknown as typeof fetch);
    const both = [begin(), begin()] as [Limits, Limits];
    // each knows its numbers
    for (const one of both) await one.whole();
    for (const [who, { after, pressed, line, says: next, anew }] of looks) {
      now += after * MINUTE;
      says = next;
      if (line !== null && now - line * MINUTE > drawn) draws(drawn = now - line * MINUTE);
      if (anew) both[who] = begin();
      await (pressed ? both[who].again() : both[who].whole());
    }
    // the program's own numbers stand in: newer than all that is known, and not so new that they alone would do
    now += later * MINUTE;
    draws(now - 6 * MINUTE);
    const { at, says: said } = last;
    asked = 0;
    await begin().whole();
    expect(asked, `asked ${asked} times ${(now - at) / MINUTE} minutes after it ${said}`).toBe(said === "refuses" && now - at < 6 * HOUR ? 0 : 1);
  }), {
    examples: [
      // one is told the numbers, and the other one a moment later that nobody is
      [[[1, { after: 1, pressed: false, line: null, says: "tells", anew: false }], [0, { after: 5, pressed: false, line: null, says: "tells", anew: false }], [1, { after: 1, pressed: false, line: null, says: "refuses", anew: false }]], 30],
      // one hears that nobody is told them, and for the other one those of the program do a moment later
      [[[1, { after: 6, pressed: false, line: null, says: "refuses", anew: false }], [0, { after: 1, pressed: false, line: 0, says: "tells", anew: false }]], 30],
    ],
  });
});

/** Somebody's account: signed in to `here`, in the hub, or both; `isOver`: the key here has ended. `answers`: how its maker answers, one time after the other, by whichever key, and after how many seconds. */
interface Theirs { agent: "claude" | "codex" | "grok"; here: boolean; inHub: boolean; isOver: boolean; answers: { after: number; says: "tells" | "refuses" | "down" | "waits" | "nothing" }[] }
/** Some seconds after the last thing something else happens. `by`: by which of its two rows somebody hides the account. `loses`: which accounts the hidden ones of the hub are is damaged on the disk. */
interface Step { after: number; does: "waits" | "presses" | "restarts" | "hides" | "shows" | "signs" | "renames" | "loses"; who: number; by: "here" | "hub" }
/** `finds`: how long it takes to find who is signed in to an agent here; `lists`: how the hub answers when it is asked what it has. Each one time after the other. */
interface World { all: Theirs[]; finds: Record<Theirs["agent"], number[]>; lists: { after: number; says: "lists" | "refuses" | "breaks" | "nothing" }[]; steps: Step[] }
/** What is told of an account from when on, in milliseconds, "" where nothing is; and how many answers of its maker have come by then. */
type Line = { at: number; told: string; came: number }[];

/** Nobody waits longer than that for an answer. */
const MOST = 15, SPANS = { claude: (used: number) => ({ five_hour: { utilization: used } }), codex: (used: number) => ({ rate_limit: { primary_window: { used_percent: used, limit_window_seconds: 18_000 } } }), grok: (used: number) => ({ config: { creditUsagePercent: used, currentPeriod: { type: "USAGE_PERIOD_TYPE_WEEKLY" } } }) };
/** All that has come by now is taken in. */
const settled = (): Promise<void> => new Promise((done) => { setImmediate(done); });

/**
 * What a page is told in that world of each account, and what is wrong with that. `alone`: there is this account only. `begun`: when Ovis was started
 * again, or one of them got another address. `needHub`: those that the hub has, or of which nobody knew without it at some time whether somebody has hidden them there.
 */
async function play({ all, finds, lists, steps }: World, folder: string, alone?: number, hasHub = true): Promise<{ lines: Line[]; wrong: string[]; begun: number[]; needHub: Set<number> }> {
  mkdirSync(folder);
  const people = all.map((one, i) => ({ ...one, i, names: [`${i}@example.com`], isFound: false, isSettled: false, isJoined: false, isByHub: false, ended: 0, seen: -Infinity, asked: 0, came: 0, waits: 0, rests: { here: -Infinity, hub: -Infinity }, quiet: { here: 0, hub: 0 } })), there = people.filter(({ i }) => alone === undefined || i === alone);
  type One = (typeof people)[number];
  const rowOf = ({ agent, i }: One, by: Step["by"]): string => by === "here" ? `${agent}:u${i}` : `${agent}:cliproxy:${i}.json`, marksOf = ({ agent, i, names }: One): string[] => [`email:${agent}:${names.at(-1)}`, `index:${agent}:${i}`];
  /** null where nobody can know it: a hub that says nothing cannot say either that one has another address since it was hidden there. */
  const hidden = new Map<string, string[]>(), isOut = (one: One): boolean | null => {
    if (one.isFound && hidden.has(rowOf(one, "here"))) return true;
    const marks = one.inHub ? hidden.get(rowOf(one, "hub")) : undefined;
    return marks !== undefined && (!hasFailed || marks.includes(marksOf(one)[0]!) || null);
  };
  if (hasHub) writeFileSync(join(folder, "cliproxy.json"), JSON.stringify({ url: "http://hub", management_key: "hub" }));
  const rowsOfHub = (): [string, string[]][] => [...hidden].filter(([row]) => row.includes(":cliproxy:")), writes = (): void => { const rows = rowsOfHub(); writeFileSync(join(folder, "cliproxy-hidden.json"), JSON.stringify({ hub: null, accounts: Object.fromEntries(rows), keys: rows.map(([row]) => row), blind: false })); };
  const isLost = (): boolean => hidden.size > 0 && fs.readFileSync(join(folder, "cliproxy-hidden.json"), "utf8") === "{";
  writes();

  let now = 0, looked = -Infinity, changed = -1, found: Record<string, number> = {}, asked = 0, isAsked = false, isListed = false, hasFailed = false;
  const due: { at: number; go: () => void }[] = [], lines: Line[] = all.map(() => []), wrong: string[] = [], begun: number[] = [], needHub = new Set(all.flatMap(({ inHub }, i) => inHub ? [i] : []));
  clock.mockImplementation(() => Date.UTC(2027, 0, 1) + now);
  // no two kinds of things happen at the very same moment, where chance would say which is first
  const later = (seconds: number, ms: number): Promise<void> => new Promise((go) => { due.push({ at: now + seconds * 1_000 + ms, go }); });
  // a maker is left alone by whichever key, as soon as anybody knows that both are of the same account; and what the hub's was told is lost where that does not tell it
  const joins = (one: One): void => {
    one.isJoined ||= isListed && one.isFound && one.inHub;
    const { here, hub } = one.quiet;
    if (one.isJoined) one.quiet = { here: Math.max(here, hub), hub: Math.max(here, hub) }; else if (hasFailed && one.isFound) one.quiet.hub = 0;
  };
  const answers = async (one: One, by: Step["by"]): Promise<{ status: number; body: string; headers: Record<string, string> }> => {
    const { after, says } = one.answers[one.asked++ % one.answers.length]!, used = 10 * (one.i + 1) + one.asked % 10;
    if (isOut(one)) wrong.push(`${one.i} is asked, and is hidden`);
    if (one.waits++ > 0 || now - one.rests[by] < 30_000 || now < one.quiet[by]) wrong.push(`${one.i} is asked again at once, at ${now}`);
    await later(says === "nothing" ? MOST : after, 100);
    one.waits -= 1;
    one.came += 1;
    one.rests[by] = now;
    one.isByHub = by === "hub" && says === "tells";
    if (says === "waits") one.quiet = { ...one.quiet, [by]: now + 1_200_000 };
    joins(one);
    if (says === "nothing") throw new DOMException("late", "TimeoutError");
    return { status: { tells: 200, refuses: 403, down: 503, waits: 429 }[says], body: says === "tells" ? JSON.stringify(SPANS[one.agent](used)) : "{}", headers: says === "waits" ? { "retry-after": "1200" } : {} };
  };
  maker.mockImplementation((async (url: string, { headers, body }: { headers: Record<string, string>; body?: string }) => {
    if (url.endsWith("/credentials")) {
      const { after, says } = lists[asked++ % lists.length]!;
      if (isAsked) wrong.push(`the hub is asked twice at a time, at ${now}`);
      isAsked = true;
      await later(says === "nothing" ? MOST : after, 20);
      isAsked = false;
      isListed = says === "lists" && !isLost();
      hasFailed = !isListed;
      for (const one of people) { joins(one); if (hasFailed) one.isByHub = false; }
      if (says === "nothing") throw new DOMException("late", "TimeoutError");
      return says === "refuses" ? new Response("", { status: 401 }) : says === "breaks" ? new Response("<html>") : Response.json({ files: there.filter(({ inHub }) => inHub).map(({ agent, i, names }) => ({ provider: agent, name: `${i}.json`, auth_index: `${i}`, email: names.at(-1), ...agent === "codex" && { id_token: { chatgpt_account_id: "team" } } })) });
    }
    if (url.startsWith("http://hub")) { const { status, body: said, headers } = await answers(people[Number((JSON.parse(body!) as { auth_index: string }).auth_index)]!, "hub"); return Response.json({ status_code: status, body: said, header: Object.fromEntries(Object.entries(headers).map(([name, value]) => [name, [value]])) }); }
    const { status, body: said, headers: more } = await answers(people[Number(headers["authorization"]!.slice("Bearer key-".length))]!, "here");
    return new Response(said, { status, headers: more });
  }) as unknown as typeof fetch);
  const spied = [
    ...AGENTS.flatMap(({ id, limits }) => limits ? [spyOn(limits, "accounts").mockImplementation(async (): Promise<Account[]> => {
      const agent = id as Theirs["agent"];
      if (!finds[agent]) return [];
      await later(finds[agent][(found[agent] = (found[agent] ?? -1) + 1) % finds[agent].length]!, 3);
      for (const one of there) if (one.agent === agent) { one.isFound = one.here; if (hasFailed) joins(one); }
      return there.filter((one) => one.isFound && one.agent === agent).map(({ i, names, isOver }) => ({ ids: [`${agent}:u${i}`], name: names.at(-1)!, workspace: agent === "codex" ? "team" : null, key: async () => isOver ? { none: "signed_out" } : { key: `key-${i}` } }));
    })] : []),
    // what is read from the disk is there at once
    spyOn(Bun, "file").mockImplementation(((path: string) => ({ json: async () => JSON.parse(fs.readFileSync(path, "utf8")) as unknown })) as unknown as typeof Bun.file),
  ];
  // the host knows them as it has written them down
  const begin = (): Limits => new Limits(folder, () => new Set(hidden.keys()), () => [], () => isLost() ? [] : rowsOfHub());
  let limits = begin();
  /** A page asks each second what there is. Only when something has come, or it is time to look again, there may be something else. */
  const look = (): void => {
    const isQuiet = due.length === 0 && changed < looked, isNext = now - looked >= MINUTE;
    if (isNext) looked = now;
    const told = limits.now();
    for (const one of there) {
      const its = told.filter(({ agent, account, windows }) => agent === one.agent && (account ? one.names.includes(account) : windows.some(({ used }) => Math.floor(used * 10 + 1e-9) === one.i + 1))), text = its.map(({ account, windows, problem }) => `${account} ${windows.map(({ used }) => Math.round(used * 100)).join()} ${problem}`).sort().join(" and "), isEnded = / signed_out\b/.test(text);
      if (text && isOut(one)) wrong.push(`${one.i} is shown at ${now}, and is hidden: ${text}`);
      if (one.isByHub && isEnded) wrong.push(`${one.i} is to sign in at ${now}, and the hub reads it: ${text}`);
      if (isNext) one.ended = isQuiet && isListed && one.inHub && isEnded ? one.ended + 1 : 0;
      if (one.ended > 2) wrong.push(`${one.i} is to sign in still at ${now}, and the hub was not asked about it`);
      // nobody is left out without a word
      if (!text && isQuiet && isOut(one) === false && (one.here ? !told.some(({ agent, account, problem }) => agent === one.agent && !account && problem?.startsWith("hub")) : one.inHub && isListed)) wrong.push(`${one.i} is missing at ${now}`);
      // by the name it has now the hub has told that it is another one, which outlasts Ovis with its numbers
      if (isQuiet && isListed && one.isFound && its.some(({ windows }) => windows.length > 0)) one.isSettled = true;
      const isSure = one.isSettled || !rowsOfHub().some(([row]) => row.startsWith(`${one.agent}:`)), line = lines[one.i]!, last = line.at(-1);
      if (!isSure) needHub.add(one.i);
      if (!text && last?.told && isSure && isOut(one) === false && Math.max(changed, ...begun) < one.seen) wrong.push(`${one.i} is gone at ${now}, and nobody has done anything since it was seen`);
      if (isQuiet && (isListed || !one.inHub)) one.seen = now;
      if (text !== (last?.told ?? "") || one.came !== (last?.came ?? 0)) line.push({ at: now, told: text, came: one.came });
    }
  };
  const until = async (end: number): Promise<void> => {
    for (let isOver = false; !isOver;) {
      now = Math.min(end, looked + MINUTE < now ? now : looked + MINUTE, ...due.map(({ at }) => at));
      for (const one of due.filter(({ at }) => at <= now)) { due.splice(due.indexOf(one), 1); one.go(); }
      await settled();
      look();
      await settled();
      if (looked === now) look();
      isOver = now === end && due.every(({ at }) => at > now);
    }
  };
  try {
    for (const { after, does, who, by } of [...steps, { after: 90, does: "waits", who: 0, by: "here" } as const]) {
      await until(now + after * 1_000);
      const one = people[who % people.length]!;
      if (does === "presses") { looked = now; void limits.again(); }
      if (does === "restarts" || does === "renames") {
        // what was read is on the disk by then, and nobody hears of two addresses at once
        await until(Math.max(now, looked + MINUTE - 1));
        if (due.length > 0) return { lines: [], wrong, begun, needHub };
      }
      if (does === "restarts") {
        [limits, looked] = [begin(), -Infinity];
        begun.push(now);
        // of who has signed in since the last look the next Ovis does not know that the hub has them
        for (const one of people) one.isByHub &&= one.isFound;
      }
      // of one without numbers nothing is kept, nor is it known that one was called otherwise before
      if (does === "restarts" || does === "renames") for (const one of people) one.rests = { here: -Infinity, hub: -Infinity };
      if (does === "hides" && (by === "here" ? one.here : one.inHub) && !hidden.has(rowOf(one, by))) { hidden.set(rowOf(one, by), marksOf(one)); writes(); }
      if (does === "shows") { for (const row of ["here", "hub"] as const) hidden.delete(rowOf(one, row)); writes(); }
      if (does === "signs") { one.here = !one.here; one.isByHub = one.isJoined = false; }
      // nobody can tell that the hub has somebody under the address of before who has signed in here since the last look
      if (does === "renames" && one.isFound === one.here) { one.names.push(`${one.i}.${one.names.length}@example.com`); Object.assign(one, { isSettled: false, isJoined: false, isByHub: false, quiet: { here: 0, hub: 0 } }); begun.push(now); }
      if (does === "loses") writeFileSync(join(folder, "cliproxy-hidden.json"), "{");
      if (!["waits", "presses", "restarts"].includes(does)) changed = now;
      await settled();
      look();
      await settled();
    }
    return { lines, wrong, begun, needHub };
  } finally { for (const spy of spied) spy.mockRestore(); }
}

const span = fc.integer({ min: 0, max: MOST - 1 }), some = <T>(one: fc.Arbitrary<T>): fc.Arbitrary<T[]> => fc.array(one, { minLength: 1, maxLength: 3 });
const theirs: fc.Arbitrary<Theirs> = fc.record({
  agent: fc.constantFrom("claude", "claude", "codex", "grok"), here: fc.nat(3).map((n) => n > 0), inHub: fc.boolean(), isOver: fc.nat(4).map((n) => n === 0),
  answers: some(fc.record({ after: span, says: fc.constantFrom("tells", "tells", "tells", "refuses", "down", "waits", "nothing") })),
}).map((one) => ({ ...one, inHub: one.inHub && one.agent !== "grok" }));
const world: fc.Arbitrary<World> = fc.record({
  all: fc.array(theirs, { minLength: 1, maxLength: 4 }), finds: fc.record({ claude: some(fc.nat(8)), codex: some(fc.nat(8)), grok: some(fc.nat(8)) }),
  lists: some(fc.record({ after: span, says: fc.constantFrom("lists", "lists", "lists", "nothing", "breaks", "refuses") })),
  steps: fc.array(fc.record({ after: fc.oneof(fc.integer({ min: 1, max: 20 }), fc.integer({ min: 21, max: 400 })), does: fc.constantFrom("waits", "presses", "restarts", "hides", "hides", "shows", "signs", "renames", "loses"), who: fc.nat(3), by: fc.constantFrom("here", "hub") }), { maxLength: 5 }),
});

const of = (all: Partial<Theirs>[], more: Partial<World> = {}): World => ({ all: all.map((one) => ({ agent: "claude", here: true, inHub: false, isOver: false, answers: [{ after: 1, says: "tells" }], ...one })), finds: { claude: [0], codex: [0], grok: [0] }, lists: [{ after: 0, says: "lists" }], steps: [], ...more });
const step = (after: number, does: Step["does"], who = 0, by: Step["by"] = "here"): Step => ({ after, does, who, by });

it("shows each account as soon as its own maker has answered, as if there were no other one, and none that somebody has hidden: where only the hub knows whether it is, that is said instead (#8919)", async () => {
  let runs = 0;
  const until = (line: Line, end: number): Omit<Line[number], "at"> => { const { told, came } = line.findLast(({ at }) => at <= end) ?? { told: "", came: 0 }; return { told, came }; };
  await fc.assert(fc.asyncProperty(world, async (given) => {
    const folder = join(root, `world-${++runs}`), { lines, wrong, begun, needHub } = await play(given, folder);
    expect(wrong).toEqual([]);
    for (const [i, line] of lines.entries()) {
      const { agent, here, inHub, isOver, answers } = given.all[i]!, isRead = !isOver && answers[0]!.says === "tells", at = given.finds[agent][0]! * 1_000 + 3 + (isOver ? 0 : (answers[0]!.says === "nothing" ? MOST : answers[0]!.after) * 1_000 + 100);
      // at the first look
      if (here && (!inHub || isRead) && at < (given.steps[0]?.after ?? Infinity) * 1_000) expect({ [`${i} is shown`]: line.find(({ told }) => told)?.at }).toEqual({ [`${i} is shown`]: at });
      // whether somebody pressed for one that was signed out just then is another question
      if (given.steps.filter(({ does, who }) => does === "signs" && who % given.all.length === i).length > 1) continue;
      const alone = (await play(given, `${folder}-${i}`, i, needHub.has(i))).lines[i]!;
      for (const at of [...new Set([...line, ...alone].map(({ at }) => at))].sort((a, b) => a - b)) {
        const now = until(line, at), then = until(alone, at);
        // sooner is no fault: as the hub answers it is looked once more. What was read by then counts for what comes after a start
        if (begun.some((start) => start <= at && until(line, start - 1).came !== until(alone, start - 1).came)) break;
        if (now.came <= then.came) expect({ [`${i} beside others`]: now, at }).toEqual({ [`${i} beside others`]: then, at });
      }
    }
  }), {
    numRuns: 80,
    examples: [
      // the hub does not answer
      [of([{}], { lists: [{ after: 0, says: "nothing" }] })],
      // it takes its time to find who is signed in to another agent, or that one's maker does not answer, and somebody wants to know anew meanwhile
      [of([{}, { agent: "codex" }], { finds: { claude: [0], codex: [8], grok: [0] } })],
      [of([{}, { agent: "codex", answers: [{ after: 0, says: "tells" }, { after: 0, says: "nothing" }] }], { lists: [{ after: 0, says: "lists" }, { after: 14, says: "lists" }], steps: [step(100, "waits"), step(201, "presses")] })],
      // hidden by its row of the hub, which takes its time after a start, does not answer or is damaged, or since it has another address
      ...(["lists", "nothing", "breaks"] as const).flatMap((says) => [[], [step(1, "loses")], [step(1, "renames")]].map((more): [World] => [of([{ inHub: true }], { lists: [{ after: 0, says: "lists" }, { after: 14, says }], steps: [step(20, "hides", 0, "hub"), ...more, step(1, "restarts"), step(100, "waits")] })])),
      // the hub has said before the start that this one is not the one that is hidden there
      [of([{}, { here: false, inHub: true }], { lists: [{ after: 0, says: "lists" }, { after: 0, says: "nothing" }], steps: [step(20, "hides", 1, "hub"), step(1, "restarts")] })],
      // it answers again, before it is found who is signed in here, for one that has got another address since it was hidden there
      [of([{ inHub: true }], { finds: { claude: [1], codex: [0], grok: [0] }, lists: [{ after: 0, says: "lists" }, { after: 0, says: "breaks" }, { after: 0, says: "lists" }], steps: [step(2, "hides", 0, "hub"), step(1, "renames"), step(90, "waits")] })],
      // the key here has ended, or its maker does not want to be asked, and the hub has another one
      ...(["tells", "waits"] as const).flatMap((says) => [true, false].map((isOver): [World] => [of([{ inHub: true, isOver, answers: [{ after: 1, says: "tells" }, { after: 1, says }] }], { lists: [{ after: 4, says: "lists" }], steps: [step(400, "waits"), step(40, "presses")] })])),
      // somebody wants to know anew while the hub is asked whether it has another key, for one whose own has ended, and for one whose maker is down
      [of([{ inHub: true, isOver: true }], { lists: [{ after: 9, says: "lists" }], steps: [step(2, "presses")] })],
      [of([{ inHub: true, answers: [{ after: 1, says: "tells" }, { after: 1, says: "down" }] }], { lists: [0, 0, 0, 0, 0, 0, 14].map((after) => ({ after, says: "lists" })), steps: [step(365, "presses")] })],
      // somebody signs in here to one that the hub has, whose maker may want to be left alone, and which was hidden here before
      ...(["tells", "waits"] as const).map((says): [World] => [of([{ here: false, inHub: true, answers: [{ after: 1, says }] }], { steps: [step(302, "waits"), step(1, "signs"), step(1, "restarts")] })]),
      [of([{ inHub: true }], { lists: [{ after: 0, says: "lists" }, { after: 0, says: "lists" }, { after: 9, says: "lists" }], steps: [step(1, "hides"), step(1, "signs"), step(70, "signs")] })],
    ],
  });
});
