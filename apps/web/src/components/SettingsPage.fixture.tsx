/** Pages of Settings as its window draws them, for a test of the rows on them: what the app would tell the window stands in. */
import type { AppActions } from "../lib/actions.ts";
import type { SettingsPageId } from "../lib/settingsPages.ts";
import type { UpdatesModel } from "../lib/updates.ts";
import { SettingsPageBody } from "./SettingsBody.tsx";
import { SettingsFactsContext, type SettingsFacts } from "./SettingsFacts.tsx";

const noop = (): void => {};

/** a PC with one browser signed in to it and nothing going on */
export function settingsFacts(over: Partial<SettingsFacts> = {}): SettingsFacts {
  return {
    machines: [], watching: false, pcSettings: null, narrow: false, openPage: noop,
    onClose: noop, onUsageLogin: noop, onOpenPane: noop, actions: {} as AppActions,
    updates: { status: null, error: null, busy: false, needsReload: false, reload: null, notes: null, installed: null, request: async () => undefined, failure: null, offered: null } as unknown as UpdatesModel,
    auth: null, herdrVersion: null, security: { state: "absent" },
    onEnableNotifications: async () => "sent", onDisableNotifications: async () => {},
    saveError: null, savePaused: false, saveRetrying: false, onRetrySave: noop,
    ...over,
  };
}

/** `pages` one under the other, inside the test's own SettingsProvider */
export function SettingsPagesFixture({ pages, facts }: { pages: readonly SettingsPageId[]; facts?: Partial<SettingsFacts> }) {
  const told = settingsFacts(facts);
  return <SettingsFactsContext.Provider value={told}>{pages.map((page) => <SettingsPageBody key={page} page={page} narrow={told.narrow} />)}</SettingsFactsContext.Provider>;
}
