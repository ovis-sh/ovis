import { afterEach, describe, expect, it } from "bun:test";

import { currentLanguage, setCurrentLanguage, translate, type Language } from "./i18n.ts";
import { heldWords, looserWords, matchesSettingsQuery, settingsQueryWords } from "./settingsSearch.ts";

const language = currentLanguage();
afterEach(() => setCurrentLanguage(language));

const words = (language: Language, query: string): string[] => settingsQueryWords(query, (key) => translate(language, key));

describe("the search of Settings", () => {
  it("leaves out what every setting answers to, in the language's own way of writing it", () => {
    const read = (language: Language, ...queries: string[]) => queries.map((query) => words(language, query).join(" "));
    expect(read("en", "change language", "how to turn off alerts", "fonts", "access", "Reset")).toEqual(["language", "alert", "font", "access", "reset"]);
    expect(read("ko", "언어변경", "글꼴 바꾸기", "테마 변경하기", "PC추가", "how to change font")).toEqual(["언어", "글꼴", "테마", "pc 추가", "font"]);
    expect([...read("ja", "言語変更"), ...read("zh", "更改语言")]).toEqual(["言語", "语言"]);
    // with nothing else typed they are what is looked for
    expect([...read("en", "settings", " "), ...read("ko", "설정")]).toEqual(["settings", "", "설정"]);
  });

  it("finds words typed as one in a text that writes them apart", () => {
    const found = (language: Language, query: string, text: string) => matchesSettingsQuery(words(language, query), text);
    expect([found("ko", "글자크기", "채팅 글자 크기"), found("en", "darkmode", "Dark mode"), found("ko", "기기연결", "다른 기기를 이 PC에 연결합니다"), found("ja", "端末追加", "別の端末を追加")]).toEqual([true, true, true, true]);
    expect([found("ko", "기기연결", "다른 기기"), found("en", "modeldark", "Dark model"), found("en", "...", "Dark mode"), found("en", "|", "Dark mode")]).toEqual([false, false, false, false]);
    // two words that only begin another one are not it
    expect([found("en", "theme", "above the message box"), found("en", "inter", "Find in terminal"), found("en", "wifi", "Same Wi-Fi"), found("en", "darkmod", "Dark mode")]).toEqual([false, false, true, true]);
  });

  it("knows a setting by its English name in every language", () => {
    setCurrentLanguage("ko");
    expect([matchesSettingsQuery(words("ko", "language"), "언어"), matchesSettingsQuery(words("ko", "language"), "테마")]).toEqual([true, false]);
  });

  it("asks for less when nothing holds it all, and not again for the same", () => {
    expect([looserWords(["collapse", "message"]), looserWords(["메시지접기"]), looserWords(["안", "울려"])]).toEqual([["collapse|message"], ["메시|시지|지접|접기"], ["울려"]]);
    expect([looserWords(["language"]), looserWords(["언어"]), looserWords([])]).toEqual([null, null, null]);
    expect(matchesSettingsQuery(["collapse|message"], "Collapse work")).toBe(true);
    expect([heldWords(["collapse|message"], "Collapse work"), heldWords(["collapse|message"], "Collapse messages"), heldWords(["chat", "font"], "Chat font size"), heldWords(["sign", "in"], "Show in sidebar")]).toEqual([1, 2, 2, 0]);
  });
});
