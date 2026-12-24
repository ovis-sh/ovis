import { join } from "node:path";
import * as z from "zod/mini";
import { AGENTS, agentOf } from "../agents/index.ts";
import type { Account } from "../agents/agent.ts";
import { readJson } from "../agents/homes.ts";
import type { Limit } from "../protocol/v1.ts";

const FRESH_MS = 5 * 60_000;
/** How often it is looked who is signed in on this PC. */
const LOOK_MS = 60_000;

const Hub = z.object({ url: z.string(), management_key: z.string() });
const HubFile = z.object({
  provider: z.string(), auth_index: z.string(), name: z.nullish(z.string()), email: z.nullish(z.string()), disabled: z.nullish(z.boolean()), unavailable: z.nullish(z.boolean()),
  account_id: z.nullish(z.string()), id_token: z.nullish(z.object({ chatgpt_account_id: z.nullish(z.string()) })),
});
const HubAnswer = z.object({ status_code: z.number(), body: z.string() });
const HubHidden = z.object({ accounts: z.record(z.string(), z.array(z.string())), keys: z.array(z.string()), blind: z.literal(false), partial: z.nullish(z.array(z.string())) });

/** Why an account is not read now, and for how long not to ask again. */
class Fault extends Error {
  constructor(readonly problem: NonNullable<Limit["problem"]>, readonly waitMs = FRESH_MS) { super(problem); }
}

/** An account, the `names` it may be hidden by, and how it is asked: with the key on this PC, or through the hub, which has the key and tells it to nobody. */
interface Source { agent: string; account: Pick<Account, "name" | "workspace">; names: readonly string[]; hub: boolean; get(url: string, headers: Record<string, string>): Promise<Response> }

/**
 * What is left of each account's allowance. Nobody waits for it: `now` tells what is known and has the makers asked where
 * that is five minutes old, so nobody is asked while nobody looks. An account is never asked with a key that Ovis renewed.
 */
export class Limits {
  #known = new Map<string, { limit: Limit; next: number; names: readonly string[]; hub: boolean }>();
  #looked = 0;
  #reading = false;
  /** The hub's key as it was refused: a hub locks out who comes with it again and again. */
  #refused = "";
  /** The hub's accounts as they were told last. */
  #files: { of: string; at: number; files: readonly unknown[] } | undefined;

  /** `folder` has the hub's address and key. `hidden` are the ids of accounts whose keys nobody may use; null: none is to be read at all. */
  constructor(private readonly folder: string, private readonly hidden: () => ReadonlySet<string> | null) {}

