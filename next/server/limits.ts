import { hostname } from "node:os";
import { join } from "node:path";
import * as z from "zod/mini";
import { AGENTS, agentOf } from "../agents/index.ts";
import type { Account } from "../agents/agent.ts";
import { digestOf, named, readJson } from "../agents/homes.ts";
import { momentOf, numberOf, shareOf, spanOf } from "../agents/numbers.ts";
import { Limit } from "../protocol/v1.ts";
import { writePrivate } from "./private.ts";

const FRESH_MS = 5 * 60_000;
/** So soon a maker is asked again where a person wants to know. */
const SOON_MS = 30_000;
/** How often it is looked who is signed in on this PC. */
const LOOK_MS = 60_000;
const OLD_MS = 6 * 3_600_000;
const RECENT_MS = 3_600_000;

const Hub = z.object({ url: z.string(), management_key: z.string() });
/** What a hub tells in another way counts as not told, and does not lose the account. */
const told = <Schema extends z.ZodMiniType>(schema: Schema) => z.catch(z.nullish(schema), null);
const HubQuota = z.object({ observed_at: told(z.string()), signals: told(z.record(z.string(), z.string())) });
const HubCooldown = z.object({ scope: told(z.string()), reason: told(z.string()), retry_at: told(z.string()) });
const HubFile = z.object({
  provider: z.string(), auth_index: z.string(), name: told(z.string()), email: told(z.string()), disabled: told(z.boolean()), unavailable: told(z.boolean()),
  status: told(z.string()), status_message: told(z.string()), next_retry_after: told(z.string()), cooldowns: told(z.array(HubCooldown)), quota: told(HubQuota),
  account_id: told(z.string()), id_token: told(z.object({ chatgpt_account_id: told(z.string()) })),
});
const HubAnswer = z.object({ status_code: z.number(), body: z.string(), header: z.nullish(z.record(z.string(), z.array(z.string()))) });
const HubHidden = z.object({ hub: z.nullish(z.string()), accounts: z.record(z.string(), z.array(z.string())), keys: z.array(z.string()), blind: z.literal(false), partial: z.nullish(z.array(z.string())) });
/** Kept on disk by digest only — never an address, key or hub URL. */
const SavedEntry = z.object({
  whose: z.array(z.string()), plan: Limit.shape.plan, read: Limit.shape.read, windows: Limit.shape.windows, extra: Limit.shape.extra, spare: Limit.shape.spare,
  next: z.number(), soonest: z.number(), problem: z.optional(Limit.shape.problem), until: Limit.shape.until,
});
const Saved = z.record(z.string(), SavedEntry);

const AUTH_ERROR = /\b(?:unauthori[sz]ed|invalid_grant|token expired|refresh token)\b|auth token (?:refresh failed|not found)/i;
const KEEP_PROBLEM = new Set<NonNullable<Limit["problem"]>>(["resting", "signed_out", "hub_signed_out", "hub_down", "locked"]);
function hubState(data: z.infer<typeof HubFile>): { auth?: true; resting?: { until: number | undefined } } {
  if (!data.unavailable) return {};
  const reasons = (data.cooldowns ?? []).map(({ reason }) => reason);
  if (reasons.some((one) => one === "unauthorized" || one === "invalid_grant") || AUTH_ERROR.test(data.status_message ?? "")) return { auth: true };
  if (!reasons.some((one) => one === "credential_quota" || one === "quota") && !/\bquota\b/i.test(data.status_message ?? "")) return {};
  const times = [data.next_retry_after, ...(data.cooldowns ?? []).map(({ retry_at }) => retry_at)].map(momentOf).filter((at): at is number => at !== null && at > Date.now());
  return { resting: { until: times.length > 0 ? Math.min(...times) : undefined } };
}

