import type { Pc } from "../../../next/protocol/v1.ts";
import { NEXT_READ_KEYS, projectNextSettings, SHARED_PREFERENCE_KEYS, type PreferencesConflictBody, type SharedPreferenceKey } from "../../../next/protocol/preferences.ts";
import type { PreferencesConflict, SharedPreferences, SharedSettingKey } from "../../../packages/protocol/preferences.ts";

type Exact<A, B> = [A] extends [B] ? ([B] extends [A] ? true : never) : never;
/** Compile-time lock keeping next/protocol/preferences.ts in sync with packages/protocol/preferences.ts. */
export const NEXT_PREFERENCES_CONTRACT: { readonly keysExact: Exact<SharedPreferenceKey, SharedSettingKey>; readonly conflictCodeExact: Exact<PreferencesConflictBody["error"]["code"], PreferencesConflict["error"]["code"]>; readonly readKeys: readonly SharedSettingKey[]; readonly allKeys: readonly SharedSettingKey[] } = {
  keysExact: true, conflictCodeExact: true, readKeys: NEXT_READ_KEYS, allKeys: SHARED_PREFERENCE_KEYS,
};

/** Those that somebody chose, on whichever device. A choice from before there was one theme for light and one for dark is both, as in today's client. Of the themes somebody brought along only which of them is chosen: their colours are worked out by today's client. */
export const nextSettings = (chosen: SharedPreferences["settings"]): NonNullable<Pc["settings"]> => projectNextSettings(chosen);
