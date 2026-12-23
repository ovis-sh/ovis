import { useContext, useState } from "react";
import { ChevronDown, Languages } from "lucide-react";

import { chosenTheme, customRow, customRowId, drawnTheme } from "../lib/customThemes.ts";
import { chatFontStack, terminalFontStack } from "../lib/fontFamily.ts";
import { LANGUAGE_NAMES, LANGUAGE_SETTINGS, useT, type Translate } from "../lib/i18n.ts";
import { chatFontSize, MARKDOWN_STYLES, MOBILE_TERMINAL_QUERY, terminalFontSize, terminalLineHeightSetting, uiFontSize, useSettings, type MarkdownStyle } from "../lib/settings.ts";
import { WORKING_STYLES, type WorkingStyle } from "../lib/settings-model.ts";
import { CHAT_FONT_MAX, CHAT_FONT_MIN, TERMINAL_FONT_MAX, TERMINAL_FONT_MIN, TERMINAL_LINE_HEIGHT_MAX, TERMINAL_LINE_HEIGHT_MIN, TERMINAL_LINE_HEIGHT_STEP } from "../lib/settings-sanitize.ts";
import { isThemeId, pickTheme, rowFor, THEME_IDS, type Mode, type ThemeId } from "../lib/themes.ts";
import { UI_FONT_MAX, UI_FONT_MIN } from "../lib/typography.ts";
import { useMediaQuery } from "../lib/useMediaQuery.ts";
import { useVisibleAnimation } from "../lib/visibleAnimation.ts";
import { Markdown } from "./Markdown.tsx";
import { Segmented, SettingsGroup, SettingsRow, SettingsSelect, Stepper } from "./SettingsControls.tsx";
import type { SettingsHere } from "./SettingsFacts.tsx";
import { BothThemes, PictureChoice, type Picture } from "./SettingsPictures.tsx";
import { ROW_BUTTON, SettingsIcons } from "./SettingsRows.tsx";
import { THEME_NAMES, ThemeArt } from "./ThemeCard.tsx";
import { themeLabel } from "./ThemeFiles.tsx";
import { WorkingSpark, WorkingWool } from "./WorkingSpark.tsx";

/** System, Light or Dark, each drawn in the colors this person has chosen for it */
export function ThemeRow() {
  const { settings, update } = useSettings();
  const t = useT();
  const light = drawnTheme(settings, "light");
  const dark = drawnTheme(settings, "dark");
  return (
    <SettingsRow label={t("Theme")} description={t("Dark and Light keep one look; System follows each device's own dark or light mode. The choice applies on every device.")} keywords={t("dark mode night background")} wide reset={["theme"]}>
      <PictureChoice label={t("Theme")} value={settings.theme} onChange={(theme) => update({ theme })} pictures={[
        { value: "system", name: t("System"), picture: <BothThemes light={light} dark={dark} /> },
        { value: "light", name: t("Light"), picture: <ThemeArt row={light} /> },
        { value: "dark", name: t("Dark"), picture: <ThemeArt row={dark} /> },
      ]} />
    </SettingsRow>
  );
}

export function LanguageRow() {
  const { settings, update } = useSettings();
  const t = useT();
  const icons = useContext(SettingsIcons);
  // the choices by the names they show: a search finds the row by a language's own name too
  const languages = LANGUAGE_SETTINGS.map((language) => ({ language, name: language === "system" ? t("System") : LANGUAGE_NAMES[language] }));
  return (
    <SettingsRow icon={icons ? Languages : undefined} label={t("Language")} description={t("The language of the app. System follows each browser's language; a language chosen here applies on every device.")} keywords={`${languages.map(({ name }) => name).join(" ")} Language ${t("English Korean Japanese Chinese translation")}`} htmlFor="settings-language" reset={["language"]}>
      <SettingsSelect id="settings-language" value={settings.language} onChange={(event) => update({ language: event.target.value as typeof settings.language })}>
        {languages.map(({ language, name }) => <option key={language} value={language}>{name}</option>)}
      </SettingsSelect>
    </SettingsRow>
  );
}

