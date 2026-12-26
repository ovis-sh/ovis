import { Awaited } from "../awaited.tsx";
import { later } from "../later.ts";
import type { ScreenProps } from "../main.tsx";
import { language } from "../words.ts";

const useSettings = later(async () => {
  const [{ SettingsView }, { words }] = await Promise.all([
    import("../settings-screen.tsx"),
    language === "ko" ? import("../words/settings/ko.ts") : import("../words/settings/en.ts"),
  ]);
  return { SettingsView, words };
});

/** App settings, loaded when opened. */
export function SettingsScreen(props: ScreenProps) {
  const screen = useSettings();
  return screen ? <screen.SettingsView {...props} w={screen.words} /> : <main className="grid h-full place-items-center bg-panel p-8 text-center text-dim"><Awaited part={useSettings} /></main>;
}
