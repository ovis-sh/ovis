import { language } from "../words.ts";
import { words as en, type SettingsWords } from "./settings/en.ts";
import { words as ko } from "./settings/ko.ts";
import { words as ja } from "./settings/ja.ts";
import { words as zh } from "./settings/zh.ts";

const byLanguage: Readonly<Record<string, SettingsWords>> = { en, ko, ja, zh };
export const settingsWords: SettingsWords = byLanguage[language] ?? en;
export type { SettingsWords };
