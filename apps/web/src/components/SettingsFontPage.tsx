import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Radio } from "@base-ui/react/radio";
import { RadioGroup } from "@base-ui/react/radio-group";
import { Check, ChevronDown, Search } from "lucide-react";

import { chatFontStack, deviceHasFont, sanitizeFontFamily, terminalFontStack } from "../lib/fontFamily.ts";
import { CODE_FONTS, familyValue, fontsHere, sameFamily, servedFamilies, TEXT_FONTS } from "../lib/fontList.ts";
import { useT, type Translate } from "../lib/i18n.ts";
import { canListInstalledFonts, filterFamilies, isMonospaceFamily, queryInstalledFonts } from "../lib/installedFonts.ts";
import { chatFontSize, MOBILE_TERMINAL_QUERY, terminalFontSize, uiFontSize, useSettings } from "../lib/settings.ts";
import type { Settings } from "../lib/settings-model.ts";
import { UI_FONT_PRESET_FAMILY, UI_FONT_STACK, uiFontStack } from "../lib/typography.ts";
import { useMediaQuery } from "../lib/useMediaQuery.ts";
import { pickAnEnd, SettingsGroup } from "./SettingsControls.tsx";
import { ROW_BUTTON } from "./SettingsRows.tsx";

export type FontPlace = "interface" | "terminal" | "chat";

const KEY = { interface: "uiFontFamily", terminal: "terminalFontFamily", chat: "chatFontFamily" } as const satisfies Record<FontPlace, keyof Settings>;

/** more than a person looks through: the filter narrows them */
const SHOWN = 150;

/** what a place draws in when no font is chosen for it */
function defaultName(place: FontPlace, t: Translate): string {
  return place === "chat" ? t("Same as the interface") : `${t("Default")} · ${place === "terminal" ? "JetBrains Mono" : "Pretendard"}`;
}

