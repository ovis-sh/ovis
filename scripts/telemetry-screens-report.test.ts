import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { emptyUsage, TELEMETRY_COUNTERS, TELEMETRY_HOST_COUNTERS } from "../packages/protocol/telemetry.ts";
import { SCREENS_CHANGED, SCREENS_COLUMN_QUERY, SCREENS_MISSING, SCREENS_OPENED, SCREENS_QUERY, SCREENS_USE, screens } from "./telemetry-screens-report.ts";

type Row = Record<string, unknown>;
type Used = readonly string[] | null;

/** The receiver's own tables in memory, and the report's queries against them. */
function receiver() {
  const db = new Database(":memory:");
  db.exec(readFileSync(join(import.meta.dir, "../apps/telemetry/schema.sql"), "utf8"));
  const json = (used: Used) => used && JSON.stringify({ counts: Object.fromEntries(used.map((name) => [name, 1])), shown: [] });
  /** One day of an install on a phone: what it used in today's and on the new screens; null where it did not open them. An older app says nothing of the new ones, and of a day told late only the counts are taken. */
  const phone = (install: string, back: number, today: Used, next: Used, odd?: "older" | "late") => {
    const { next_surfaces: _, ...usage } = { ...emptyUsage(), surfaces: today ? ["ios-app", "mobile-pwa"] : [] };
    if (odd !== "late") db.prepare("INSERT INTO active (day, install_id, version, os, arch, install_method, harnesses, usage) VALUES (date('now', ?), ?, '0.6.0', 'linux', 'x64', 'source', '[]', ?)").run(`-${back} days`, install, JSON.stringify(odd ? usage : { ...usage, next_surfaces: next ? ["mobile-browser"] : [] }));
    db.prepare("INSERT INTO counts (day, install_id, version, narrow, next_narrow) VALUES (date('now', ?), ?, '0.6.0', ?, ?)").run(`-${back} days`, install, json(today), json(next));
  };
  const read = () => {
    expect(db.query(SCREENS_COLUMN_QUERY.sql).get()).toEqual({ tables: 1 });
    const tables = screens(db.query(SCREENS_QUERY.sql).all() as Row[]);
    return (title: string, some: Row = {}): Row | undefined => tables.find((table) => table.title === title)!.rows.find((row) => Object.entries({ side: "phone", ...some }).every(([key, value]) => row[key] === value));
  };
  return { phone, read };
}

test("tells who stayed on the new screens, who went back, and what those who opened them still used in today's", () => {
  const { phone, read } = receiver();
  // stays on the new ones
  for (const back of [1, 2, 3]) phone("stays", back, null, ["chat_send"]);
  phone("stays", 9, ["chat_send"], null);
  // uses both, and changes over on two days
  for (const back of [2, 3]) phone("both", back, ["to_today", "tab_pin", "chat_send"], ["to_next", "chat_send"]);
  phone("both", 1, ["to_today"], null, "late");
  // tried them once, and went back; what was used only before that is no reason
  phone("back", 25, ["session_resume"], null);
  phone("back", 20, null, ["settings_by_button"]);
  for (const back of [1, 2, 3]) phone("back", back, ["composer_voice", "tab_pin"], null);
  phone("never", 1, ["tab_pin", "composer_voice"], null);
  // an app that knows of no new screens says nothing about them, and a day out of the 28 is not read
  phone("older", 1, ["tab_pin"], null, "older");
  phone("long ago", 29, null, ["chat_send"]);
  const row = read();
  expect(row(SCREENS_OPENED)).toEqual({ side: "phone", installs: 4, opened_new: 3, percent: 75, new_alone: 1, both: 1, went_back: 1, never_new: 1 });
  expect(row(SCREENS_OPENED, { side: "computer" })).toMatchObject({ installs: 0, opened_new: 0, percent: "-" });
  expect(row(SCREENS_CHANGED, { change: "to today's screens" })).toMatchObject({ of: 4, installs: 1, two_days_or_more: 1, all_days: 3 });
  expect(row(SCREENS_MISSING, { feature: "Tab pins" })).toEqual({ feature: "Tab pins", side: "phone", opened_new: 3, used_in_todays: 2, percent: 66.7, all_days: 5, went_back: 1, went_back_used: 1 });
  expect(row(SCREENS_MISSING, { feature: "composer voice" })).toMatchObject({ used_in_todays: 1, went_back_used: 1 });
  expect(row(SCREENS_MISSING, { feature: "chat send" })).toBeUndefined();
  expect(row(SCREENS_MISSING, { feature: "Earlier sessions: resumed" })).toBeUndefined();
  expect(row(SCREENS_USE, { feature: "chat send" })).toEqual({ feature: "chat send", side: "phone", new_has_it: "yes", new_could: 3, new_used: 2, todays_could: 4, todays_used: 2, opened_both: 3, used_in_both: 2 });
});

test("leaves out nothing that is counted on a page", () => {
  const { phone, read } = receiver(), names = TELEMETRY_COUNTERS.filter((name) => !(TELEMETRY_HOST_COUNTERS as readonly string[]).includes(name) && !["to_next", "to_today"].includes(name));
  for (const [i, name] of names.entries()) phone(`install ${i}`, 1, [name], []);
  const [opened, used] = [read(), names.length];
  expect([opened(SCREENS_OPENED)?.["installs"], used]).toEqual([names.length, names.length]);
  // each is somebody's only one: a line that reads two is used by two
  const rows = ["Chat and terminal: changed from one to the other", "files", "Worktrees: created, opened or removed"].map((feature) => opened(SCREENS_USE, { feature })?.["todays_used"]);
  expect(rows).toEqual([names.filter((name) => name.startsWith("view_")).length, 4, 3]);
});
