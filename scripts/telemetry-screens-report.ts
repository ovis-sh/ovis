/**
 * The new Ovis (next/) beside today's, as tables of the telemetry report, for the last 28 finished days: how many opened
 * the new screens, how many of them went back to today's and stayed there, what they used there that the new ones do not
 * have, and what is used in both. An install is read from the first day it had an app with both (it tells `next_surfaces`,
 * 0.6 on).
 *
 * A phone is a window at most 640 pixels wide, and a computer any other. One was open on a day when anything was counted
 * in it: today's client counts what it shows, the new one also that it was opened.
 */
import { DONE, PRESSED } from "../next/protocol/counted.ts";
import { TELEMETRY_COUNTERS, TELEMETRY_HOST_COUNTERS } from "../packages/protocol/telemetry.ts";
import { FEATURES } from "./telemetry-features-report.ts";

type Row = Record<string, unknown>;

export const SCREENS_COLUMN = "Does the receiver keep the counts of the new screens yet";
const USED = "Days each install used each thing on the new and today's screens (read for the tables below, never printed)";
export const SCREENS_OPENED = "The new screens and today's, the last 28 finished days: installs of 0.6 on by the width of their window, those that opened the new ones, and what each opened on the last three days it was used: the new ones alone, both, today's alone after the new ones (went_back), or today's without ever opening the new ones";
export const SCREENS_CHANGED = "Changes from one to the other in the same tab, the last 28 finished days: installs that changed at least once, those that did on two days or more, and all their days with one";
export const SCREENS_MISSING = "What the new screens have not, and installs still used in today's since they first opened the new ones, the last 28 finished days; went_back_used are those that went back and used it after that";
export const SCREENS_USE = "Everything counted on the new screens and today's, the last 28 finished days: installs that opened each (could) and used it there, and of those that opened both, how many used it in both";

/** Asked first, as FEATURES_COLUMN_QUERY, for the column that is added last. */
export const SCREENS_COLUMN_QUERY = { title: SCREENS_COLUMN, hidden: true, sql: "SELECT COUNT(*) AS tables FROM sqlite_master WHERE type = 'table' AND name = 'counts' AND sql LIKE '%next_wide TEXT%';" };

/** A day as a bit: 1 for yesterday, 2 for the day before. */
const BIT = "(1 << (CAST(julianday(date('now')) - julianday(day) AS INTEGER) - 1))";
const SIDES = [["phone", "new", "next_narrow"], ["computer", "new", "next_wide"], ["phone", "today", "narrow"], ["computer", "today", "wide"]] as const;

/** Of each counter the days it was used, and under no name the days that client was open in such a window at all. */
export const SCREENS_QUERY = { title: USED, hidden: true, sql: `WITH k AS (SELECT install_id, MIN(day) AS begins FROM (SELECT install_id, day FROM active WHERE json_type(usage, '$.next_surfaces') = 'array' UNION ALL SELECT install_id, day FROM counts WHERE next_narrow IS NOT NULL OR next_wide IS NOT NULL) GROUP BY install_id),
    c AS (SELECT counts.* FROM counts JOIN k ON k.install_id = counts.install_id AND counts.day >= k.begins WHERE counts.day >= date('now', '-28 days') AND counts.day < date('now')),
    d AS (${SIDES.map(([side, client, column]) => `SELECT '${side}' AS side, '${client}' AS client, day, install_id, ${column} AS told FROM c WHERE ${column} IS NOT NULL`).join(" UNION ALL ")}),
    n AS (SELECT side, client, install_id, day, '' AS name FROM d UNION ALL SELECT d.side, d.client, d.install_id, d.day, item.key FROM d CROSS JOIN json_each(d.told, '$.counts') AS item),
    b AS (SELECT side, client, install_id, name, SUM(${BIT}) AS days FROM n GROUP BY side, client, install_id, name)
    SELECT side, client, install_id AS install, group_concat(name || ':' || days) AS used FROM b GROUP BY side, client, install_id;`.replace(/\s+/g, " ") };

interface Thing { feature: string; names: readonly string[]; inNew: boolean }

const NEW: readonly string[] = [...DONE, ...PRESSED];
const changes = ["to_next", "to_today"];
/** `files_by_menu` and `files_by_button` are one thing, and so are all switches between chat and terminal. */
const thingOf = (name: string): string => /^view_(?:chat|terminal)_/.test(name) ? "Chat and terminal: changed from one to the other" : name.replace(/^open_by_.+/, "open_pc").replace(/_by_\w+$/, "").replaceAll("_", " ");
/** The features the report names, and by its own name every other thing that is counted. */
const THINGS: readonly Thing[] = (() => {
  const named = FEATURES.filter(({ host, use }) => !host && use).map(({ feature, use }) => [feature, use!] as const), known = new Set<string>([...named.flatMap(([, use]) => use), ...TELEMETRY_HOST_COUNTERS, ...changes]);
  const others = Map.groupBy(TELEMETRY_COUNTERS.filter((name) => !known.has(name)), thingOf);
  return [...named, ...others].map(([feature, names]) => ({ feature, names, inNew: names.some((name) => NEW.includes(name) || name.startsWith("view_")) }));
})();

