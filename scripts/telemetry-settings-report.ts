/**
 * What became of every setting (setting_states, apps/telemetry/README.md) as tables of the telemetry report: one line per
 * setting, phones and computers apart. A setting nobody changed says 0 and one no install could have told of says
 * "not known": an install counts only where its app's list of settings (SETTINGS_LIST) has the setting as it is meant now.
 *
 * The queries add up whole installs, so nothing here holds one install's settings.
 */
import { DEFAULT_SETTINGS } from "../apps/web/src/lib/settings-model.ts";
import { SHARED_SETTING_KEYS } from "../packages/protocol/preferences.ts";
import { countedSetting, TELEMETRY_DEVICE_KINDS, TELEMETRY_SETTING_NAMES, type TelemetryDeviceKind } from "../packages/protocol/telemetry-settings.ts";

type Row = Record<string, unknown>;

export const SETTINGS_TABLE = "Does the receiver keep settings yet";
export const SETTING_SIDES = "Installs that told of their settings in the last 28 days, per kind of device and list of settings, by on how many days the app was opened there (under 7: nothing can be kept yet)";
export const SETTING_STATES = "Each setting's states per kind of device and list";
export const SETTING_USE_OF = "Installs with button counts among those that tell of their settings, per width and list, the last 7 finished days";
export const SETTING_USE = "Counters used by installs that tell of their settings, per width and list, the last 7 finished days";

export const SETTING_OUTCOMES = "Every setting: of the installs that could have told of it (could), how many left it at its default (never), and how many changed it away from that and tried, gave up, have new or kept the change; already: those of them that had it changed before counting began. The least kept first";
export const SETTING_CHOICES = "Which choice, for the settings that have fixed words: installs per word and state";
export const SETTING_USES = "Settings that offer something to press or type in: installs that used it in the last 7 finished days, of those that could have told, in narrow and wide windows";

const NOT_KNOWN = "not known";

const SIDES = `(SELECT install_id, 'phone' AS kind, phone AS side FROM setting_states WHERE phone IS NOT NULL AND day >= date('now', '-28 days')
  UNION ALL SELECT install_id, 'computer' AS kind, computer AS side FROM setting_states WHERE computer IS NOT NULL AND day >= date('now', '-28 days')) AS s`;
/** each install's button counts of the last 7 finished days, for those that tell of their settings: only their app has these counters */
const COUNTED = `(SELECT c.install_id AS install, 'narrow' AS width, c.narrow AS side, t.list AS list FROM counts c JOIN t ON t.install_id = c.install_id WHERE c.narrow IS NOT NULL AND c.day >= date('now', '-7 days') AND c.day < date('now')
  UNION ALL SELECT c.install_id, 'wide', c.wide, t.list FROM counts c JOIN t ON t.install_id = c.install_id WHERE c.wide IS NOT NULL AND c.day >= date('now', '-7 days') AND c.day < date('now')) AS u`;
const TELLING = "WITH t AS (SELECT install_id, MAX(COALESCE(json_extract(phone, '$.list'), 0), COALESCE(json_extract(computer, '$.list'), 0)) AS list FROM setting_states)";
const oneLine = (sql: string): string => sql.replace(/\s+/g, " ").trim();

/** Asked first: a receiver that has no such table yet knows nothing of any setting, and the rest of the report is as before. */
export const SETTINGS_TABLE_QUERY = { title: SETTINGS_TABLE, hidden: true, sql: "SELECT COUNT(*) AS tables FROM sqlite_master WHERE type = 'table' AND name = 'setting_states';" };

export const SETTINGS_QUERIES: ReadonlyArray<{ title: string; sql: string; hidden?: boolean }> = [
  { title: SETTING_SIDES, sql: oneLine(`SELECT s.kind, json_extract(s.side, '$.list') AS list, COUNT(*) AS installs,
    SUM(json_extract(s.side, '$.opened') = 'under_3') AS days_under_3, SUM(json_extract(s.side, '$.opened') = '3_to_6') AS days_3_to_6,
    SUM(json_extract(s.side, '$.opened') = '7_or_more') AS days_7_or_more FROM ${SIDES} GROUP BY s.kind, list ORDER BY s.kind DESC, list;`) },
  { title: SETTING_STATES, hidden: true, sql: oneLine(`SELECT s.kind, json_extract(s.side, '$.list') AS list, item.key AS setting, item.value AS state,
    json_extract(s.side, '$.values.' || item.key) AS word, COUNT(*) AS installs,
    SUM(EXISTS (SELECT 1 FROM json_each(s.side, '$.before') AS b WHERE b.value = item.key)) AS already
    FROM ${SIDES} CROSS JOIN json_each(s.side, '$.states') AS item GROUP BY s.kind, list, setting, state, word;`) },
  { title: SETTING_USE_OF, hidden: true, sql: oneLine(`${TELLING} SELECT u.width, u.list, COUNT(DISTINCT u.install) AS installs FROM ${COUNTED} GROUP BY u.width, u.list;`) },
  { title: SETTING_USE, hidden: true, sql: oneLine(`${TELLING} SELECT u.width, u.list, item.key AS counter, COUNT(DISTINCT u.install) AS installs
    FROM ${COUNTED} CROSS JOIN json_each(u.side, '$.counts') AS item GROUP BY u.width, u.list, counter;`) },
];

