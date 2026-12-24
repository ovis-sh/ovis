/**
 * The new Ovis (next/) beside today's, as tables of the telemetry report, for the last 28 finished days: how many opened
 * the new screens, how many of them went back to today's and stayed there, what they used there that the new ones do not
 * have, and what is used in both. Only days of apps that have both are asked (`next_surfaces` is told, 0.6 on).
 *
 * A phone or a computer is the kind of screen in the first table, and the width of the window, narrow or wide, in the others.
 */
import { DONE, PRESSED } from "../next/protocol/counted.ts";
import { TELEMETRY_COUNTERS, TELEMETRY_HOST_COUNTERS } from "../packages/protocol/telemetry.ts";
import { FEATURES } from "./telemetry-features-report.ts";

type Row = Record<string, unknown>;

export const SCREENS_COLUMN = "Does the receiver keep the counts of the new screens yet";
const OPENED = "Days each install opened the new and today's screens (read for the tables below, never printed)";
const USED = "Days each install used each thing on the new and today's screens (read for the tables below, never printed)";
export const SCREENS_OPENED = "The new screens and today's, the last 28 finished days: installs of 0.6 on, those that opened the new ones, and what each opened on the last three days it was used: the new ones alone, both, today's alone after the new ones (went_back), or today's without ever opening the new ones";
export const SCREENS_CHANGED = "Changes from one to the other in the same tab, the last 28 finished days: installs that changed at least once, those that did on two days or more, and all their days with one";
export const SCREENS_MISSING = "What installs that opened the new screens still used in today's, and the new ones do not count as theirs, the last 28 finished days; went_back_used are those of them that went back and stayed";
export const SCREENS_USE = "Everything counted on the new screens and today's, the last 28 finished days: installs that opened each (could) and used it there, and of those that opened both, how many used it in both";

/** Asked first, as FEATURES_COLUMN_QUERY. */
export const SCREENS_COLUMN_QUERY = { title: SCREENS_COLUMN, hidden: true, sql: "SELECT COUNT(*) AS tables FROM sqlite_master WHERE type = 'table' AND name = 'counts' AND sql LIKE '%next_narrow TEXT%';" };

const PHONES = "('android-app', 'ios-app', 'mobile-browser', 'mobile-pwa')";
/** A day as a bit: 1 for yesterday, 2 for the day before. */
const BIT = "(1 << (CAST(julianday(date('now')) - julianday(day) AS INTEGER) - 1))";
const KNOWN = "k AS (SELECT day, install_id, usage FROM active WHERE json_type(usage, '$.next_surfaces') = 'array' AND day >= date('now', '-28 days') AND day < date('now'))";
const SIDES = [["phone", "new", "next_narrow"], ["computer", "new", "next_wide"], ["phone", "today", "narrow"], ["computer", "today", "wide"]] as const;

export const SCREENS_QUERIES = [
  { title: OPENED, hidden: true, sql: `WITH ${KNOWN},
    d AS (${[["new", "next_surfaces"], ["today", "surfaces"]].map(([client, key]) =>
      `SELECT DISTINCT '${client}' AS client, CASE WHEN s.value IN ${PHONES} THEN 'phone' ELSE 'computer' END AS side, day, install_id FROM k CROSS JOIN json_each(k.usage, '$.${key}') AS s`).join(" UNION ALL ")})
    SELECT side, client, install_id AS install, SUM(${BIT}) AS days FROM d GROUP BY side, client, install_id;` },
  // of each counter the days it was used, and under no name the days that client was open at all
  { title: USED, hidden: true, sql: `WITH ${KNOWN},
    d AS (${SIDES.map(([side, client, column]) => `SELECT '${side}' AS side, '${client}' AS client, counts.day, counts.install_id, counts.${column} AS told FROM counts JOIN k ON k.day = counts.day AND k.install_id = counts.install_id WHERE counts.${column} IS NOT NULL`).join(" UNION ALL ")}),
    n AS (SELECT side, client, install_id, day, '' AS name FROM d UNION ALL SELECT d.side, d.client, d.install_id, d.day, item.key FROM d CROSS JOIN json_each(d.told, '$.counts') AS item),
    b AS (SELECT side, client, install_id, name, SUM(${BIT}) AS days FROM n GROUP BY side, client, install_id, name)
    SELECT side, client, install_id AS install, group_concat(name || ':' || days) AS used FROM b GROUP BY side, client, install_id;` },
].map((query) => ({ ...query, sql: query.sql.replace(/\s+/g, " ") }));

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
type Stays = "new_alone" | "both" | "went_back" | "never_new";
function staysWith(opened: number, today: number): Stays {
  const last = lastThree(opened | today);
  return (last & opened) === 0 ? opened === 0 ? "never_new" : "went_back" : (last & today) === 0 ? "new_alone" : "both";
}
const percent = (part: number, of: number): number | "-" => of === 0 ? "-" : Math.round(1000 * part / of) / 10;

/** The four tables, from what the two queries read. */
export function screens(opened: readonly Row[], used: readonly Row[]): { title: string; rows: Row[] }[] {
  const both = (["phone", "computer"] as const).map((side) => {
    const open = new Map<string, { new: number; today: number }>();
    for (const row of opened) if (row["side"] === side) open.set(String(row["install"]), { ...open.get(String(row["install"])) ?? { new: 0, today: 0 }, [String(row["client"])]: Number(row["days"]) });
    const stays = new Map([...open].map(([install, days]) => [install, staysWith(days.new, days.today)]));
    const uses = (client: "new" | "today") => new Map(used.filter((row) => row["side"] === side && row["client"] === client)
      .map((row) => [String(row["install"]), new Map(String(row["used"]).split(",").map((part): [string, number] => { const [name, days] = part.split(":"); return [name!, Number(days)]; }))]));
    return { side, stays, new: uses("new"), today: uses("today") };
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
      return { change, side: its.side, of: its.new.size, installs: did.size, two_days_or_more: [...did.values()].filter((days) => count(days) > 1).length, all_days: sum(did.values()) };
    })) },
    { title: SCREENS_MISSING, rows: both.flatMap((its) => THINGS.filter(({ inNew }) => !inNew).map(({ feature, names }) => {
      const openers = [...its.new.keys()], did = who(its.today, names), those = openers.filter((install) => did.has(install)), back = openers.filter((install) => its.stays.get(install) === "went_back");
      return { feature, side: its.side, opened_new: openers.length, used_in_todays: those.length, percent: percent(those.length, openers.length), all_days: sum(those.map((install) => did.get(install)!)), went_back: back.length, went_back_used: back.filter((install) => did.has(install)).length };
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
