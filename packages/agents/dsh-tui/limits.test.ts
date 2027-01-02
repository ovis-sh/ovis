import { afterEach, beforeEach, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { digestOf, placeOf } from "../homes.ts";
import { limits } from "./limits.ts";

const kept = { DSH_HOME: process.env["DSH_HOME"], HOME: process.env["HOME"], USERPROFILE: process.env["USERPROFILE"] };
let home = "";
beforeEach(() => { home = mkdtempSync(join(tmpdir(), "dsh-limits-")); Object.assign(process.env, { HOME: home, USERPROFILE: home }); delete process.env["DSH_HOME"]; });
afterEach(() => {
  for (const [name, value] of Object.entries(kept)) if (value === undefined) delete process.env[name]; else process.env[name] = value;
  rmSync(home, { recursive: true });
});
const signIn = (text: string, folder = ".dsh"): Promise<number> => Bun.write(join(home, folder, ".credentials.yaml"), text);
/** What the maker is asked, and what its answer comes to. */
async function told(answer: unknown): Promise<{ asked: unknown[]; read: Awaited<ReturnType<typeof limits.read>> }> {
  const asked: unknown[] = [], [account] = await limits.accounts();
  return { read: await limits.read((...question) => { asked.push(question); return Promise.resolve(answer); }, account!), asked };
}

it("asks DeepSeek with the key that dsh keeps, and tells what is left of the money", async () => {
  expect(await limits.accounts()).toEqual([]);
  await signIn("version: 1\nrefs:\n  DEEPSEEK_API_KEY: made-up\n");
  const [account] = await limits.accounts();
  expect(account).toMatchObject({ ids: [placeOf("dsh-tui", join(home, ".dsh", ".credentials.yaml"))], name: "DeepSeek API", here: true, whose: digestOf("made-up") });
  expect(await account!.key()).toEqual({ key: "made-up" });
  const { asked, read } = await told({ is_available: true, balance_infos: [{ currency: "USD", total_balance: "4.12", granted_balance: "0.00", topped_up_balance: "4.12" }] });
  expect(asked).toEqual([["https://api.deepseek.com/user/balance"]]);
  expect(read).toEqual({ plan: null, windows: [], extra: { currency: "USD", used: null, most: null, left: 4.12 } });
  await signIn("version: 1\nrefs:\n  DEEPSEEK_API_KEY: another\n");
  expect(await account!.key()).toEqual({ none: "signed_out" });
});

it("tells of the currency that has money in it, of nothing left, and of no balance at all", async () => {
  await signIn("version: 1\nrefs:\n  DEEPSEEK_API_KEY: made-up\n");
  const left = async (...sums: [string, unknown][]): Promise<unknown> => (await told({ balance_infos: sums.map(([currency, total_balance]) => ({ currency, total_balance })) })).read?.extra;
  expect(await left(["CNY", "0.00"], ["USD", "4.12"])).toMatchObject({ currency: "USD", left: 4.12 });
  expect(await left(["CNY", "0.00"], ["USD", "0.00"])).toMatchObject({ currency: "CNY", left: 0 });
  expect(await left(["USD", "-0.30"])).toMatchObject({ currency: "USD", left: -.3 });
  expect(await left(["USD", "soon"])).toBeNull();
  expect(await left()).toBeNull();
  expect(told({ error: { message: "no" } })).rejects.toThrow();
});

it("finds the file where DSH_HOME says, and takes no other key for DeepSeek's", async () => {
  await signIn("version: 1\nrefs:\n  DEEPSEEK_API_KEY: made-up\n", "elsewhere");
  expect(await limits.accounts()).toEqual([]);
  for (const set of [join(home, "elsewhere"), "~/elsewhere"]) {
    process.env["DSH_HOME"] = set;
    expect(await (await limits.accounts())[0]!.key()).toEqual({ key: "made-up" });
  }
  for (const text of ["", "refs: [", "version: 1\nrefs:\n  OPENAI_API_KEY: made-up\n", 'version: 1\nrefs:\n  DEEPSEEK_API_KEY: " "\n']) {
    await signIn(text, "elsewhere");
    expect(await limits.accounts()).toEqual([]);
  }
});
