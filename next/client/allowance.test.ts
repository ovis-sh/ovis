import { expect, it } from "bun:test";
import type { Limit } from "../protocol/v1.ts";
import { accountsOf, foldable, sourcesOf } from "./allowance.ts";
import type { PcView } from "./pc.ts";

const NOW = 1_800_000_000_000;
const limit = (account: string, used: number, more: Partial<Limit> = {}): Limit =>
  ({ kind: "limit", id: `codex|${account}|`, agent: "codex", account, plan: null, read: NOW, windows: [{ span: "session", of: null, used, resets: NOW + 1 }], extra: null, problem: null, ...more });
const pc = (address: string, ...limits: Limit[]): PcView =>
  ({ address, connection: "live", brief: false, seen: NOW, entities: new Map([{ kind: "pc" as const, name: address || "here", runtime: "herdr" as const, version: null, problem: null, workspaces: [] }, ...limits].map((entity) => [entity.kind === "limit" ? `limit:${entity.id}` : "pc", entity])) });
const shown = (pcs: PcView[], sort: "manual" | "remaining" | "used" = "manual"): unknown[] => accountsOf(pcs, sort, "session", NOW).flatMap(([, accounts]) => accounts.map(({ account, windows, pc }) => [account, windows[0]?.used, pc]));

it("shows the PC that was chosen, also this one, and all where that one is gone", () => {
  const here = pc(""), mini = pc("/pc/mini");
  expect(sourcesOf([here, mini], "")).toEqual([here]);
  expect(sourcesOf([here, mini], "mini")).toEqual([mini]);
  expect(sourcesOf([here, mini], "*")).toEqual([here, mini]);
  expect(sourcesOf([here, mini], "gone")).toEqual([here, mini]);
});

it("has an account once: as it was read last, but not without numbers nor where it went wrong", () => {
  expect(shown([pc("", limit("a", .1, { read: NOW - 9 })), pc("mini", limit("a", .2))])).toEqual([["a", .2, null]]);
  expect(shown([pc("", limit("a", .1, { read: NOW - 9 })), pc("mini", limit("a", 0, { windows: [] }), limit("b", .3))])).toEqual([["a", .1, null], ["b", .3, "mini"]]);
  expect(shown([pc("", limit("a", .1, { read: NOW - 9 })), pc("mini", limit("a", .2, { problem: "failed" }))])).toEqual([["a", .1, null]]);
});

it("puts what is over as unused, and what cannot be read last", () => {
  const over = limit("over", .9, { windows: [{ span: "session", of: null, used: .9, resets: NOW - 1 }] }), all = pc("", limit("bad", 0, { problem: "failed" }), limit("half", .5), over);
  expect(shown([all], "remaining").map((account) => (account as unknown[])[0])).toEqual(["over", "half", "bad"]);
  expect(shown([all], "used").map((account) => (account as unknown[])[0])).toEqual(["half", "over", "bad"]);
});

it("folds a model's own limit away until it is nearly used up", () => {
  const windows = [["session", null, .1], ["week", "Sonnet", .2], ["week", "Opus", .85], ["week", "Fable", .1]].map(([span, of, used]) => ({ span, of, used, resets: null })) as Limit["windows"];
  expect(foldable(windows, NOW).map((some) => some.map(({ of }) => of))).toEqual([[null, "Opus", "Fable"], ["Sonnet"]]);
  // a plan that counts only by model has nothing else to show
  expect(foldable(windows.slice(1), NOW)[1]).toEqual([]);
});
