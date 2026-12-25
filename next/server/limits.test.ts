import { afterAll, afterEach, beforeAll, expect, it, spyOn } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, utimesSync } from "node:fs";
import * as os from "node:os";
import { join } from "node:path";
import { limits as codex } from "../agents/codex/limits.ts";
import { placeOf } from "../agents/homes.ts";
import { createNext } from "./index.ts";
import { Limits } from "./limits.ts";
import type { Runtime } from "./runtime.ts";

const home = mkdtempSync(join(os.homedir(), ".next-limits-")), state = join(home, "ovis");
const kept = { ...process.env };
const HOUR = 3_600_000, real = Date.now;
let later = 0;

/** What was asked: whose key, which address or what the hub was given; and what is answered. */
let asked: string[] = [], answers: (url: string) => Response = () => Response.json({});
const maker = spyOn(globalThis, "fetch").mockImplementation((async (url: string, { headers, body }: { headers: Record<string, string>; body?: string }) => {
  asked.push(`${headers["authorization"]!.slice("Bearer ".length)} ${body ?? url}`);
  return answers(url);
}) as typeof fetch);
const now = spyOn(Date, "now").mockImplementation(() => real() + later);

const write = (name: string, value: unknown): Promise<number> => Bun.write(join(home, name), JSON.stringify(value));
const token = (claims: unknown): string => `x.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.x`;
const claude = async (folder: string, id: string, email: string, key: string, expiresAt = Date.now() + HOUR): Promise<void> => {
  await write(folder === ".claude" ? ".claude.json" : `${folder}/.claude.json`, { oauthAccount: { accountUuid: id, emailAddress: email } });
  await write(`${folder}/.credentials.json`, { claudeAiOauth: { accessToken: key, expiresAt } });
};
/** What is known after the makers have answered. */
async function read(limits: Limits): Promise<string[]> {
  return (await limits.whole()).map(({ id, windows, problem }) => [id, ...windows.map(({ span, of, used }) => [span, of, used].filter((part) => part !== null).join(" ")), ...problem ? [problem] : []].join(", ")).sort();
}

beforeAll(() => { mkdirSync(state); process.env["HOME"] = process.env["USERPROFILE"] = home; for (const name of ["XDG_CONFIG_HOME", "XDG_DATA_HOME", "GH_CONFIG_DIR", "OPENCODE_DB", "OPENCODE_API_KEY", "CLAUDE_CONFIG_DIR", "CODEX_HOME", "ANTIGRAVITY_APP_DATA_DIR"]) delete process.env[name]; });
afterEach(() => { asked = []; later = 0; });
afterAll(() => { for (const spy of [maker, now]) spy.mockRestore(); Object.assign(process.env, kept); rmSync(home, { recursive: true }); });

const USAGE = { five_hour: { utilization: 25, resets_at: "2027-01-01T00:00:00Z" }, seven_day: { utilization: 60, resets_at: null }, limits: [{ kind: "weekly_all", percent: 60 }, { kind: "weekly_scoped", group: "weekly", percent: 5, scope: { model: { display_name: "Fable" } } }, { kind: "weekly_scoped", percent: 9 }] };
const OTHER = { rate_limit: { primary_window: { used_percent: 40, limit_window_seconds: 18_000, reset_at: 1_800_000_000 }, secondary_window: { used_percent: 10, limit_window_seconds: 604_800 } }, plan_type: "pro" };
// on macOS the keychain of whoever runs this would be asked
const there = it.skipIf(process.platform === "darwin");