/** the font of a place by the name its page gives it */
export function fontName(place: FontPlace, settings: Settings, t: Translate): string {
  const family = settings[KEY[place]];
  if (family === "") return place === "chat" ? t("Same as the interface") : t("Default");
  if (family === UI_FONT_PRESET_FAMILY.system) return t("System");
  return family.replace(/"/g, "");
}

export function fontWords(place: FontPlace, t: Translate): string {
  return `${t("typeface lettering")} ${t("Default")} ${t("System")} Noto Sans ${(place === "terminal" ? CODE_FONTS : TEXT_FONTS).join(" ")}`;
}

/** all the fonts of this device, for a terminal its fixed-width ones: measured a few at a time, so the page keeps answering */
async function allFonts(place: FontPlace): Promise<string[] | null> {
  const fonts = await queryInstalledFonts();
  if (fonts.status !== "granted") return null;
  if (place !== "terminal") return fonts.families;
  const fixed: string[] = [];
  for (let at = 0; at < fonts.families.length; at += 40) {
    fixed.push(...fonts.families.slice(at, at + 40).filter(isMonospaceFamily));
    await new Promise((resolve) => setTimeout(resolve));
  }
  return fixed;
}

/**
 * One font out of a list, each name in its own letters: nothing is typed. Only Chromium tells a page every font it has,
 * and asks the person first, so the list is the well-known ones this device has and those the PC serves, and "All fonts
 * on this device" where that can be asked. A field to search stands over the long list, and where a computer's browser
 * cannot give one. A name typed in an earlier version stays an entry.
 */
function FontPage({ place }: { place: FontPlace }) {
  const { settings, update } = useSettings();
  const t = useT();
  const mobile = useMediaQuery(MOBILE_TERMINAL_QUERY);
  const touch = useMediaQuery("(pointer: coarse)");
  const key = KEY[place];
  const value = settings[key];
  // the choice this page was opened with stays offered while it is open, so a name typed long ago is one tap away
  const [opened] = useState(value);
  const here = useMemo(() => fontsHere(place === "terminal" ? CODE_FONTS : TEXT_FONTS), [place]);
  const [served, setServed] = useState<readonly string[]>([]);
  const [all, setAll] = useState<readonly string[] | null>(null);
  const [reading, setReading] = useState(false);
  const [refused, setRefused] = useState(false);
  const [query, setQuery] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  const searchable = all !== null || refused || !touch && !canListInstalledFonts();
  useEffect(() => { if (all !== null || refused) searchRef.current?.focus(); }, [all, refused]);
  useEffect(() => {
    let live = true;
    servedFamilies().then((families) => { if (live) setServed(families); }, () => {});
    return () => { live = false; };
  }, []);

  const presets: { value: string; name: string; family?: string }[] = [
    { value: "", name: defaultName(place, t), ...(place === "chat" ? {} : { family: place === "terminal" ? terminalFontStack("") : UI_FONT_STACK }) },
    ...(place === "terminal" ? [] : [{ value: UI_FONT_PRESET_FAMILY.system, name: t("System"), family: "system-ui, sans-serif" }, { value: UI_FONT_PRESET_FAMILY.noto, name: "Noto Sans", family: uiFontStack(UI_FONT_PRESET_FAMILY.noto) ?? "" }]),
  ];
  const named = [...new Set([...served, ...(all ?? here)])].filter((name) => !presets.some((preset) => preset.value !== "" && sameFamily(preset.value, name)));
  const isListed = (family: string): boolean => [...presets.map((preset) => preset.value), ...named].some((entry) => sameFamily(entry, family));
  const own = [...new Set([value, opened])].filter((family) => !isListed(family));
  const typed = query.trim();
  // a font this device has that no list holds: its whole name finds it
  const byName = typed !== "" && !isListed(typed) && deviceHasFont(typed) && (place !== "terminal" || isMonospaceFamily(typed)) ? [typed] : [];
  const found = [...byName, ...filterFamilies(named, typed)];
  const chosen = [...presets.map((preset) => preset.value), ...own, ...found.map(familyValue)].find((entry) => sameFamily(entry, value)) ?? null;

  const option = (family: string, name: ReactNode, drawn: string | undefined, note?: string): ReactNode => (
    <Radio.Root key={family} value={family} nativeButton render={<button type="button" />} data-font={family}
      className="settings-row settings-font-option w-full bg-transparent text-start text-text-strong cursor-pointer first:rounded-t-lg last:rounded-b-lg hover-fine:hover:bg-hover active:bg-hover focus-visible:[outline:var(--ring)] focus-visible:outline-offset-[var(--ring-inset-offset)] [&>svg]:w-[var(--icon-size-md)] [&>svg]:h-[var(--icon-size-md)]">
      <span className="settings-row-text">
        <span className="min-w-0 overflow-hidden text-ellipsis whitespace-nowrap text-md" style={drawn === undefined ? undefined : { fontFamily: drawn }}>{name}</span>
        {note !== undefined && <span className="text-text-dim text-xs">{note}</span>}
      </span>
      {family === chosen && <Check className="text-accent" aria-hidden="true" />}
    </Radio.Root>
  );
  const label = t(place === "interface" ? "Interface font" : place === "terminal" ? "Terminal font" : "Chat font");
  const behind = place === "terminal" ? "var(--font-mono)" : "var(--font-ui)";
  const sample = place === "terminal" ? { fontSize: terminalFontSize(settings, mobile), fontFamily: terminalFontStack(value) }
    : place === "chat" ? { fontSize: chatFontSize(settings), fontFamily: chatFontStack(value) ?? undefined } : { fontSize: uiFontSize(settings) };
  return (
    <>
      <SettingsGroup section="fonts">
        <div className="settings-item" aria-hidden="true">
          <div className={`flex flex-col gap-1 px-3 py-3 overflow-hidden rounded-md border border-border ${place === "terminal" ? "bg-[var(--term-bg)] text-[var(--term-fg)]" : "bg-bg text-text"}`} style={sample}>
            {place === "terminal"
              ? <><span className="truncate">$ git status</span><span className="truncate">{t("Text in a terminal")} 0O 1lI</span><span>┌──────┐</span><span>└──────┘</span></>
              : <><span className="truncate">{t(place === "chat" ? "Messages in the chat" : "Menus and buttons")}</span><span className="truncate">AaBbCc 0123456789</span></>}
          </div>
        </div>
      </SettingsGroup>
      <SettingsGroup>
        {searchable && <div className="settings-item">
          <span className="relative flex items-center">
            <Search className="absolute left-3 w-[var(--icon-size-md)] h-[var(--icon-size-md)] text-text-dim pointer-events-none" aria-hidden="true" />
            <input ref={searchRef} type="search" className="input settings-font-search box-border w-full min-w-0 pl-[calc(var(--space-3)+var(--icon-size-md)+var(--space-2))]" value={query} placeholder={t("Search fonts")} aria-label={t("Search fonts")} spellCheck={false} autoCapitalize="off" autoCorrect="off" autoComplete="off"
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== "Escape" || event.nativeEvent.isComposing || query === "") return;
                event.stopPropagation();
                setQuery("");
              }} />
          </span>
          {refused && <p className="settings-hint m-0" role="status">{t("Installed fonts could not be listed. Search for one by its name.")}</p>}
        </div>}
        <RadioGroup aria-label={label} value={chosen} onValueChange={(next) => { if (next !== null) update({ [key]: next }); }} onKeyDown={pickAnEnd} className="settings-fonts flex flex-col [&>*+*]:border-t [&>*+*]:border-border-hairline">
          {typed === "" && presets.map((preset) => option(preset.value, preset.name, preset.family))}
          {typed === "" && own.map((family) => option(family, family.replace(/"/g, ""), `${sanitizeFontFamily(family)}, ${behind}`, t("Your own font")))}
          {found.slice(0, SHOWN).map((name) => option(familyValue(name), name, `${familyValue(name)}, ${behind}`, served.includes(name) ? t("From this PC") : undefined))}
        </RadioGroup>
        {typed !== "" && found.length === 0 && <p className="settings-item settings-hint" role="status">{t("No fonts found")}</p>}
        {found.length > SHOWN && <p className="settings-item settings-hint" role="status">{t("Showing the first {count} fonts. Search to narrow the list.", { count: SHOWN })}</p>}
        {!searchable && canListInstalledFonts() && (
          <button type="button" className={ROW_BUTTON} aria-disabled={reading || undefined} aria-busy={reading} onClick={() => {
            // the click is the gesture the permission prompt needs
            if (reading) return;
            setReading(true);
            void allFonts(place).then((fonts) => { setAll(fonts); setRefused(fonts === null); }).finally(() => setReading(false));
          }}>
            <span className="settings-row-text text-sm">{t(reading ? "Loading…" : "All fonts on this device")}</span>
            <ChevronDown aria-hidden="true" />
          </button>
        )}
      </SettingsGroup>
    </>
  );
}

export const InterfaceFontPage = (): ReactNode => <FontPage place="interface" />;
export const TerminalFontPage = (): ReactNode => <FontPage place="terminal" />;
export const ChatFontPage = (): ReactNode => <FontPage place="chat" />;