/** the theme in use by its name: both where the device's own mode picks between them */
export function colorsName({ settings }: SettingsHere, t: Translate): string {
  const name = (side: Mode): string => chosenTheme(settings.customThemes, side)?.name ?? t(THEME_NAMES[side === "dark" ? settings.darkTheme : settings.lightTheme]);
  return [...new Set(settings.theme === "system" ? [name("light"), name("dark")] : [name(settings.theme)])].join(" · ");
}

/** the names of the themes, for a search that should find the page of colors by one */
export function themeWords(t: Translate): string {
  return `${t("Theme")} ${t("Dark theme")} ${t("Light theme")} ${THEME_IDS.map((id) => t(THEME_NAMES[id])).join(" ")}`;
}

/** the themes of one side to choose from, its own first; those made for the other side only when asked for */
function ThemeGrid({ side }: { side: Mode }) {
  const { settings, update } = useSettings();
  const t = useT();
  const [all, setAll] = useState(false);
  const custom = settings.customThemes;
  const imported = chosenTheme(custom, side);
  const current = imported ? customRowId(imported.id) : side === "dark" ? settings.darkTheme : settings.lightTheme;
  const label = t(side === "dark" ? "Dark theme" : "Light theme");
  const onSide = (id: ThemeId): boolean => rowFor(id, side).mode === side;
  const pictures: Picture<string>[] = [
    ...custom.themes.map((theme) => ({ value: customRowId(theme.id), name: themeLabel(t, theme, custom.themes), picture: <ThemeArt row={customRow(theme, side)} /> })),
    ...[...THEME_IDS.filter(onSide), ...THEME_IDS.filter((id) => !onSide(id) && (all || id === current))].map((id) => ({ value: id, name: t(THEME_NAMES[id]), picture: <ThemeArt row={rowFor(id, side)} /> })),
  ];
  const pick = (value: string): void => update((latest) => {
    const theme = latest.customThemes.themes.find((entry) => customRowId(entry.id) === value);
    if (theme !== undefined) return { customThemes: { ...latest.customThemes, [side]: theme.id } };
    return isThemeId(value) ? { ...pickTheme(latest, side, value), customThemes: { ...latest.customThemes, [side]: null } } : {};
  });
  return (
    <SettingsGroup section={side === "dark" ? "dark-theme" : "light-theme"}>
      <SettingsRow label={label} description={t(side === "dark" ? "Shown in dark mode" : "Shown in light mode")} reset={[side === "dark" ? "darkTheme" : "lightTheme"]}
        resetAlso={{ changed: custom[side] !== null, restore: () => update((latest) => ({ customThemes: { ...latest.customThemes, [side]: null } })) }} />
      <div className="settings-item theme-grid border-t-0 pt-0">
        <PictureChoice label={label} value={current} pictures={pictures} onChange={pick} dots={false} className="grid-flow-row items-start grid-cols-[repeat(auto-fill,minmax(6em,1fr))]" />
      </div>
      <button type="button" className={ROW_BUTTON} aria-expanded={all} onClick={() => setAll(!all)}>
        <span className="settings-row-text text-sm">{t(side === "dark" ? "Show light themes too" : "Show dark themes too")}</span>
        <ChevronDown className={all ? "rotate-180" : undefined} aria-hidden="true" />
      </button>
    </SettingsGroup>
  );
}

/** the colors of the light and of the dark theme, those on the screen now first */
export function ColorsPage() {
  const { settings } = useSettings();
  const systemDark = useMediaQuery("(prefers-color-scheme: dark)");
  const dark = settings.theme === "system" ? systemDark : settings.theme === "dark";
  return <>
    <ThemeGrid side={dark ? "dark" : "light"} />
    <ThemeGrid side={dark ? "light" : "dark"} />
  </>;
}

/** the three places text stands in, each in the size and the font it has now */
export function TextSample() {
  const { settings } = useSettings();
  const t = useT();
  const mobile = useMediaQuery(MOBILE_TERMINAL_QUERY);
  return (
    <div className="settings-item text-sample" aria-hidden="true">
      <div className="flex flex-col overflow-hidden rounded-md border border-border bg-bg text-text">
        <span className="px-3 py-2 truncate border-b border-border-hairline bg-panel font-medium text-text-strong" style={{ fontSize: uiFontSize(settings) }}>{t("Menus and buttons")}</span>
        <span className="px-3 py-2 truncate" style={{ fontSize: chatFontSize(settings), fontFamily: chatFontStack(settings.chatFontFamily) ?? undefined }}>{t("Messages in the chat")}</span>
        <span className="px-3 py-2 truncate bg-[var(--term-bg)] text-[var(--term-fg)]" style={{ fontSize: terminalFontSize(settings, mobile), lineHeight: 1.2 * terminalLineHeightSetting(settings, mobile), fontFamily: terminalFontStack(settings.terminalFontFamily) }}>$ {t("Text in a terminal")} 0O 1lI</span>
      </div>
    </div>
  );
}

