import { createHash } from "node:crypto";
import { join } from "node:path";
import * as z from "zod/mini";
import type { Limit } from "../../protocol/v1.ts";
import type { Account, Limits } from "../agent.ts";
import { homedir, homesOf, readJson } from "../homes.ts";

const Owner = z.object({ oauthAccount: z.object({ accountUuid: z.string(), emailAddress: z.string() }) });
const Keys = z.object({ claudeAiOauth: z.object({ accessToken: z.string(), expiresAt: z.nullish(z.number()) }) });

const Part = z.nullish(z.object({ utilization: z.nullish(z.number()), resets_at: z.nullish(z.string()) }));
const Named = z.nullish(z.object({ display_name: z.nullish(z.string()) }));
const Row = z.object({ kind: z.nullish(z.string()), group: z.nullish(z.string()), percent: z.number(), resets_at: z.nullish(z.string()), scope: z.nullish(z.object({ model: Named, surface: Named })) });
const Usage = z.object({
  five_hour: Part, seven_day: Part, seven_day_opus: Part, seven_day_sonnet: Part, limits: z.nullish(z.array(z.unknown())),
  extra_usage: z.nullish(z.object({ is_enabled: z.nullish(z.boolean()), currency: z.nullish(z.string()), used_credits: z.nullish(z.number()), monthly_limit: z.nullish(z.number()) })),
});

const usual = (): string => join(homedir(), ".claude");
const ended = (at: number | null | undefined): boolean => typeof at === "number" && at <= Date.now();

/** The names whose reading waited for a person who never came: asked again and again, macOS would put up its window each time. */
const unanswered = new Set<string>();

/** macOS keeps the key in the login keychain, under a name of its own for every folder but the usual one. */
async function fromKeychain(home: string): Promise<z.infer<typeof Keys> | "locked" | null> {
  if (process.platform !== "darwin") return null;
  const name = `Claude Code-credentials${home === usual() ? "" : `-${createHash("sha256").update(home).digest("hex").slice(0, 8)}`}`;
  if (unanswered.has(name)) return "locked";
  const run = Bun.spawn(["/usr/bin/security", "find-generic-password", "-s", name, "-w"], { stdin: "ignore", stdout: "pipe", stderr: "ignore", timeout: 5_000 });
  const [text] = await Promise.all([new Response(run.stdout).text(), run.exited]);
  if (run.signalCode) unanswered.add(name);
  // 44: there is none of this name
  if (run.exitCode !== 0) return run.exitCode === 44 ? null : "locked";
  try { return Keys.safeParse(JSON.parse(text)).data ?? null; } catch { return null; }
}

const time = (text: string | null | undefined): number | null => Date.parse(text ?? "") || null;

export const limits: Limits = {
  async accounts() {
    const homes = await homesOf(".claude", process.env["CLAUDE_CONFIG_DIR"]);
    const found = await Promise.all(homes.map(async (home) => {
      const owner = (await readJson(home === usual() ? join(homedir(), ".claude.json") : join(home, ".claude.json"), Owner))?.oauthAccount;
      return owner && {
        id: `claude:${owner.accountUuid}`, name: owner.emailAddress, workspace: null,
        async key(): ReturnType<Account["key"]> {
          const [item, file] = await Promise.all([fromKeychain(home), readJson(join(home, ".credentials.json"), Keys)]);
          // where Claude cannot write the keychain it renews the file alone
          const keys = [item, file].flatMap((own) => own && own !== "locked" ? [own.claudeAiOauth] : []);
          const live = keys.find(({ expiresAt }) => !ended(expiresAt));
          return live ? { key: live.accessToken } : { none: item === "locked" ? item : "signed_out" };
        },
      };
    }));
    return found.flatMap((account) => account ?? []);
  },

  async read(ask) {
    const usage = Usage.parse(await ask("https://api.anthropic.com/api/oauth/usage", { "anthropic-beta": "oauth-2025-04-20" }));
    const windows: Limit["windows"] = [];
    const add = (span: "session" | "week", of: string | null, percent: number | null | undefined, resets: string | null | undefined): void => {
      if (typeof percent === "number" && !windows.some((known) => known.span === span && known.of === of)) windows.push({ span, of, used: percent / 100, resets: time(resets) });
    };
    for (const [span, of, part] of [["session", null, usage.five_hour], ["week", null, usage.seven_day], ["week", "Opus", usage.seven_day_opus], ["week", "Sonnet", usage.seven_day_sonnet]] as const) add(span, of, part?.utilization, part?.resets_at);
    // the rows that Claude Code's own /usage shows: one model's week is only here
    for (const { kind, group, percent, resets_at, scope } of (usage.limits ?? []).flatMap((row) => Row.safeParse(row).data ?? [])) {
      const of = scope?.model?.display_name ?? scope?.surface?.display_name ?? null, span = [kind, group].map((name) => /^(?:session|week)/.exec(name ?? "")?.[0]).find(Boolean);
      // one that is about something, and does not say what, is not the one for all
      if (span && (of !== null || kind === "session" || kind === "weekly_all")) add(span as "session" | "week", of, percent, resets_at);
    }
    const extra = usage.extra_usage, currency = extra?.currency?.toUpperCase() ?? "USD";
    const whole = (cents: number | null | undefined): number | null => typeof cents === "number" ? cents / 10 ** (new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions().maximumFractionDigits ?? 2) : null;
    return { plan: null, windows, extra: extra?.is_enabled ? { currency, used: whole(extra.used_credits), most: whole(extra.monthly_limit), left: null } : null };
  },
};