/** What the hub itself noted from upstream headers passing through it, without asking the usage endpoint. */
function hubShown(agent: string, quota: z.infer<typeof HubQuota> | null | undefined): { windows: Limit["windows"]; read: number; plan: string | null } | null {
  const read = momentOf(quota?.observed_at) ?? 0;
  if (!quota?.signals || !read || Date.now() - read >= OLD_MS) return null;
  const map = new Map(Object.entries(quota.signals).map(([key, value]) => [key.toLowerCase(), value]));
  const windows: Limit["windows"] = [];
  const push = (span: Limit["windows"][number]["span"], used: number | null, resets: number | null): void => {
    if (used !== null && (resets === null || resets > Date.now())) windows.push({ span, of: null, used, resets });
  };
  if (agent === "claude") {
    for (const [span, tag] of [["session", "5h"], ["week", "7d"]] as const) {
      const raw = numberOf(map.get(`anthropic-ratelimit-unified-${tag}-utilization`));
      push(span, raw === null ? null : raw > 1 ? shareOf(raw) : Math.min(1, Math.max(0, raw)), momentOf(map.get(`anthropic-ratelimit-unified-${tag}-reset`)));
    }
  } else if (agent === "codex") {
    for (const [part, fallback] of [["primary", 300], ["secondary", 10_080]] as const) {
      const used = numberOf(map.get(`x-codex-${part}-used-percent`)), mins = numberOf(map.get(`x-codex-${part}-window-minutes`)) ?? fallback;
      const after = numberOf(map.get(`x-codex-${part}-reset-after-seconds`)), resets = momentOf(map.get(`x-codex-${part}-reset-at`)) ?? (after !== null && after > 0 ? read + after * 1000 : null);
      push(spanOf(mins * 60), used === null ? null : shareOf(used), resets);
    }
  }
  return windows.length > 0 ? { windows, read, plan: named(map.get("x-codex-plan-type")) } : null;
}

/** Why an account is not read now, and for how long not to ask again. */
class Fault extends Error {
  /** `quiet`: so long the maker wants to hear no more of this account, whoever asks. `status`: what it said, or would have said of a key that is none. */
  constructor(readonly problem: NonNullable<Limit["problem"]>, readonly wait = FRESH_MS, readonly quiet = 0, readonly status = 0) { super(problem); }
}
/** `isOver`: a 403 is of a sign-in that is over. */
const problemOf = (status: number, isOver: boolean): NonNullable<Limit["problem"]> => status === 401 || (status === 403 && isOver) ? "signed_out" : status === 429 ? "slow_down" : status >= 500 ? "down" : "failed";

/** What went wrong, without what it was about: that may be an address. */
const kindOf = (error: unknown): string => error instanceof Fault ? error.problem : error instanceof Error ? error.name : typeof error;

/** What `retry-after` says: seconds, or a date. */
const waitOf = (said: string | null): number => said === null ? 0 : (/^\s*\d+\s*$/.test(said) ? Number(said) * 1000 : Date.parse(said) - Date.now()) || 0;

/** An account, the `names` it may be hidden by, and how it is asked: with the key on this PC, or through the hub, which has the key and tells it to nobody. */
interface Source {
  agent: string; account: Pick<Account, "name" | "workspace" | "here" | "shown" | "renew">; names: readonly string[]; hub: boolean;
  /** By any of these it is still the same one, where its names are others now. */
  whose: readonly string[];
  /** Its plan, as it stood beside the key that was used. */
  plan?: string | null;
  /** Set when the hub set this account aside while its limit is used up. */
  resting?: { until: number | undefined };
  /** `check` throws where the account was hidden meanwhile, by whichever name. */
  get(check: () => void, url: string, headers: Record<string, string>, body?: unknown): Promise<Response>;
}

/** What is known of an account; no `limit` where it has none. `problem`: why it was not read last, also while something stands in. */
interface Known {
  limit: Limit | null;
  /** The same as its maker told it last, without what stands in. */
  last: Limit | null;
  problem: Limit["problem"]; until?: number | undefined; next: number; soonest: number; names: readonly string[]; whose: readonly string[];
  /** What it may be hidden by besides, as its maker said. */
  told: readonly string[];
  /** The hub that has it too, by its address and key. */
  hub: string | null;
  /** Nobody is signed in to it any more. It is known on only for how long its maker is to be left alone. */
  gone: boolean;
}

/** The newest reading of an account that actually holds numbers, whether from its maker or a passive source. */
const keptOf = ({ last, limit }: Pick<Known, "last" | "limit">): Limit | null =>
  limit && (limit.read ?? 0) >= (last?.read ?? 0) && (limit.windows.length > 0 || limit.extra !== null || !!limit.spare) ? limit : last ?? limit;

