import { createHash } from "node:crypto";
import { hostname } from "node:os";
import { join } from "node:path";
import * as z from "zod/mini";
import { AGENTS, agentOf } from "../agents/index.ts";
import type { Account } from "../agents/agent.ts";
import { readJson } from "../agents/homes.ts";
import type { Limit } from "../protocol/v1.ts";

const FRESH_MS = 5 * 60_000;
/** So soon a maker is asked again where a person wants to know. */
const SOON_MS = 30_000;
/** How often it is looked who is signed in on this PC. */
const LOOK_MS = 60_000;

const Hub = z.object({ url: z.string(), management_key: z.string() });
const HubFile = z.object({
  provider: z.string(), auth_index: z.string(), name: z.nullish(z.string()), email: z.nullish(z.string()), disabled: z.nullish(z.boolean()), unavailable: z.nullish(z.boolean()),
  account_id: z.nullish(z.string()), id_token: z.nullish(z.object({ chatgpt_account_id: z.nullish(z.string()) })),
});
const HubAnswer = z.object({ status_code: z.number(), body: z.string() });
const HubHidden = z.object({ hub: z.nullish(z.string()), accounts: z.record(z.string(), z.array(z.string())), keys: z.array(z.string()), blind: z.literal(false), partial: z.nullish(z.array(z.string())) });

/** Why an account is not read now, and for how long not to ask again. */
class Fault extends Error {
  /** `quiet`: so long the maker wants to hear no more of this account, whoever asks. `status`: what it said, or would have said of a key that is none. */
  constructor(readonly problem: NonNullable<Limit["problem"]>, readonly wait = FRESH_MS, readonly quiet = 0, readonly status = 0) { super(problem); }
}
const problemOf = (status: number): NonNullable<Limit["problem"]> => status === 401 || status === 403 ? "signed_out" : status === 429 ? "slow_down" : status >= 500 ? "down" : "failed";

/** What `retry-after` says: seconds, or a date. */
const waitOf = (said: string | null): number => said === null ? 0 : (/^\s*\d+\s*$/.test(said) ? Number(said) * 1000 : Date.parse(said) - Date.now()) || 0;

/** An account, the `names` it may be hidden by, and how it is asked: with the key on this PC, or through the hub, which has the key and tells it to nobody. */
interface Source {
  agent: string; account: Pick<Account, "name" | "workspace" | "here" | "shown">; names: readonly string[]; hub: boolean;
  /** Its plan, as it stood beside the key that was used. */
  plan?: string | null;
  get(url: string, headers: Record<string, string>, body?: unknown): Promise<Response>;
}

/** What is known of an account; no `limit` where it has none. `problem`: why it was not read last, also while something stands in. */
interface Known { limit: Limit | null; problem: Limit["problem"]; next: number; soonest: number; names: readonly string[]; hub: boolean }

