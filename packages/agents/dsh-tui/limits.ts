import { join } from "node:path";
import * as z from "zod/mini";
import type { Account, Limits } from "../agent.ts";
import { digestOf, homedir, named, placeOf } from "../homes.ts";
import { Num, numberOf } from "../numbers.ts";

const Kept = z.object({ refs: z.object({ DEEPSEEK_API_KEY: z.string().check(z.regex(/\S/)) }) });
const Balance = z.object({ balance_infos: z.array(z.object({ currency: z.string(), total_balance: Num })) });

/** Where dsh keeps its keys: under DSH_HOME, in which it reads a `~` itself. */
function place(): string {
  const set = named(process.env["DSH_HOME"]) ?? "~/.dsh";
  return join(/^~(?:$|[/\\])/.test(set) ? join(homedir(), set.slice(1)) : set, ".credentials.yaml");
}
/** The key for DeepSeek's own service. Those for other makers, and the sign-ins beside it, are none of its business. */
async function signedIn(): Promise<string | null> {
  try { return Kept.parse(Bun.YAML.parse(await Bun.file(place()).text())).refs.DEEPSEEK_API_KEY.trim(); } catch { return null; }
}

/** DeepSeek has no plan that runs out and comes back: a key is paid for ahead, and what is left of that is all there is to tell. */
export const limits: Limits = {
  async accounts(): Promise<Account[]> {
    const key = await signedIn();
    return key === null ? [] : [{
      ids: [placeOf("dsh-tui", place())], name: "DeepSeek API", workspace: null, here: true, whose: digestOf(key),
      async key() { return await signedIn() === key ? { key } : { none: "signed_out" }; },
    }];
  },

  async read(ask) {
    const { balance_infos: all } = Balance.parse(await ask("https://api.deepseek.com/user/balance"));
    const sums = all.flatMap(({ currency, total_balance }) => { const left = numberOf(total_balance); return left === null ? [] : [{ currency, left }]; });
    // it may name a currency that nothing was ever paid in
    const sum = sums.find(({ left }) => left !== 0) ?? sums[0];
    return { plan: null, windows: [], extra: sum ? { currency: sum.currency, used: null, most: null, left: sum.left } : null };
  },
};
