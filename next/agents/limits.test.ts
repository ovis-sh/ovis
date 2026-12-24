import { afterAll, afterEach, beforeEach, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import * as os from "node:os";
import { join } from "node:path";
import type { Account, Ask } from "./agent.ts";
import { limits as claude } from "./claude/limits.ts";
import { limits as codex } from "./codex/limits.ts";
import { eachKey, placeOf } from "./homes.ts";

const kept = { ...process.env };
let home = "";
beforeEach(() => {
  home = mkdtempSync(join(os.homedir(), ".next-accounts-"));
  for (const name of ["CLAUDE_CONFIG_DIR", "CODEX_HOME"]) delete process.env[name];
  process.env["HOME"] = home;
});
afterEach(() => rmSync(home, { recursive: true }));
afterAll(() => { Object.assign(process.env, kept); });

const write = (name: string, value: unknown): Promise<number> => Bun.write(join(home, name), JSON.stringify(value));
const token = (claims: unknown): string => `x.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.x`;
const RESETS = Date.parse("2027-01-01T00:00:00Z"), refused = Object.assign(new Error("403"), { status: 403 });
// where these programs keep their things on macOS and Windows is another matter
const there = it.skipIf(process.platform !== "linux");

there("Claude and Codex: by every name they may have been hidden by", async () => {
  await write(".claude.json", { oauthAccount: { accountUuid: "me", emailAddress: "me@example.com" }, more: "x".repeat(1 << 20) });
  // a folder without a key is nobody's
  await write(".claude/.credentials.json", {});
  expect(await claude.accounts()).toEqual([]);
  await write(".claude/.credentials.json", { claudeAiOauth: { accessToken: "key" } });
  expect((await claude.accounts()).map(({ ids, renew }) => [ids, renew])).toEqual([[["claude:me", placeOf("claude", "default")], placeOf("claude", "default")]]);
  const tokens = { access_token: token({ "https://api.openai.com/auth": { chatgpt_user_id: "u", chatgpt_account_id: "w" } }), account_id: "" };
  await write(".codex/auth.json", { tokens });
  await write(".codex-two/auth.json", { tokens: { access_token: "same", account_id: "w" } });
  await write(".codex-work/auth.json", { tokens: { access_token: "same", account_id: "w" } });
  expect((await codex.accounts()).map(({ ids }) => ids)).toEqual([["codex:u__w", "codex:w"], [placeOf("codex", join(home, ".codex-two")), "codex:w", placeOf("codex", join(home, ".codex-work"))]]);
});

it("Codex: how often its limit may be started anew, also where it does not say until when", async () => {
  const usage = { plan_type: "pro", rate_limit_reset_credits: { available_count: "2" }, credits: { unlimited: true } }, ask = (more: () => unknown): Ask => async (url) => await Promise.resolve(url.endsWith("/usage") ? usage : more());
  const account = { ids: [], name: "me", workspace: null };
  expect(await codex.read(ask(() => ({ credits: [{ status: "available", expires_at: "2027-02-01T00:00:00Z" }, { status: "used", expires_at: "2026-01-01T00:00:00Z" }, { status: "available", expires_at: "2027-01-01T00:00:00Z" }] })), account))
    .toMatchObject({ spare: { count: 2, ends: RESETS }, extra: { unlimited: true } });
  expect(await codex.read(ask(() => { throw refused; }), account)).toMatchObject({ spare: { count: 2, ends: null } });
  expect(await codex.read(ask(() => ({ credits: null })), account)).toMatchObject({ spare: { count: 2, ends: null } });
  const none = { plan_type: "pro", rate_limit_reset_credits: { available_count: 0 } };
  expect(await codex.read(async () => await Promise.resolve(none), account)).toMatchObject({ spare: { count: 0, ends: null } });
});

it("reads a key from the next place that has it where the first is locked", async () => {
  const at = (id: string, key: Awaited<ReturnType<Account["key"]>>): Account => ({ ids: [id], name: "me", workspace: null, key: async () => await Promise.resolve(key) });
  const all = eachKey([["same", at("one", { none: "locked" })], ["same", at("two", { key: "two" })], ["same", at("three", { key: "three" })]]);
  expect(all.map(({ ids }) => ids)).toEqual([["one", "two", "three"]]);
  expect(await all[0]!.key()).toEqual({ key: "two" });
});