export function InterfaceSizeRow() {
  const { settings, update } = useSettings();
  const t = useT();
  const size = uiFontSize(settings);
  return (
    <SettingsRow label={t("Interface font size")} description={t("The text size of menus, lists, dialogs and the sidebar. The chat follows it until Chat font size is changed, and the terminal keeps its own.")} keywords={t("text size bigger smaller too small zoom")} reset={["uiFontSize"]}>
      <Stepper label={t("Interface font size")} value={size} text={`${size}px`} min={UI_FONT_MIN} max={UI_FONT_MAX} decreaseLabel={t("Decrease interface font size")} increaseLabel={t("Increase interface font size")} onChange={(uiFontSize) => update({ uiFontSize })} />
    </SettingsRow>
  );
}

export function ChatSizeRow() {
  const { settings, update } = useSettings();
  const t = useT();
  const size = chatFontSize(settings);
  return (
    <SettingsRow label={t("Chat font size")} description={t("Messages, code, prompt cards and the message box in the chat view")} keywords={t("text size bigger smaller too small zoom")} reset={["chatFontSize"]}>
      <Stepper label={t("Chat font size")} value={size} text={`${size}px`} min={CHAT_FONT_MIN} max={CHAT_FONT_MAX} decreaseLabel={t("Decrease chat font size")} increaseLabel={t("Increase chat font size")} onChange={(chatFontSize) => update({ chatFontSize })} unit="px" range={t("Enter {min}–{max}px", { min: CHAT_FONT_MIN, max: CHAT_FONT_MAX })} />
    </SettingsRow>
  );
}

export function TerminalSizeRow() {
  const { settings, update } = useSettings();
  const t = useT();
  const size = terminalFontSize(settings, useMediaQuery(MOBILE_TERMINAL_QUERY));
  return (
    <SettingsRow label={t("Terminal font size")} description={t("Applied to every terminal pane")} keywords={t("text size bigger smaller too small zoom")} reset={["terminalFontSize"]}>
      <Stepper label={t("Terminal font size")} value={size} text={`${size}px`} min={TERMINAL_FONT_MIN} max={TERMINAL_FONT_MAX} decreaseLabel={t("Decrease terminal font size")} increaseLabel={t("Increase terminal font size")} onChange={(terminalFontSize) => update({ terminalFontSize })} unit="px" range={t("Enter {min}–{max}px", { min: TERMINAL_FONT_MIN, max: TERMINAL_FONT_MAX })} commitSame={settings.terminalFontSize === null} />
    </SettingsRow>
  );
}

const LINE_HEIGHT_STEPS = Math.round(1 / TERMINAL_LINE_HEIGHT_STEP);

export function TerminalLineHeightRow() {
  const { settings, update } = useSettings();
  const t = useT();
  const height = terminalLineHeightSetting(settings, useMediaQuery(MOBILE_TERMINAL_QUERY));
  return (
    <SettingsRow label={t("Terminal line height")} description={t("Vertical spacing between rows in every terminal pane on this device. Higher values add breathing room between lines.")} keywords={t("line height spacing leading rows terminal")} reset={["terminalLineHeight"]}>
      <Stepper label={t("Terminal line height")} value={Math.round(height * LINE_HEIGHT_STEPS)} text={`${height.toFixed(2).replace(/(\.\d)0$/, "$1")}×`}
        min={Math.round(TERMINAL_LINE_HEIGHT_MIN * LINE_HEIGHT_STEPS)} max={Math.round(TERMINAL_LINE_HEIGHT_MAX * LINE_HEIGHT_STEPS)}
        decreaseLabel={t("Decrease terminal line height")} increaseLabel={t("Increase terminal line height")} onChange={(step) => update({ terminalLineHeight: step / LINE_HEIGHT_STEPS })} />
    </SettingsRow>
  );
}