there("reads each account that is signed in here, not a hidden one, and not again before five minutes are over", async () => {
  await claude(".claude", "one", "one@example.com", "key-one");
  await claude(".claude-work", "two", "two@example.com", "key-two");
  await claude(".claude-old", "three", "three@example.com", "key-three", Date.now() - 1);
  const codex = token({ exp: real() / 1000 + 3600, "https://api.openai.com/auth": { chatgpt_account_user_id: "me__shop" }, "https://api.openai.com/profile": { email: "me@example.com" } });
  await write(".codex/auth.json", { tokens: { access_token: codex, account_id: "shop" } });
  answers = (url) => Response.json(url.includes("anthropic") ? USAGE : OTHER);
  const hidden = new Set(["claude:two"]), sorted: string[] = [], limits = new Limits(state, () => hidden, () => sorted);
  const all = ["claude|one@example.com|, session 0.25, week 0.6, week Fable 0.05", "claude|three@example.com|, signed_out", "codex|me@example.com|shop, session 0.4, week 0.1"];
  expect(await read(limits)).toEqual(all);
  expect(asked.map((ask) => ask.split(" ")[0]!).sort()).toEqual(["key-one", codex].sort());
  expect(limits.now().flatMap(({ renew }) => renew ?? [])).toEqual(["claude:three"]);
  expect(limits.now().find(({ agent }) => agent === "codex")).toMatchObject({ plan: "pro", windows: [{ resets: 1_800_000_000_000 }, { resets: null }] });

  asked = [];
  later = 2 * 60_000;
  expect(await read(limits)).toEqual(all);
  expect(asked).toEqual([]);
  // in the order somebody chose, the others after them as they were
  expect(limits.now().map(({ agent }) => agent)).toEqual(["claude", "claude", "codex"]);
  sorted.push("claude:gone", "codex:me__shop", "claude:three");
  expect(limits.now().map(({ account }) => account)).toEqual(["me@example.com", "three@example.com", "one@example.com"]);
  // hidden now, it is gone at once; and with all of them off nobody is asked
  hidden.add("claude:one");
  expect(limits.now().map(({ id }) => id)).not.toContain("claude|one@example.com|");
  expect(await read(new Limits(state, () => null))).toEqual([]);
  expect(asked).toEqual([]);
});

there("keeps the last numbers when the maker does not answer, and waits as long as it says", async () => {
  await claude(".claude", "one", "one@example.com", "key-one");
  answers = () => Response.json(USAGE);
  const limits = new Limits(state, () => new Set(["claude:two", "claude:three", "codex:me__shop"]));
  await read(limits);
  answers = () => new Response("", { status: 429, headers: { "retry-after": new Date(real() + 16 * 60_000).toUTCString() } });
  later = 6 * 60_000;
  expect(await read(limits)).toEqual(["claude|one@example.com|, session 0.25, week 0.6, week Fable 0.05, slow_down"]);
  asked = [];
  later = 15 * 60_000;
  await read(limits);
  expect(asked).toEqual([]);
  later = 17 * 60_000;
  await read(limits);
  expect(asked).toHaveLength(1);
});

there("asks at once for somebody who wants to know now, but not whom it asked a moment ago or who wants to hear no more", async () => {
  await claude(".claude", "one", "one@example.com", "key-one");
  answers = () => Response.json(USAGE);
  const limits = new Limits(state, () => new Set(["claude:two", "claude:three", "codex:me__shop"]));
  // it waits for what the maker says
  await limits.again();
  expect(limits.now()).toMatchObject([{ account: "one@example.com", problem: null }]);
  await limits.again();
  expect(asked).toHaveLength(1);
  later = 31_000;
  answers = () => new Response("", { status: 429, headers: { "retry-after": "600" } });
  // two people at once are one question
  await Promise.all([limits.again(), limits.again()]);
  expect(asked).toHaveLength(2);
  later = 5 * 60_000;
  await limits.again();
  expect(asked).toHaveLength(2);
  // one that has trouble itself may say how long as well
  later = 11 * 60_000;
  answers = () => new Response("", { status: 503, headers: { "retry-after": "600" } });
  await limits.again();
  later = 16 * 60_000;
  await limits.again();
  expect(asked).toHaveLength(3);
  later = 22 * 60_000;
  answers = () => Response.json(USAGE);
  await limits.again();
  expect(asked).toHaveLength(4);
  expect(limits.now()).toMatchObject([{ problem: null }]);
});