const STATES = ["tried", "gave_up", "new", "kept"] as const;
const SHARED: ReadonlySet<string> = new Set(SHARED_SETTING_KEYS);
const sum = (rows: readonly Row[], column = "installs"): number => rows.reduce((total, row) => total + Number(row[column]), 0);
/** the rows of installs whose app tells of a setting that is counted since `since` */
const telling = (rows: readonly Row[], since: number): Row[] => rows.filter((row) => Number(row["list"]) >= since);

/** what a setting is when nobody changes it: a change of one that is on is turning it off */
const DEFAULTS: Readonly<Record<string, unknown>> = { ...DEFAULT_SETTINGS };
function defaultOf(setting: string): string {
  const value = DEFAULTS[setting];
  if (typeof value === "boolean") return value ? "on" : "off";
  if (typeof value === "string") return value === "" ? "(none)" : value;
  if (typeof value === "number") return String(value);
  return value === undefined ? "(not in this version)" : value === null ? "(by device)" : "(a list)";
}

/** One line per counted setting, whether anybody changed it or not. */
export function settingOutcomes(sides: readonly Row[], states: readonly Row[]): Row[] {
  const lines = TELEMETRY_SETTING_NAMES.map((setting) => {
    const { since } = countedSetting(setting);
    const line: Row = { setting, default: defaultOf(setting), shared: SHARED.has(setting) ? "yes" : "" };
    let kept = 0;
    let could = 0;
    for (const kind of TELEMETRY_DEVICE_KINDS) {
      const of = sum(telling(sides, since).filter((row) => row["kind"] === kind));
      const rows = telling(states, since).filter((row) => row["kind"] === kind && row["setting"] === setting);
      const cell = (value: number): number | string => of === 0 ? NOT_KNOWN : value;
      line[`${kind}_could`] = of;
      line[`${kind}_never`] = cell(of - sum(rows));
      for (const state of STATES) line[`${kind}_${state}`] = cell(sum(rows.filter((row) => row["state"] === state)));
      line[`${kind}_already`] = cell(sum(rows, "already"));
      could += of;
      kept += sum(rows.filter((row) => row["state"] === "kept"));
    }
    return { line, share: could === 0 ? Number.POSITIVE_INFINITY : kept / could };
  });
  return lines.sort((a, b) => a.share === b.share ? 0 : a.share - b.share).map(({ line }) => line);
}

/** The fixed words of the settings that were changed, per kind of device: the default has none, it is `never` above. */
export function settingChoices(states: readonly Row[]): Row[] {
  const lines = new Map<string, Row>();
  for (const setting of TELEMETRY_SETTING_NAMES) {
    const { since, words } = countedSetting(setting);
    if (!words) continue;
    for (const kind of TELEMETRY_DEVICE_KINDS satisfies readonly TelemetryDeviceKind[]) for (const word of [...words, null]) {
      const rows = telling(states, since).filter((row) => row["kind"] === kind && row["setting"] === setting && (row["word"] ?? null) === word);
      if (rows.length === 0) continue;
      const line: Row = { setting, kind, word: word ?? "(another)" };
      for (const state of STATES) line[state] = sum(rows.filter((row) => row["state"] === state));
      lines.set(`${setting} ${kind} ${word}`, line);
    }
  }
  return [...lines.values()];
}

/** For each setting that names the counters of its use, how many installs used them. */
export function settingUses(of: readonly Row[], used: readonly Row[]): Row[] {
  return TELEMETRY_SETTING_NAMES.flatMap((setting) => {
    const { since, use = [] } = countedSetting(setting);
    return use.map((counter) => {
      const line: Row = { setting, counter };
      for (const width of ["narrow", "wide"]) {
        const could = sum(telling(of, since).filter((row) => row["width"] === width));
        line[`${width}_could`] = could;
        line[`${width}_used`] = could === 0 ? NOT_KNOWN : sum(telling(used, since).filter((row) => row["width"] === width && row["counter"] === counter));
      }
      return line;
    });
  });
}