/** What the program showed last goes before an older reading, or none, while its maker does not answer. */
async function standIn(sources: readonly Source[], limit: Limit, problem: NonNullable<Limit["problem"]>): Promise<Limit> {
  const shown = (await Promise.all(sources.map(({ account }) => account.shown?.()))).find((told) => told && told.read >= (limit.read ?? 0));
  if (!shown) return { ...limit, problem };
  const rest = limit.windows.filter(({ span, of, resets }) => (resets === null || resets > Date.now()) && !shown.windows.some((window) => window.span === span && window.of === of));
  return { ...limit, windows: [...shown.windows, ...rest], read: shown.read, problem: null };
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
  /** The hub's key as it was refused: a hub locks out who comes with it again and again. */
  #refused = "";
  /** The hub's accounts as they were told last. */
  #files: { of: string; at: number; files: readonly unknown[] } | undefined;

  /** `folder` has the hub's address and key. `hidden` are the ids of accounts whose keys nobody may use; null: none is to be read at all. `sorted`: the ids in the order somebody put them in. */
  constructor(private readonly folder: string, private readonly hidden: () => ReadonlySet<string> | null, private readonly sorted: () => readonly string[] = () => []) {}

  now(): Limit[] {
    const hidden = this.hidden();
    if (!hidden) return [];
    if (!this.#reading && Date.now() - this.#looked >= LOOK_MS) {
      this.#looked = Date.now();
      this.#reading = this.#read().catch(() => { /* the next look finds what is wrong now */ }).finally(() => { this.#reading = null; });
    }
    const sorted = this.sorted(), place = (id: string, names: readonly string[]): number => {
      const at = sorted.findIndex((name) => names.includes(name));
      return at < 0 ? sorted.length + this.#order.indexOf(id) : at;
    };
    return [...this.#known].sort(([a, one], [b, two]) => place(a, one.names) - place(b, two.names)).flatMap(([, { limit, names }]) => limit && !this.#isHidden(names) ? [limit] : []);
  }

  /** The same, once what is being read has come. */
  async whole(): Promise<Limit[]> {
    this.now();
    await this.#reading;
    return this.now();
  }

  /** Somebody wants to know now, and waits for it. Who was asked a moment ago, or wants to be left alone, is not asked. */
  async again(): Promise<void> {
    await this.#reading;
    for (const known of this.#known.values()) if (known.soonest <= Date.now()) known.next = 0;
    this.#looked = 0;
    await this.whole();
  }

  /** Asked anew before every use of a key: a person may hide an account while it is read. */
  #isHidden(names: readonly string[]): boolean {
    const hidden = this.hidden();
    return !hidden || names.some((name) => hidden.has(name));
  }

  async #read(): Promise<void> {
    const [own, hub] = await Promise.all([this.#own(), this.#hub().catch(() => null)]);
    const accounts = new Map<string, Source[]>();
    for (const source of [...own, ...hub ?? []]) {
      const { name, workspace, here } = source.account, one = `${source.agent}|${name.toLowerCase()}|${workspace ?? ""}${here ? `|${hostname()}` : ""}`;
      accounts.set(one, [...accounts.get(one) ?? [], source]);
    }
    // a hub that does not answer has not lost its accounts
    for (const [id, known] of this.#known) {
      if (accounts.has(id)) continue;
      if (hub || !known.hub) this.#known.delete(id);
      else this.#known.set(id, { ...known, limit: known.limit && { ...known.limit, problem: "hub" }, problem: "hub", next: known.soonest });
    }
    this.#order = [...new Set([...accounts.keys(), ...this.#known.keys()])];
    await Promise.all([...accounts].map(async ([id, sources]) => {
      const { agent, account } = sources[0]!, names = sources.flatMap((source) => source.names), before = this.#known.get(id), from = { names, hub: sources.every((source) => source.hub) };
      if (this.#isHidden(names)) return this.#known.delete(id);
      if (before && before.next > Date.now()) {
        if (before.limit && before.problem) before.limit = await standIn(sources, before.limit, before.problem);
        return;
      }
      const limit: Limit = { kind: "limit", id, agent, account: account.name, plan: null, read: null, windows: [], extra: null, ...before?.limit, problem: null };
      let problem: Limit["problem"] = null, wait = 0, quiet = SOON_MS;
      for (const source of sources) {
        try {
          const left = await agentOf(agent)!.limits!.read(async (url, headers = {}, body) => {
            if (this.#isHidden(names)) throw new Fault("failed");
            const answer = await source.get(url, { accept: "application/json", "user-agent": "ovis", ...headers }, body).catch((error: Error) => {
              throw error instanceof Fault ? error : new Fault(source.hub ? "hub" : error.name === "TimeoutError" ? "timeout" : "offline", LOOK_MS);
            });
            if (answer.ok) return await answer.json();
            const said = waitOf(answer.headers.get("retry-after"));
            throw new Fault(problemOf(answer.status), Math.max(FRESH_MS, said), said || (answer.status === 429 ? FRESH_MS : 0), answer.status);
          }, { ...source.account, ids: source.names });
          const { name, ids = [], ...numbers } = left ?? {};
          this.#known.set(id, {
            ...from, names: [...names, ...ids], problem: null, next: Date.now() + FRESH_MS, soonest: Date.now() + SOON_MS,
            limit: left && { ...limit, spare: undefined, ...numbers, account: name ?? limit.account, plan: left.plan ?? source.plan ?? null, read: Date.now() },
          });
          return;
        } catch (error) {
          const fault = error instanceof Fault ? error : new Fault("unreadable");
          problem = fault.problem;
          wait = Math.max(wait, fault.wait);
          quiet = Math.max(quiet, fault.quiet);
          // the account has had enough, by whichever key
          if (fault.status === 429) break;
        }
      }
      this.#known.set(id, { ...from, limit: await standIn(sources, limit, problem!), problem, next: Date.now() + wait, soonest: Date.now() + quiet });
    }));
  }

  /** The accounts that the programs on this PC are signed in to. */
  async #own(): Promise<Source[]> {
    const hidden = (names: readonly string[]): boolean => this.#isHidden(names);
    const found = await Promise.all(AGENTS.map(async ({ id, limits }) => (await limits?.accounts() ?? []).map((account): Source => ({
      agent: id, account, names: account.ids, hub: false,
      async get(url, headers, body) {
        const key = await account.key();
        // nobody was asked: as soon as somebody signs in again, it is read
        if ("none" in key) throw new Fault(key.none, LOOK_MS, 0, key.none === "signed_out" ? 401 : 0);
        if (hidden(account.ids)) throw new Fault("failed");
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
  async #hub(): Promise<Source[]> {
    const hub = await readJson(join(this.folder, "cliproxy.json"), Hub);
    if (!hub) return [];
    const secret = `${hub.url}\0${hub.management_key}`;
    const call = async (path: string, body?: unknown): Promise<unknown> => {
      if (this.#refused === secret) throw new Fault("hub");
      const answer = await fetch(`${hub.url}/v8/management${path}`, {
        method: body ? "POST" : "GET", ...body ? { body: JSON.stringify(body) } : {}, redirect: "error", signal: AbortSignal.timeout(15_000),
        headers: { "content-type": "application/json", authorization: `Bearer ${hub.management_key}` },
      });
      if (answer.status === 401 || answer.status === 403) this.#refused = secret;
      if (!answer.ok) throw new Fault("hub");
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
      const other = !!written?.hub && written.hub !== createHash("sha256").update(secret).digest("hex");
      return Object.entries(written?.accounts ?? {}).map(([name, marks]) => [name, marks.filter((mark) => !(other && mark.startsWith("index:")))]);
    };
    if (!await marked()) return [];
    if (this.#files?.of !== secret || Date.now() - this.#files.at >= FRESH_MS) this.#files = { of: secret, at: Date.now(), files: z.object({ files: z.array(z.unknown()) }).parse(await call("/credentials")).files };
    // somebody may have hidden one while the hub answered
    const moved = await marked();
    if (!moved) return [];
    return this.#files.files.flatMap((file): Source[] => {
      const { data } = HubFile.safeParse(file);
      if (!data || data.disabled || !agentOf(data.provider)?.limits?.inHub) return [];
      const { provider: agent, auth_index: index, email } = data, name = email ?? data.name ?? index;
      const id = `${agent}:cliproxy:${encodeURIComponent(data.name ?? index)}`, workspace = agent === "codex" ? data.id_token?.chatgpt_account_id ?? data.account_id ?? null : null;
      const marks = [`email:${agent}:${email}`, `index:${agent}:${index}`];
      return [{
        agent, account: { name, workspace }, hub: true, names: [id, ...moved.filter(([, own]) => own.some((mark) => marks.includes(mark))).map(([key]) => key)],
        async get(url, header) {
          if (data.unavailable) throw new Fault("hub");
          const answer = HubAnswer.parse(await call("/requests/api-call", { auth_index: index, method: "GET", url, header: { ...header, authorization: "Bearer $TOKEN$" } }));
          return new Response(answer.body, { status: answer.status_code });
        },
      }];
    });
  }
}