there("shows what the status line said last while the maker does not answer, and no longer than that", async () => {
  await claude(".claude", "one", "one@example.com", "key-one");
  const limits = new Limits(state, () => new Set(["claude:two", "claude:three", "codex:me__shop"])), all = "claude|one@example.com|, session 0.25, week 0.6, week Fable 0.05";
  answers = () => Response.json(USAGE);
  expect(await read(limits)).toEqual([all]);
  answers = () => new Response("", { status: 503 });
  later = 6 * 60_000;
  expect(await read(limits)).toEqual([`${all}, down`]);
  // it is of now, as the file is written now
  const line = (id: string): Promise<number> => write(".herdr/statusline-last.json", { rate_limits: { five_hour: { used_percentage: 90, resets_at: (Date.now() + HOUR) / 1000 } }, _herdr: { account: { id } } });
  await line("another");
  later = 8 * 60_000;
  expect(await read(limits)).toEqual([`${all}, down`]);
  await line("one");
  later = 10 * 60_000;
  // the file's own time is the real one, which is behind the later one of this test
  utimesSync(join(home, ".herdr/statusline-last.json"), Date.now() / 1000, Date.now() / 1000);
  expect(await read(limits)).toEqual(["claude|one@example.com|, session 0.9, week 0.6, week Fable 0.05"]);
  // the week is not newer than it was, and without the line all is as the maker told it
  expect(limits.now()[0]!.windows.map(({ span, read }) => [span, (read ?? Infinity) < limits.now()[0]!.read!])).toEqual([["session", false], ["week", true], ["week", true]]);
  rmSync(join(home, ".herdr"), { recursive: true });
  later = 12 * 60_000;
  expect(await read(limits)).toEqual([`${all}, down`]);
  answers = () => Response.json(USAGE);
  later = 18 * 60_000;
  expect(await read(limits)).toEqual([all]);
});

there("where nobody turned it on or off for all devices, tells a device that shows it, no other, and the log how it stands", async () => {
  await claude(".claude", "one", "one@example.com", "key-one");
  answers = () => Response.json(USAGE);
  let on: boolean | null = null;
  const said: string[] = [], log = spyOn(console, "warn").mockImplementation((text: string) => { said.push(text); });
  const none = (): never => { throw new Error("only the list is read"); };
  const runtime: Runtime = { kind: "herdr", read: async () => ({ version: "1", workspaces: [], tabs: [], panes: [], marks: new Map() }), state: none, screen: none, history: none, type: none, running: none, open: none, change: none, watched: none, seen: none };
  const next = createNext(runtime, state, { usage: () => on, hidden: () => new Set(["claude:two", "claude:three", "codex:me__shop"]), order: () => [], kept: [], run: () => undefined, access: () => null, finish: () => undefined, typed: () => {}, seen: () => {}, mute: () => {}, muted: () => false, server: () => undefined, others: () => [], ask: async () => new Response(null, { status: 404 }) });
  /** The accounts that are told within `ms`. */
  const told = async (path: string, ms: number): Promise<string[]> => {
    const reader = (await next.fetch(new Request(`http://pc${path}`)))!.body!.getReader(), over = Bun.sleep(ms).then(() => null);
    const names = new Set<string>();
    for (let part; (part = await Promise.race([reader.read(), over])) && !part.done && names.size === 0;) for (const [, name] of new TextDecoder().decode(part.value).matchAll(/"kind":"limit".*?"account":"([^"]+)"/g)) names.add(name!);
    await reader.cancel();
    return [...names];
  };
  try {
    expect(await told("/v1/events", 1_500)).toEqual([]);
    expect(asked).toEqual([]);
    expect(said.join()).toContain("none is read");
    expect(await told("/v1/events?usage", 8_000)).toContain("one@example.com");
    expect(said.join()).toContain("on this PC");
    expect(said.join()).not.toContain("example.com");
    // said for all: it holds for each
    on = true;
    expect(await told("/v1/events", 8_000)).toContain("one@example.com");
    on = false;
    expect(await told("/v1/events?usage", 1_500)).toEqual([]);
    // of what goes away a device without them hears no name either
    on = null;
    const quiet = (await next.fetch(new Request("http://pc/v1/events")))!.body!.getReader();
    let heard = "";
    const listening = (async () => { for (let part; !(part = await quiet.read()).done;) heard += new TextDecoder().decode(part.value); })();
    expect(await told("/v1/events?usage", 8_000)).toContain("one@example.com");
    await Bun.sleep(1_500);
    expect(heard).toContain('"type":"change"');
    expect(heard).not.toContain("example.com");
    // turned on for all, it comes to who is there already
    on = true;
    for (let tries = 0; tries < 80 && !heard.includes("one@example.com"); tries += 1) await Bun.sleep(100);
    expect(heard).toContain("one@example.com");
    await quiet.cancel();
    await listening;
  } finally { log.mockRestore(); }
}, 30_000);

