import type { Pc } from "../../../next/protocol/v1.ts";
import type { SharedPreferences, SharedSettingKey } from "../../../packages/protocol/preferences.ts";

/** The settings of all devices that the new screens (next/) read. The others are read only by today's. */
const READ: readonly SharedSettingKey[] = [
  "claudeLaunchMode", "claudeLaunchModel", "claudeLaunchEffort", "codexLaunchMode", "codexLaunchModel", "codexLaunchEffort", "agentPermissions", "agentModels",
];

/** Those that somebody chose, on whichever device. */
export const nextSettings = (chosen: SharedPreferences["settings"]): NonNullable<Pc["settings"]> =>
  Object.fromEntries(READ.flatMap((name) => name in chosen ? [[name, chosen[name]]] : []));