const count = (days: number): number => days.toString(2).replaceAll("0", "").length;
/** The last three days that are in `days`. */
function lastThree(days: number): number {
  let last = 0;
  for (let bit = 1; bit <= days && count(last) < 3; bit *= 2) if (days & bit) last |= bit;
  return last;
}
/** The days since the first of `days`, that one too; and those after its last one. */
const sinceFirst = (days: number): number => days === 0 ? 0 : 2 ** days.toString(2).length - 1;
const afterLast = (days: number): number => days === 0 ? 0 : (days & -days) - 1;
type Stays = "new_alone" | "both" | "went_back" | "never_new";
function staysWith(opened: number, today: number): Stays {
  const last = lastThree(opened | today);
  return (last & opened) === 0 ? opened === 0 ? "never_new" : "went_back" : (last & today) === 0 ? "new_alone" : "both";
}
const percent = (part: number, of: number): number | "-" => of === 0 ? "-" : Math.round(1000 * part / of) / 10;

/** The four tables, from what the query reads. */
export function screens(used: readonly Row[]): { title: string; rows: Row[] }[] {
  const both = (["phone", "computer"] as const).map((side) => {
    const uses = (client: "new" | "today") => new Map(used.filter((row) => row["side"] === side && row["client"] === client)
      .map((row) => [String(row["install"]), new Map(String(row["used"]).split(",").map((part): [string, number] => { const [name, days] = part.split(":"); return [name!, Number(days)]; }))]));
    const its = { new: uses("new"), today: uses("today") }, open = (client: "new" | "today", install: string): number => its[client].get(install)?.get("") ?? 0;
    const stays = new Map([...new Set([...its.new.keys(), ...its.today.keys()])].map((install) => [install, staysWith(open("new", install), open("today", install))]));
    return { side, stays, ...its };
  });
  type Uses = ReadonlyMap<string, ReadonlyMap<string, number>>;
  /** Of each install the days it used any of `names`. */
  const who = (uses: Uses, names: readonly string[]): Map<string, number> => new Map([...uses].map(([install, its]): [string, number] => [install, names.reduce((days, name) => days | (its.get(name) ?? 0), 0)]).filter(([, days]) => days !== 0));
  const sum = (days: Iterable<number>): number => [...days].reduce((all, some) => all + count(some), 0);

  return [
    { title: SCREENS_OPENED, rows: both.map(({ side, stays }) => {
      const as = (how: Stays): number => [...stays.values()].filter((other) => other === how).length, did = stays.size - as("never_new");
      return { side, installs: stays.size, opened_new: did, percent: percent(did, stays.size), new_alone: as("new_alone"), both: as("both"), went_back: as("went_back"), never_new: as("never_new") };
    }) },
    { title: SCREENS_CHANGED, rows: [["to the new screens", "new", "to_next"], ["to today's screens", "today", "to_today"]].flatMap(([change, client, name]) => both.map((its) => {
      const did = who(its[client as "new" | "today"], [name!]);
      return { change, side: its.side, of: its.stays.size, installs: did.size, two_days_or_more: [...did.values()].filter((days) => count(days) > 1).length, all_days: sum(did.values()) };
    })) },
    { title: SCREENS_MISSING, rows: both.flatMap((its) => THINGS.filter(({ inNew }) => !inNew).map(({ feature, names }) => {
      const openers = [...its.new.keys()], did = who(its.today, names), news = (install: string): number => its.new.get(install)!.get("")!;
      const still = openers.map((install) => (did.get(install) ?? 0) & sinceFirst(news(install))).filter((days) => days !== 0), back = openers.filter((install) => its.stays.get(install) === "went_back");
      return { feature, side: its.side, opened_new: openers.length, used_in_todays: still.length, percent: percent(still.length, openers.length), all_days: sum(still), went_back: back.length, went_back_used: back.filter((install) => ((did.get(install) ?? 0) & afterLast(news(install))) !== 0).length };
    })).filter((row) => row.used_in_todays > 0).sort((a, b) => b.used_in_todays - a.used_in_todays || b.all_days - a.all_days || a.feature.localeCompare(b.feature)) },
    { title: SCREENS_USE, rows: THINGS.flatMap(({ feature, names, inNew }) => both.map((its) => {
      const there = who(its.new, names), here = who(its.today, names), openers = [...its.new.keys()].filter((install) => its.today.has(install));
      return {
        feature, side: its.side, new_has_it: inNew ? "yes" : "no", new_could: its.new.size, new_used: inNew ? there.size : "-", todays_could: its.today.size, todays_used: here.size,
        opened_both: openers.length, used_in_both: inNew ? openers.filter((install) => there.has(install) && here.has(install)).length : "-",
      };
    })).filter((row) => row.new_has_it === "yes" || row.todays_used > 0) },
  ];
}