there("has the hub ask where this PC cannot, one account once, and stops at a refused key", async () => {
  for (const name of [".claude", ".claude-work", ".claude-old", ".codex"]) rmSync(join(home, name), { recursive: true, force: true });
  await claude(".claude", "one", "One@example.com", "key-one", Date.now() - 1);
  await write("ovis/cliproxy.json", { url: "http://hub", management_key: "hub-key" });
  await write("ovis/cliproxy-hidden.json", { hub: null, accounts: { "claude:cliproxy:before.json": ["index:claude:7"] }, keys: ["claude:cliproxy:before.json"], blind: false });
  const files = [
    { provider: "claude", auth_index: "1", name: "one.json", email: "one@example.com" }, { provider: "codex", auth_index: "2", name: "two.json", email: "two@example.com", id_token: { chatgpt_account_id: "shop" } },
    { provider: "claude", auth_index: "3", name: "off.json", disabled: true }, { provider: "gemini", auth_index: "4" }, { provider: "claude", auth_index: "7", name: "now.json", email: "hidden@example.com" },
  ];
  // the hub's calls go out side by side: what each one asks is in its own body
  maker.mockImplementation((async (url: string, { headers, body }: { headers: Record<string, string>; body?: string }) => {
    asked.push(`${headers["authorization"]!.slice("Bearer ".length)} ${body ?? url}`);
    return Response.json(body ? { status_code: 200, body: JSON.stringify(body.includes("anthropic") ? USAGE : OTHER) } : { files });
  }) as typeof fetch);
  const hidden = (): Set<string> => new Set(["claude:cliproxy:before.json"]);
  expect(await read(new Limits(state, hidden))).toEqual(["claude|one@example.com|, session 0.25, week 0.6, week Fable 0.05", "codex|two@example.com|shop, session 0.4, week 0.1"]);
  expect(asked.every((ask) => ask.startsWith("hub-key "))).toBe(true);
  expect(asked.filter((ask) => ask.includes('"auth_index":"7"'))).toEqual([]);
  expect(asked.find((ask) => ask.includes('"auth_index":"2"'))).toContain('"chatgpt-account-id":"shop","authorization":"Bearer $TOKEN$"');

  // which account a hidden one was is lost: it may be any
  asked = [];
  expect(await read(new Limits(state, () => new Set(["claude:cliproxy:before.json", "codex:cliproxy:gone.json"])))).toEqual(["claude|one@example.com|, signed_out"]);
  expect(asked).toEqual([]);

  // hidden by its workspace, whatever else it is called now
  await write("ovis/cliproxy-hidden.json", { hub: null, accounts: { "codex:cliproxy:before.json": [JSON.stringify(["codex", JSON.stringify(["two@example.com", "shop"])])] }, keys: ["codex:cliproxy:before.json"], blind: false });
  expect(await read(new Limits(state, () => new Set(["codex:cliproxy:before.json"])))).toEqual(["hidden", "one"].map((name) => `claude|${name}@example.com|, session 0.25, week 0.6, week Fable 0.05`));
  await write("ovis/cliproxy-hidden.json", { hub: null, accounts: { "claude:cliproxy:before.json": ["index:claude:7"] }, keys: ["claude:cliproxy:before.json"], blind: false });

  // what a maker says of when to ask again comes through the hub too
  asked = [];
  maker.mockImplementation((async (url: string, { body }: { body?: string }) => {
    if (body) asked.push(body);
    return Response.json(body ? { status_code: 429, body: "", header: { "Retry-After": ["3600"] } } : { files: files.slice(1, 2) });
  }) as typeof fetch);
  const waiting = new Limits(state, hidden);
  expect(await read(waiting)).toEqual(["claude|one@example.com|, signed_out", "codex|two@example.com|shop, slow_down"]);
  later = 50 * 60_000;
  await waiting.again();
  expect(asked).toHaveLength(1);
  // another hub, which does not answer, has not those accounts
  later = 70 * 60_000;
  await write("ovis/cliproxy.json", { url: "http://other", management_key: "hub-key" });
  maker.mockImplementation((async () => { throw new Error("offline"); }) as unknown as typeof fetch);
  expect(await read(waiting)).toEqual(["claude|one@example.com|, signed_out"]);
  await write("ovis/cliproxy.json", { url: "http://hub", management_key: "hub-key" });
  later = 0;

  maker.mockImplementation((async (url: string) => { asked.push(url); return new Response("", { status: 401 }); }) as unknown as typeof fetch);
  asked = [];
  const limits = new Limits(state, hidden);
  await read(limits);
  later = 10 * 60_000;
  await read(limits);
  expect(asked).toEqual(["http://hub/v8/management/credentials"]);
});

