import type { Pc } from "../../../next/protocol/v1.ts";
import { normalizeThemeChange, type SharedPreferences, type SharedSettingKey } from "../../../packages/protocol/preferences.ts";

/** The settings of all devices that the new screens (next/) read. The others are read only by today's. */
const READ: readonly SharedSettingKey[] = [
  "theme", "darkTheme", "lightTheme", "language", "showThinking", "quickReplies",
  "claudeLaunchMode", "claudeLaunchModel", "claudeLaunchEffort", "codexLaunchMode", "codexLaunchModel", "codexLaunchEffort", "agentPermissions", "agentModels",
];

/** Those that somebody chose, on whichever device. Where the choice is from before there was one theme for light and one for dark, it is that of the side it was made for. Of the themes somebody brought along only which of them is chosen: their colours are worked out by today's client. */
export function nextSettings(chosen: SharedPreferences["settings"]): NonNullable<Pc["settings"]> {
  const { settings } = normalizeThemeChange({}, { settings: chosen }), brought = settings.customThemes as { dark: string | null; light: string | null } | undefined;
  return { ...Object.fromEntries(READ.flatMap((name) => name in settings ? [[name, settings[name]]] : [])), ...brought && { customThemes: { dark: brought.dark, light: brought.light } } };
}