/** Merges passive windows over older ones from `old`, keeping non-expired windows that the passive source omits. */
function mergeShown(limit: Limit, shown: { windows: Limit["windows"]; read: number }, old: Limit): Limit {
  const rest = old.windows.map((window) => ({ ...window, read: window.read ?? old.read ?? 0 })).filter(({ span, of, resets }) => (resets === null || resets > Date.now()) && !shown.windows.some((window) => window.span === span && window.of === of));
  return { ...limit, windows: [...shown.windows, ...rest], read: shown.read };
}

/** What the program showed last goes before an older reading, or none, while its maker does not answer. */
async function standIn(sources: readonly Source[], limit: Limit, problem: NonNullable<Limit["problem"]>, before?: Limit | null): Promise<Limit> {
  const shown = (await Promise.all(sources.flatMap(({ account }) => account.shown ? [account.shown()] : []))).find((told) => told && told.read >= (limit.read ?? 0));
  if (!shown) return { ...limit, problem };
  // what the line does not say is as old as it was, also where an earlier line said it
  const keep = KEEP_PROBLEM.has(problem);
  return { ...mergeShown(limit, shown, before ?? limit), problem: keep ? problem : null, ...keep ? {} : { until: undefined } };
}

/**
 * What is left of each account's allowance. Nobody waits for it: `now` tells what is known and has the makers asked where
 * that is five minutes old, so nobody is asked while nobody looks. An account is never asked with a key that Ovis renewed.
 */
export class Limits {
  #known = new Map<string, Known>();
  /** The accounts as their agents stand, whoever answered first. */
  #order: readonly string[] = [];
  #looked = 0;
  #reading: Promise<void> | null = null;
  /** What the log was told last. */
  #said = "";
  /** The hub's key as it was refused: a hub locks out who comes with it again and again. */
  #refused = "";
  /** The hub there is now, by its address and key. */
  #hubNow: string | null = null;
  #asking: Promise<void> | null = null;
  /** The names under which somebody was hidden, by whose they were: hidden they stay under another name too. */
  #hiders = new Map<string, readonly string[]>();
  /** Last readings and maker backoff times persisted by digest across restarts. */
  #saved = new Map<string, z.infer<typeof SavedEntry>>();
  #loaded: Promise<void> | null = null;
  #written = "";

  /** `folder` has the hub's address and key. `hidden` are the ids of accounts whose keys nobody may use; null: none is to be read at all. `sorted`: the ids in the order somebody put them in. */
  constructor(private readonly folder: string, private readonly hidden: () => ReadonlySet<string> | null, private readonly sorted: () => readonly string[] = () => []) {}

