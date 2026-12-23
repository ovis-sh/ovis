import { join } from "node:path";
import * as z from "zod/mini";
import type { Limit } from "../../protocol/v1.ts";
import type { Account, Limits } from "../agent.ts";
import { claims, homedir, homesOf, readJson } from "../homes.ts";

const Keys = z.object({ tokens: z.object({ access_token: z.string(), id_token: z.nullish(z.string()), account_id: z.nullish(z.string()) }) });
const Claims = z.object({
  exp: z.nullish(z.number()), email: z.nullish(z.string()),
  "https://api.openai.com/auth": z.nullish(z.object({ chatgpt_account_id: z.nullish(z.string()), chatgpt_user_id: z.nullish(z.string()), chatgpt_account_user_id: z.nullish(z.string()) })),
  "https://api.openai.com/profile": z.nullish(z.object({ email: z.nullish(z.string()) })),
});

const Part = z.nullish(z.object({ used_percent: z.nullish(z.number()), limit_window_seconds: z.nullish(z.number()), reset_at: z.nullish(z.number()) }));
const Rate = z.nullish(z.object({ primary_window: Part, secondary_window: Part }));
const Usage = z.object({
  plan_type: z.nullish(z.string()), rate_limit: Rate,
  additional_rate_limits: z.nullish(z.array(z.object({ limit_name: z.nullish(z.string()), metered_feature: z.nullish(z.string()), rate_limit: Rate }))),
  credits: z.nullish(z.object({ has_credits: z.nullish(z.boolean()), unlimited: z.nullish(z.boolean()), balance: z.nullish(z.union([z.string(), z.number()])) })),
});

const HOUR = 3600;
const spanOf = (seconds: number): Limit["windows"][number]["span"] => seconds <= 6 * HOUR ? "session" : seconds <= 36 * HOUR ? "day" : seconds <= 8 * 24 * HOUR ? "week" : "month";

export const limits: Limits = {
  async accounts(): Promise<Account[]> {
    const homes = [...await homesOf(".codex", process.env["CODEX_HOME"]), join(homedir(), ".config", "codex")];
    const found = await Promise.all(homes.map(async (home): Promise<Account[]> => {
      const tokens = (await readJson(join(home, "auth.json"), Keys))?.tokens;
      if (!tokens) return [];
      const own = Claims.safeParse(claims(tokens.access_token)).data, auth = own?.["https://api.openai.com/auth"];
      const workspace = tokens.account_id ?? auth?.chatgpt_account_id ?? null, email = own?.["https://api.openai.com/profile"]?.email ?? Claims.safeParse(claims(tokens.id_token ?? "")).data?.email;
      // what is left is one person's in one workspace
      const user = auth?.chatgpt_user_id, id = auth?.chatgpt_account_user_id ?? (user && workspace && `${user}__${workspace}`);
      return id ? [{ id: `codex:${id}`, name: email ?? home, workspace, key: async () => (own?.exp ?? Infinity) * 1000 > Date.now() ? { key: tokens.access_token } : { none: "signed_out" } }] : [];
    }));
    return found.flat();
  },

  async read(ask, { workspace }) {
    const usage = Usage.parse(await ask("https://chatgpt.com/backend-api/wham/usage", workspace ? { "chatgpt-account-id": workspace } : {}));
    // a model that is counted by itself has windows of its own, by the name that Codex's /status has for it
    const rates = [{ of: null, rate: usage.rate_limit }, ...(usage.additional_rate_limits ?? []).flatMap(({ limit_name, metered_feature, rate_limit }) => (limit_name ?? metered_feature) ? [{ of: (limit_name ?? metered_feature)!, rate: rate_limit }] : [])];
    const windows = rates.flatMap(({ of, rate }) => [rate?.primary_window, rate?.secondary_window].flatMap((part) => typeof part?.used_percent === "number"
      ? [{ span: spanOf(part.limit_window_seconds ?? 0), of, used: part.used_percent / 100, resets: part.reset_at ? part.reset_at * 1000 : null }] : []));
    const { credits } = usage;
    return { plan: usage.plan_type ?? null, windows, extra: credits?.has_credits && !credits.unlimited ? { currency: null, used: null, most: null, left: Number(credits.balance ?? NaN) || null } : null };
  },
};