  now(): Limit[] {
    const hidden = this.hidden();
    if (!hidden) return [];
    if (!this.#reading && Date.now() - this.#looked >= LOOK_MS) {
      this.#looked = Date.now();
      this.#reading = true;
      void this.#read().catch(() => { /* the next look finds what is wrong now */ }).finally(() => { this.#reading = false; });
    }
    return [...this.#known.values()].filter(({ names }) => !this.#isHidden(names)).map(({ limit }) => limit);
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
      const { name, workspace } = source.account, one = `${source.agent}|${name.toLowerCase()}|${workspace ?? ""}`;
      accounts.set(one, [...accounts.get(one) ?? [], source]);
    }
    // a hub that does not answer has not lost its accounts
    for (const [id, known] of this.#known) if (!accounts.has(id) && (hub || !known.hub)) this.#known.delete(id);
    await Promise.all([...accounts].map(async ([id, sources]) => {
      const { agent, account } = sources[0]!, names = sources.flatMap((source) => source.names), before = this.#known.get(id), from = { names, hub: sources.every((source) => source.hub) };
      if (this.#isHidden(names)) return this.#known.delete(id);
      if (before && before.next > Date.now()) return;
      const limit: Limit = { kind: "limit", id, agent, account: account.name, plan: null, read: null, windows: [], extra: null, ...before?.limit, problem: null };
      let fault: Fault | undefined;
      for (const source of sources) {
        try {
          const left = await agentOf(agent)!.limits!.read(async (url, headers = {}) => {
            if (this.#isHidden(names)) throw new Fault("failed");
            const answer = await source.get(url, { accept: "application/json", "user-agent": "ovis", ...headers });
            if (answer.ok) return await answer.json();
            throw new Fault(answer.status === 401 || answer.status === 403 ? "signed_out" : "failed", Math.max(FRESH_MS, 1000 * (Number(answer.headers.get("retry-after")) || 0)));
          }, source.account);
          this.#known.set(id, { ...from, limit: { ...limit, ...left, read: Date.now() }, next: Date.now() + FRESH_MS });
          return;
        } catch (error) { fault ??= error instanceof Fault ? error : new Fault("failed"); }
      }
      this.#known.set(id, { ...from, limit: { ...limit, problem: fault!.problem }, next: Date.now() + fault!.waitMs });
    }));
  }

  /** The accounts that the programs on this PC are signed in to. */
  async #own(): Promise<Source[]> {
    const hidden = (names: readonly string[]): boolean => this.#isHidden(names);
    const found = await Promise.all(AGENTS.map(async ({ id, limits }) => (await limits?.accounts() ?? []).map((account): Source => ({
      agent: id, account, names: account.ids, hub: false,
      async get(url, headers) {
        const key = await account.key();
        // nobody was asked: as soon as somebody signs in again, it is read
        if ("none" in key) throw new Fault(key.none, LOOK_MS);
        if (hidden(account.ids)) throw new Fault("failed");
        return await fetch(url, { headers: { ...headers, authorization: `Bearer ${key.key}` }, signal: AbortSignal.timeout(15_000) });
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
      if (this.#refused === secret) throw new Fault("failed");
      const answer = await fetch(`${hub.url}/v8/management${path}`, {
        method: body ? "POST" : "GET", ...body ? { body: JSON.stringify(body) } : {}, redirect: "error", signal: AbortSignal.timeout(15_000),
        headers: { "content-type": "application/json", authorization: `Bearer ${hub.management_key}` },
      });
      if (answer.status === 401 || answer.status === 403) this.#refused = secret;
      if (!answer.ok) throw new Fault("failed");
      return await answer.json();
    };
    const secretly = [...this.hidden() ?? []].filter((key) => key.includes(":cliproxy:"));
    // a file may have got another name since its account was hidden: which account that was is written down here. Where
    // that is lost for one that is hidden, any of them may be it
    const written = await readJson(join(this.folder, "cliproxy-hidden.json"), HubHidden), lost = secretly.some((key) => !written?.keys.includes(key) || written.partial?.some((one) => one === key || one === "*"));
    if (lost) return [];
    if (this.#files?.of !== secret || Date.now() - this.#files.at >= FRESH_MS) this.#files = { of: secret, at: Date.now(), files: z.object({ files: z.array(z.unknown()) }).parse(await call("/credentials")).files };
    const moved = Object.entries(written?.accounts ?? {});
    return this.#files.files.flatMap((file): Source[] => {
      const { data } = HubFile.safeParse(file);
      if (!data || data.disabled || !agentOf(data.provider)?.limits) return [];
      const { provider: agent, auth_index: index, email } = data, name = email ?? data.name ?? index;
      const id = `${agent}:cliproxy:${encodeURIComponent(data.name ?? index)}`, workspace = agent === "codex" ? data.id_token?.chatgpt_account_id ?? data.account_id ?? null : null;
      const marks = [`email:${agent}:${email}`, `index:${agent}:${index}`];
      return [{
        agent, account: { name, workspace }, hub: true, names: [id, ...moved.filter(([, own]) => own.some((mark) => marks.includes(mark))).map(([key]) => key)],
        async get(url, header) {
          if (data.unavailable) throw new Fault("failed");
          const answer = HubAnswer.parse(await call("/requests/api-call", { auth_index: index, method: "GET", url, header: { ...header, authorization: "Bearer $TOKEN$" } }));
          return new Response(answer.body, { status: answer.status_code });
        },
      }];
    });
  }
}