  #load(): Promise<void> {
    return this.#loaded ??= readJson(join(this.folder, "next-limits.json"), Saved).then((data) => {
      for (const [key, entry] of Object.entries(data ?? {})) this.#saved.set(key, entry);
    });
  }

  #restore(id: string, agent: string, account: Source["account"], who: readonly string[]): Known | undefined {
    const saved = this.#saved.get(digestOf(id));
    if (!saved || !who.some((one) => saved.whose.includes(digestOf(one)))) return undefined;
    const has = saved.read !== null || saved.windows.length > 0 || saved.extra !== null || saved.spare !== undefined;
    if (!has && saved.soonest <= Date.now()) return undefined;
    const last: Limit = { kind: "limit", id, agent, account: account.name, plan: saved.plan, read: saved.read, windows: saved.windows, extra: saved.extra, ...saved.spare ? { spare: saved.spare } : {}, problem: null };
    const problem = saved.problem ?? null, until = saved.until;
    return { limit: { ...last, problem, ...until ? { until } : {} }, last, problem, until, next: saved.next, soonest: saved.soonest, names: [], whose: who, told: [], hub: null, gone: false };
  }

  #save(): void {
    const now = Date.now(), out: Record<string, z.infer<typeof SavedEntry>> = {};
    for (const [key, entry] of this.#saved) if (entry.soonest > now || (entry.read !== null && now - entry.read < 30 * 86_400_000)) out[key] = entry;
    for (const [id, known] of this.#known) {
      const kept = keptOf(known), { whose, next, soonest, problem, until } = known;
      const has = !!kept && (kept.read !== null || kept.windows.length > 0 || kept.extra !== null || !!kept.spare);
      // never cache an empty failure that has no maker-requested backoff
      if (!has && soonest <= now + SOON_MS) continue;
      const key = digestOf(id);
      out[key] = {
        whose: whose.map(digestOf), plan: kept?.plan ?? null, read: kept?.read ?? null, windows: kept?.windows ?? [], extra: kept?.extra ?? null,
        ...kept?.spare ? { spare: kept.spare } : {}, next, soonest, ...problem ? { problem } : {}, ...until ? { until } : {},
      };
      this.#saved.set(key, out[key]!);
    }
    const text = JSON.stringify(out);
    if (text === this.#written) return;
    this.#written = text;
    try { writePrivate(join(this.folder, "next-limits.json"), text); } catch { /* folder missing or read-only */ }
  }

  now(): Limit[] {
    const hidden = this.hidden();
    if (!hidden) {
      this.#say("none is read: usage is off, no device that listens shows it, or the list of removed accounts cannot be read");
      // whoever wants it next need not wait
      this.#looked = 0;
      return [];
    }
    if (!this.#reading && Date.now() - this.#looked >= LOOK_MS) {
      this.#looked = Date.now();
      this.#reading = this.#read().catch((error: unknown) => this.#say(`could not be read (${kindOf(error)})`)).finally(() => { this.#reading = null; });
    }
    const sorted = this.sorted(), place = (id: string, names: readonly string[]): number => {
      const at = sorted.findIndex((name) => names.includes(name));
      return at < 0 ? sorted.length + this.#order.indexOf(id) : at;
    };
    return [...this.#known].sort(([a, one], [b, two]) => place(a, one.names) - place(b, two.names)).flatMap(([, { limit, names, told, whose, gone }]) => limit && !gone && !this.#isHidden([...names, ...told, ...whose.flatMap((one) => this.#hiders.get(one) ?? [])]) ? [limit] : []).map((limit, place) => ({ ...limit, place }));
  }

  /** The same, once what is being read has come. */
  async whole(): Promise<Limit[]> {
    this.now();
    await this.#reading;
    return this.now();
  }

  /** Somebody wants to know now, and waits for it. Who was asked a moment ago, or wants to be left alone, is not asked. */
  again(): Promise<void> {
    return this.#asking ??= this.#askAgain().finally(() => { this.#asking = null; });
  }

  async #askAgain(): Promise<void> {
    await this.#reading;
    await this.#load();
    for (const known of [...this.#known.values(), ...this.#saved.values()]) if (known.soonest <= Date.now()) known.next = 0;
    this.#looked = 0;
    await this.whole();
  }

  /** Tells the log how it stands, once until it stands otherwise. Never a name, an address or a key: only how many. */
  #say(text: string): void {
    if (text !== this.#said) console.warn(`limits: ${text}`);
    this.#said = text;
  }

  /** Asked anew before every use of a key: a person may hide an account while it is read. */
  #isHidden(names: readonly string[]): boolean {
    const hidden = this.hidden();
    return !hidden || names.some((name) => hidden.has(name));
  }

  async #read(): Promise<void> {
    await this.#load();
    const notes: string[] = [];
    const [own, hub] = await Promise.all([this.#own(notes), this.#hub(notes).catch((error: unknown) => void notes.push(`the hub does not tell (${kindOf(error)})`))]);
    const accounts = new Map<string, Source[]>();
    for (const source of [...own, ...hub ?? []]) {
      const { name, workspace, here } = source.account, one = `${source.agent}|${name.toLowerCase()}|${workspace ?? ""}${here ? `|${hostname()}` : ""}`;
      accounts.set(one, [...accounts.get(one) ?? [], source]);
    }
    // a hub that does not answer has not lost its accounts
    for (const [id, known] of this.#known) {
      if (accounts.has(id)) continue;
      if (hub || known.hub === null || known.hub !== this.#hubNow) {
        if (known.soonest <= Date.now()) this.#known.delete(id);
        else known.gone = true;
      } else {
        const base = keptOf(known);
        this.#known.set(id, { ...known, limit: base && { ...base, problem: "hub_down", until: undefined }, problem: "hub_down", until: undefined, next: known.soonest });
      }
    }
    this.#order = [...new Set([...accounts.keys(), ...this.#known.keys()])];
    await Promise.all([...accounts].map(async ([id, sources]) => {
      const { agent, account } = sources[0]!, own = sources.flatMap((source) => source.names), who = sources.flatMap((source) => source.whose), kept = this.#known.get(id) ?? this.#restore(id, agent, account, who);
      // somebody else, by the same address: neither the numbers nor the wait are theirs
      const before = kept && who.some((one) => kept.whose.includes(one)) ? kept : undefined, hasHub = sources.some((source) => source.hub) || (!hub && before?.hub === this.#hubNow);
      const names = [...new Set([...own, ...hasHub && !hub ? before?.names ?? [] : []])], whose = [...new Set([...who, ...hasHub && !hub ? before?.whose ?? [] : []])], from = { names, whose, told: before?.told ?? [], hub: hasHub ? this.#hubNow : null, gone: false };
      const isHidden = (): boolean => this.#isHidden([...names, ...from.told, ...whose.flatMap((one) => this.#hiders.get(one) ?? [])]), check = (): void => { if (isHidden()) throw new Fault("failed"); };
      for (const source of sources) {
        const by = source.names.filter((name) => this.#isHidden([name]));
        if (by.length > 0) for (const one of source.whose) this.#hiders.set(one, by);
      }
      if (before) { Object.assign(before, from); this.#known.set(id, before); }
      else this.#known.delete(id);
      // what is known of a hidden one stays here unseen, with how long its maker is to be left alone
      if (isHidden()) return;
      const resting = sources.find((source) => source.resting)?.resting;
      if (before && before.next > Date.now()) {
        const { last, limit } = before;
        // it can be signed in to again only where it still is
        if (last?.renew && !sources.some(({ account }) => account.renew === last.renew)) Object.assign(before, { last: { ...last, renew: undefined }, limit: limit && { ...limit, renew: undefined } });
        if (resting && (!before.problem || before.problem === "resting")) Object.assign(before, { problem: "resting", until: resting.until });
        else if (!resting && before.problem === "resting") Object.assign(before, { problem: null, until: undefined, limit: before.last });
        if (before.last && before.problem) before.limit = await standIn(sources, { ...before.last, ...before.until ? { until: before.until } : { until: undefined } }, before.problem, before.limit);
        return;
      }
      // fresh passive numbers (status line, Codex rollout, hub headers) skip an extra usage poll when the last full read is recent
      if (before && before.next > 0 && before.last?.read && Date.now() - before.last.read < RECENT_MS && !resting) {
        const passive = (await Promise.all(sources.flatMap(({ account }) => account.shown ? [account.shown()] : []))).find((told) => told && Date.now() - told.read < FRESH_MS && told.read > before.last!.read!);
        if (passive) { Object.assign(before, { limit: { ...mergeShown(before.last, passive, before.limit ?? before.last), problem: null, until: undefined }, problem: null, until: undefined, next: passive.read + FRESH_MS }); return; }
      }
      const limit: Limit = { kind: "limit", id, agent, account: account.name, plan: null, read: null, windows: [], extra: null, ...before?.last, problem: null, until: undefined, renew: undefined };
      limit.plan ??= sources.find((source) => source.plan)?.plan ?? null;
      let problem: Limit["problem"] = null, wait = 0, quiet = 0, hasNone = false, renew: string | undefined;
      for (const source of sources) {
        try {
          const left = await agentOf(agent)!.limits!.read(async (url, headers = {}, body) => {
            check();
            const answer = await source.get(check, url, { accept: "application/json", "user-agent": "ovis", ...headers }, body).catch((error: Error) => {
              if (!(error instanceof Fault)) quiet = Math.max(quiet, SOON_MS);
              throw error instanceof Fault ? error : new Fault(source.hub ? "hub_down" : error.name === "TimeoutError" ? "timeout" : "offline", LOOK_MS);
            });
            // where there was no key nobody was asked, and it may be tried again as soon as somebody signs in
            quiet = Math.max(quiet, SOON_MS);
            if (answer.ok) return await answer.json();
            const said = waitOf(answer.headers.get("retry-after")) || (answer.status === 429 ? FRESH_MS : 0);
            // also where the reader can do without this answer
            quiet = Math.max(quiet, said);
            const { revoked } = agentOf(agent)!.limits!, kind = problemOf(answer.status, !revoked || (answer.status === 403 && revoked.test(await answer.text().catch(() => ""))));
            throw new Fault(source.hub && kind === "signed_out" ? "hub_signed_out" : kind, Math.max(FRESH_MS, said), said, answer.status);
          }, { ...source.account, ids: source.names }, check);
          // this key has none of it, and another one of the same account may
          if (!left) { hasNone = true; if (quiet > SOON_MS) break; continue; }
          const { name, ids, ...numbers } = left;
          const clean: Limit = { ...limit, spare: undefined, ...numbers, account: name ?? account.name, plan: left.plan ?? source.plan ?? null, read: Date.now(), problem: null, until: undefined };
          const state = source.resting ? "resting" : null, until = source.resting?.until;
          this.#known.set(id, { ...from, limit: state ? { ...clean, problem: state, ...until ? { until } : {} } : clean, last: clean, told: ids ?? from.told, problem: state, until, next: Date.now() + Math.max(FRESH_MS, quiet), soonest: Date.now() + quiet });
          return;
        } catch (error) {
          const fault = error instanceof Fault ? error : new Fault("unreadable");
          problem = fault.problem;
          if (problem === "signed_out") renew ??= source.account.renew;
          wait = Math.max(wait, fault.wait);
          // its maker has had enough, by whichever key
          if (fault.quiet > 0) break;
        }
      }
      if (hasNone) this.#known.set(id, { ...from, limit: null, last: null, problem: null, next: Date.now() + Math.max(FRESH_MS, quiet), soonest: Date.now() + quiet });
      else {
        let until: number | undefined;
        if (resting && problem !== "hub_signed_out" && problem !== "hub_down" && problem !== "signed_out") { problem = "resting"; until = resting.until; }
        else if (problem === "slow_down") until = Date.now() + Math.max(wait, quiet);
        const last: Limit = problem === "signed_out" && renew ? { ...limit, renew } : limit;
        const shown = await standIn(sources, { ...last, ...until ? { until } : {} }, problem!, before?.limit);
        this.#known.set(id, { ...from, limit: shown, last, problem, until, next: Date.now() + wait, soonest: Date.now() + quiet });
      }
    }));
    this.#save();
    const hidden = [...accounts.values()].filter((sources) => this.#isHidden(sources.flatMap(({ names }) => names))).length, problems = [...this.#known.values()].flatMap(({ limit, gone }) => gone ? [] : limit?.problem ?? []);
    this.#say([
      `${accounts.size} found, ${own.length} on this PC and ${hub?.length ?? 0} in the hub`, `${hidden} hidden`,
      ...[...new Set(problems)].sort().map((problem) => `${problems.filter((one) => one === problem).length} ${problem}`), ...notes.sort(),
    ].join("; "));
  }

  /** The accounts that the programs on this PC are signed in to. */
  async #own(notes: string[]): Promise<Source[]> {
    const found = await Promise.all(AGENTS.map(async ({ id, limits }) => (await limits?.accounts().catch((error: unknown) => void notes.push(`${id} cannot be looked through (${kindOf(error)})`)) ?? []).map((account): Source => ({
      agent: id, account, names: account.ids, whose: [account.whose ?? account.ids[0]!], hub: false,
      async get(check, url, headers, body) {
        const key = await account.key();
        // nobody was asked: as soon as somebody signs in again, it is read
        if ("none" in key) throw new Fault(key.none, LOOK_MS, 0, key.none === "signed_out" ? 401 : 0);
        check();
        this.plan = key.plan ?? null;
        return await fetch(url, {
          ...body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }, redirect: "error", signal: AbortSignal.timeout(15_000),
          headers: { ...body === undefined ? {} : { "content-type": "application/json" }, ...headers, authorization: `${key.as ?? "Bearer"} ${key.key}` },
        });
      },
    }))));
    return found.flat();
  }

  /** The accounts of the hub (CLIProxyAPI), which asks in our place. None where there is no hub. */
  async #hub(notes: string[]): Promise<Source[]> {
    const hub = await readJson(join(this.folder, "cliproxy.json"), Hub), secret = hub && `${hub.url}\0${hub.management_key}`;
    this.#hubNow = secret;
    if (!hub || !secret) return [];
    const call = async (path: string, body?: unknown): Promise<unknown> => {
      if (this.#refused === secret) throw new Fault("hub_down");
      const answer = await fetch(`${hub.url}/v8/management${path}`, {
        method: body ? "POST" : "GET", ...body ? { body: JSON.stringify(body) } : {}, redirect: "error", signal: AbortSignal.timeout(15_000),
        headers: { "content-type": "application/json", authorization: `Bearer ${hub.management_key}` },
      });
      if (answer.status === 401 || answer.status === 403) { this.#refused = secret; throw new Fault("hub_down"); }
      if (!answer.ok) throw new Fault(body && AUTH_ERROR.test(await answer.text().catch(() => "")) ? "hub_signed_out" : body ? "hub" : "hub_down");
      return await answer.json();
    };
    /**
     * By which marks the hidden accounts are known: a file may have got another name since. Null where any of them may be
     * a hidden one, as it is lost which that was, or where none is to be read.
     */
    const marked = async (): Promise<[name: string, marks: string[]][] | null> => {
      const written = await readJson(join(this.folder, "cliproxy-hidden.json"), HubHidden), hidden = this.hidden();
      if (!hidden || [...hidden].some((key) => key.includes(":cliproxy:") && (!written?.keys.includes(key) || written.partial?.some((one) => one === key || one === "*")))) return null;
      // another hub counts its accounts anew
      const other = !!written?.hub && written.hub !== digestOf(secret);
      return Object.entries(written?.accounts ?? {}).map(([name, marks]) => [name, marks.filter((mark) => !(other && mark.startsWith("index:")))]);
    };
    const isHidden = (names: readonly string[]): boolean => this.#isHidden(names);
    const unknown = (): Source[] => { notes.push("the hub's are left out: which of them are hidden is not known"); return []; };
    if (!await marked()) return unknown();
    // asked anew each time: it gives an index that is free to somebody else
    const { files } = z.object({ files: z.array(z.unknown()) }).parse(await call("/credentials"));
    // somebody may have hidden one while the hub answered
    const moved = await marked();
    if (!moved) return unknown();
    return files.flatMap((file): Source[] => {
      const { data } = HubFile.safeParse(file);
      if (!data || data.disabled || !agentOf(data.provider)?.limits?.inHub) return [];
      const { provider: agent, auth_index: index, email } = data, name = email ?? data.name ?? index;
      const id = `${agent}:cliproxy:${encodeURIComponent(data.name ?? index)}`, of = data.id_token?.chatgpt_account_id ?? named(data.account_id), workspace = agent === "codex" ? of : null;
      const noted = hubShown(agent, data.quota), state = hubState(data);
      // as the host writes them down
      const marks = [`email:${agent}:${email}`, `index:${agent}:${index}`, JSON.stringify([agent, JSON.stringify([email ?? null, of])])];
      const namesIn = (written: [name: string, marks: string[]][]): string[] => [id, ...written.filter(([, own]) => own.some((mark) => marks.includes(mark))).map(([key]) => key)];
      return [{
        agent, account: { name, workspace, ...noted ? { shown: () => Promise.resolve({ windows: noted.windows, read: noted.read }) } : {} }, hub: true, plan: noted?.plan ?? null,
        ...state.resting ? { resting: state.resting } : {},
        names: namesIn(moved), whose: email || of ? marks.filter((mark) => email || !mark.startsWith("email:")) : [marks[1]!],
        async get(check, url, header) {
          if (state.auth) throw new Fault("hub_signed_out");
          // somebody may have hidden it under the name it had before
          const written = await marked();
          if (!written || isHidden(namesIn(written))) throw new Fault("failed");
          check();
          const answer = HubAnswer.parse(await call("/requests/api-call", { auth_index: index, method: "GET", url, header: { ...header, authorization: "Bearer $TOKEN$" } }));
          return new Response(answer.body, { status: answer.status_code, headers: Object.entries(answer.header ?? {}).filter(([name]) => name.toLowerCase() === "retry-after").map(([name, [value]]) => [name, value ?? ""]) });
        },
      }];
    });
  }
}