there("leaves a maker alone also after an account was hidden, and gives nobody the numbers of somebody else", async () => {
  for (const name of [".codex", "ovis/cliproxy.json"]) rmSync(join(home, name), { recursive: true, force: true });
  await claude(".claude", "one", "one@example.com", "key-one");
  maker.mockImplementation((async (url: string, { headers }: { headers: Record<string, string> }) => { asked.push(`${headers["authorization"]!.slice("Bearer ".length)} ${url}`); return answers(url); }) as typeof fetch);
  const hidden = new Set<string>(), limits = new Limits(state, () => hidden), all = "claude|one@example.com|, session 0.25, week 0.6, week Fable 0.05";
  answers = () => Response.json(USAGE);
  expect(await read(limits)).toEqual([all]);
  answers = () => new Response("", { status: 429, headers: { "retry-after": "3600" } });
  later = 6 * 60_000;
  expect(await read(limits)).toEqual([`${all}, slow_down`]);
  hidden.add("claude:one");
  later = 8 * 60_000;
  expect(await read(limits)).toEqual([]);
  hidden.clear();
  later = 10 * 60_000;
  await limits.again();
  expect(asked).toHaveLength(2);
  // the same address, and another account
  answers = () => new Response("", { status: 500 });
  await claude(".claude", "new", "one@example.com", "key-new");
  later = 12 * 60_000;
  expect(await read(limits)).toEqual(["claude|one@example.com|, down"]);
  expect(asked.at(-1)).toStartWith("key-new ");
});

