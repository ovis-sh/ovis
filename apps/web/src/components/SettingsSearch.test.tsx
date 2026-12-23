/** What a person types into the search of Settings, in their own words, and the setting that has to come up. */
import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";

import { AGENT_CATALOG, catalogRow } from "../../../../packages/protocol/agent-catalog.ts";
import { translate } from "../lib/i18n.ts";
import { actUntil, openPage, type Page } from "../lib/page.fixture.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { SETTINGS_STORAGE_KEY } from "../lib/themeBoot.ts";
import { settingsQueryWords } from "../lib/settingsSearch.ts";
import { SettingsResults } from "./SettingsBody.tsx";
import { SettingsQuery } from "./SettingsControls.tsx";
import { SettingsFactsContext } from "./SettingsFacts.tsx";
import { settingsFacts } from "./SettingsPage.fixture.tsx";

const agents = AGENT_CATALOG.filter(({ id }) => id === "claude" || id === "codex").map((entry) => catalogRow(entry, "linux", {
  installed: true, binary: entry.detect.binaries[0] ?? null, on_path: true, version: null, version_error: null, meets_min_version: null,
}));

let page: Page;
let fetch: ReturnType<typeof spyOn<typeof globalThis, "fetch">>;
beforeAll(() => {
  page = openPage();
  page.setGlobals({ ResizeObserver: page.window.ResizeObserver, MutationObserver: page.window.MutationObserver, CSS: page.window.CSS, __APP_VERSION__: "0.5.19" });
  fetch = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (input: string | URL | Request) => {
    const { pathname } = new URL(input instanceof Request ? input.url : String(input), "http://localhost");
    if (pathname.endsWith("/agent-catalog")) return Response.json({ platform: "linux", agents });
    if (pathname.endsWith("/agent-skills")) return Response.json({ app_version: "0.5.19", removed: false, outdated: false, skills: [] });
    return new Response(null, { status: 404 });
  }, { preconnect: globalThis.fetch.preconnect }));
});
afterAll(async () => {
  try { await page.close(); } finally { fetch.mockRestore(); }
});

/** the settings on the screen, by the names links know them by */
function shown(): string[] {
  const rows = [...page.container.querySelectorAll<HTMLElement>(".settings-section > .settings-card > [data-setting], .settings-section > .settings-card > [data-found]")];
  return [...new Set(rows.map((row) => row.dataset["setting"] || row.closest<HTMLElement>("[data-section]")!.dataset["section"]!))];
}

/** what the pages ask the PC for, each with a word that finds it once it came */
const FROM_THE_PC = [["claude", "accounts-claude"], ["codex", "accounts-codex"], ["permissions", "agent-permissions"], ["models", "agent-models"], ["skills", "agent-skills"]] as const;

let opened: "en" | "ko" | null = null;
/** the settings a search shows; in the window of one language only the words change, as they do while a person types, so what came from the PC stays */
async function found(language: "en" | "ko", query: string): Promise<string[]> {
  const facts = settingsFacts();
  const search = (words: string) => page.render(<SettingsProvider key={language}>
    <SettingsFactsContext.Provider value={facts}>
      <SettingsQuery.Provider value={settingsQueryWords(words, (key) => translate(language, key))}><SettingsResults onOpen={() => {}} /></SettingsQuery.Provider>
    </SettingsFactsContext.Provider>
  </SettingsProvider>);
  if (opened !== language) {
    opened = language;
    page.window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ language }));
    for (const [word, setting] of FROM_THE_PC) {
      await search(word);
      await actUntil(() => shown().includes(setting), `${setting} came from the PC`);
    }
  }
  await search(query);
  return shown();
}

const WORDS: readonly (readonly [language: "en" | "ko", query: string, setting: string])[] = [
  // a word written without the space the name has, and names people use that no name or sentence of ours has
  ["ko", "글자크기", "chatFontSize"], ["ko", "다크모드", "mode"], ["ko", "폰트", "font-terminal"], ["ko", "글씨", "uiFontSize"], ["ko", "영어", "language"],
  ["ko", "엔터", "enterSends"], ["ko", "자주 쓰는", "showQuickReplies"], ["ko", "알림 끄기", "push"], ["ko", "알림음", "alertSound"], ["ko", "파일 편집", "editTextFiles"],
  ["ko", "화면 꺼짐", "phone-more"], ["ko", "느려", "phone-more"], ["ko", "버그", "about"], ["ko", "토큰", "showUsage"],
  ["en", "darkmode", "mode"], ["en", "typeface", "font-interface"], ["en", "japanese", "language"], ["en", "quota", "showUsage"], ["en", "latency", "phone-more"], ["en", "bug", "about"],
  // what is wanted when something is wrong: each sign-in, and an agent by its name
  ["ko", "로그인", "accounts-claude"], ["ko", "로그인", "devices"], ["ko", "로그아웃", "devices"], ["ko", "기기 삭제", "devices"], ["en", "log in", "accounts-codex"], ["en", "codex", "accounts-codex"],
  ["en", "skills", "agent-skills"], ["en", "approve", "agent-permissions"], ["ko", "허용", "agent-permissions"],
  // typed as one word, with what every setting answers to, or in English
  ["ko", "언어변경", "language"], ["ko", "모델변경", "agent-models"], ["ko", "기기연결", "devices"], ["ko", "남은토큰", "showUsage"], ["ko", "theme", "mode"], ["en", "change model", "agent-models"],
];

test("a search finds a setting by what people call it", async () => {
  const missed: string[] = [];
  for (const [language, query, setting] of WORDS) {
    const settings = await found(language, query);
    if (!settings.includes(setting)) missed.push(`${query} → ${setting}, found ${settings.join(" ") || "nothing"}`);
  }
  expect(missed).toEqual([]);
}, 30_000);

test("what is called just that comes first, then what has the words in its name", async () => {
  expect((await found("ko", "권한"))[0]).toBe("agent-permissions");
  expect((await found("ko", "모델"))[0]).toBe("agent-models");
  expect((await found("en", "codex"))[0]).toBe("accounts-codex");
  expect((await found("en", "language"))[0]).toBe("language");
  expect((await found("en", "font size"))[0]).toBe("uiFontSize");
});

test("with nothing called just that, what comes near it is shown, and said to be", async () => {
  expect(await found("en", "zebra thinking")).toEqual([]);
  expect(page.one(".settings-search-empty").textContent).toBe("");
  await actUntil(() => page.one(".settings-search-near").textContent !== "", "the nearest settings are shown");
  expect(page.one(".settings-search-near").textContent).toBe("No exact match. The closest settings:");
  expect(page.container.querySelector('.settings-card > [data-setting="showThinking"]')).not.toBeNull();
  expect(await found("en", "thinking")).toContain("showThinking");
  expect(page.one(".settings-search-near").textContent).toBe("");

  expect(await found("en", "zebra")).toEqual([]);
  expect(page.one(".settings-search-empty").textContent).toBe("No settings match.");
});

test("a search for one agent shows that agent alone", async () => {
  const names = async (query: string) => { await found("en", query); return [...page.container.querySelectorAll<HTMLElement>("li[data-agent]")].map((row) => row.dataset["agent"]); };
  expect(await names("codex")).toEqual(["codex"]);
  expect(await names("agents")).toEqual(["claude", "codex"]);
  expect(await names("scrollback")).toEqual([]);
});