function markdownStyleName(t: Translate, style: MarkdownStyle): string {
  switch (style) {
    case "editorial": return t("Editorial");
    case "tinted": return t("Tinted");
    case "colorful": return t("Colorful");
    case "plain": return t("Plain");
  }
}

/** what Chat Markdown is shown on: a short reply drawn by Chat's own Markdown, in the style picked */
export function MarkdownStyleRow() {
  const { settings, update } = useSettings();
  const t = useT();
  const sample = `### ${t("Sample reply")}\n${t("A reply with **bold**, *italic* and `inline code`.")}\n\n- ${t("A list item")}\n- ${t("Another item")}\n\n> ${t("A quoted note")}`;
  return (
    <>
      <SettingsRow wide label={t("Chat Markdown")} description={t("How assistant Markdown replies are styled in Chat, using the active theme's colors. The choice applies on every device.")}
        keywords={t("markdown style prose headings inline code colors editorial tinted colorful plain")} reset={["markdownStyle"]}>
        <Segmented label={t("Chat Markdown")} value={settings.markdownStyle} onChange={(markdownStyle) => update({ markdownStyle })}
          options={MARKDOWN_STYLES.map((style) => ({ value: style, label: markdownStyleName(t, style) }))} />
      </SettingsRow>
      {/* Chat's markdown rules read data-markdown-style on <html>, so the sample is the style in use */}
      <div className="settings-item markdown-style-sample border-t-0 pt-0" data-testid="markdown-style-sample">
        <div className="chat-turn-agent px-3 py-2 border border-border-hairline rounded-md bg-surface-well"><Markdown>{sample}</Markdown></div>
      </div>
    </>
  );
}

function workingStyleName(t: Translate, style: WorkingStyle): string {
  switch (style) {
    case "wool": return t("Wool");
    case "spark": return t("Spark");
    case "minimal": return t("Minimal");
    case "dot": return t("Dot");
  }
}

function WorkingStylePicture({ style }: { style: WorkingStyle }) {
  const visibleRef = useVisibleAnimation();
  return (
    <span ref={visibleRef} className="flex h-10 items-center justify-center gap-1.5 px-2">
      {style === "wool" && <WorkingWool className="[--work-wool-size:var(--icon-size-sm)] flex-none relative w-[var(--work-wool-size)] h-[var(--work-wool-size)] text-accent motion-reduce:[&_*]:transform-none motion-reduce:[&_*]:animate-none" />}
      {style === "spark" && <WorkingSpark className="flex-none w-[var(--icon-size-xs)] h-[var(--icon-size-xs)] text-accent origin-center [animation:work-spark-orbit_var(--dur-spark)_steps(8,end)_infinite] [animation-play-state:var(--visible-animation-state,running)] motion-reduce:transform-none motion-reduce:animate-none" />}
      {style === "dot" && <span className="flex-none w-[var(--dot-size-sm)] h-[var(--dot-size-sm)] rounded-pill bg-status-working [animation:pulse_var(--dur-pulse)_var(--ease-pulse)_infinite] [animation-play-state:var(--visible-animation-state,running)] motion-reduce:transform-none motion-reduce:animate-none" />}
      <span className="flex-[0_1_2.5rem] h-[var(--space-px-3)] rounded-pill bg-text-dim opacity-72" />
    </span>
  );
}

export function WorkingStyleRow() {
  const { settings, update } = useSettings();
  const t = useT();
  return (
    <SettingsRow label={t("Working indicator")} description={t("How an active turn shows it is working in Chat, on this device. Wool uses a bouncy cloud-like fleece puff; Spark uses a turning sunburst; Minimal shows only the text, with nothing moving; Dot keeps the quiet blinking dot.")} keywords={t("working indicator animation wool fleece spark minimal dot progress motion")} wide reset={["workingStyle"]}>
      <PictureChoice label={t("Working indicator")} value={settings.workingStyle} onChange={(workingStyle) => update({ workingStyle })} pictures={WORKING_STYLES.map((style) => ({ value: style, name: workingStyleName(t, style), picture: <WorkingStylePicture style={style} /> }))} />
    </SettingsRow>
  );
}