there("asks nobody to sign in again where Claude's maker refuses the numbers of a sign-in that holds, as a company's", async () => {
  for (const name of [".codex", "ovis/cliproxy.json"]) rmSync(join(home, name), { recursive: true, force: true });
  await claude(".claude", "one", "one@example.com", "key-one");
  const codex = token({ exp: real() / 1000 + 3600, "https://api.openai.com/auth": { chatgpt_account_user_id: "me__shop" }, "https://api.openai.com/profile": { email: "me@example.com" } });
  await write(".codex/auth.json", { tokens: { access_token: codex, account_id: "shop" } });
  let said = "Your organization does not allow this";
  maker.mockImplementation((async () => Response.json({ error: { message: said } }, { status: 403 })) as unknown as typeof fetch);
  const now = async (): Promise<unknown> => { const limits = new Limits(state, () => new Set()); return [await read(limits), limits.now().flatMap(({ agent, renew }) => renew ? [agent] : [])]; };
  expect(await now()).toEqual([["claude|one@example.com|, failed", "codex|me@example.com|shop, signed_out"], ["codex"]]);
  said = "OAuth token has been revoked. Please obtain a new token or refresh your existing token.";
  expect(await now()).toEqual([["claude|one@example.com|, signed_out", "codex|me@example.com|shop, signed_out"], ["claude", "codex"]]);
});

there("uses no key that was hidden while it was read, and the one that Codex has now", async () => {
  for (const name of [".claude", ".claude-work", ".claude-old", ".claude.json", "ovis/cliproxy.json"]) rmSync(join(home, name), { recursive: true, force: true });
  // it says no more than the workspace
  const of = (key: string): string => token({ key, "https://api.openai.com/auth": { chatgpt_account_id: "team" } });
  const sign = (key: string): Promise<number> => write(".codex/auth.json", { tokens: { access_token: of(key) } });
  await sign("first");
  const [account] = await codex.accounts();
  await sign("second");
  expect(await account!.key()).toEqual({ key: of("second") });
  await write(".codex/auth.json", { tokens: { access_token: of("other"), id_token: token({ email: "other@example.com" }) } });
  expect(await account!.key()).toEqual({ none: "signed_out" });
  await sign("second");
  maker.mockImplementation((async (url: string) => { asked.push(url); return Response.json(OTHER); }) as unknown as typeof fetch);
  let looks = 0;
  await read(new Limits(state, () => new Set(looks++ < 5 ? [] : ["codex:team"])));
  // the last look is after the key was read
  expect([asked, looks > 5]).toEqual([[], true]);
  expect(await read(new Limits(state, () => new Set()))).toEqual([expect.stringMatching(/^codex\|.*\|team, session 0\.4, week 0\.1$/)]);
});

there("tells two keys without a name at one place apart, and knows a hidden one at another place", async () => {
  for (const name of [".codex", ".claude", ".claude.json"]) rmSync(join(home, name), { recursive: true, force: true });
  const sign = (folder: string, key: string): Promise<number> => write(`${folder}/auth.json`, { tokens: { access_token: token({ key, "https://api.openai.com/auth": { chatgpt_account_id: "team" } }) } });
  maker.mockImplementation((async (url: string) => { asked.push(url); return answers(url); }) as unknown as typeof fetch);
  const hidden = new Set<string>(), limits = new Limits(state, () => hidden), of = (folder: string): string => `codex|${join(home, folder).toLowerCase()}|team`;
  answers = () => Response.json(OTHER);
  await sign(".codex", "mine");
  expect(await read(limits)).toEqual([`${of(".codex")}, session 0.4, week 0.1`]);
  answers = () => new Response("", { status: 500 });
  await sign(".codex", "yours");
  later = 2 * 60_000;
  expect(await read(limits)).toEqual([`${of(".codex")}, down`]);
  hidden.add(placeOf("codex", join(home, ".codex")));
  later = 4 * 60_000;
  expect(await read(limits)).toEqual([]);
  asked = [];
  rmSync(join(home, ".codex"), { recursive: true });
  await sign(".codex-b", "yours");
  later = 6 * 60_000;
  expect(await read(limits)).toEqual([]);
  expect(asked).toEqual([]);
});
