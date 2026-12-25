import { useEffect, useState, type ReactNode } from "react";
import { Select as BaseSelect } from "@base-ui/react/select";
import { Switch } from "@base-ui/react/switch";
import { ArrowLeft, ChevronDown, RotateCcw, Settings2 } from "lucide-react";
import "./settings.css";
import type { ScreenProps } from "../main.tsx";
import { HOME, settingsAt, fetch as request } from "../way.ts";
import { go } from "../go.ts";
import { all, change, font, paint, saved, settings, touch } from "../settings.ts";
import { language } from "../words.ts";
import { settingsWords as w } from "../words/settings.ts";
import { written, type Key } from "../keys.ts";
import { remember } from "../remember.ts";
import { ownOf } from "../pcs.ts";
import { SHARED_SETTING_KEYS } from "../../../packages/protocol/preferences.ts";

type Section = "appearance" | "chat" | "terminal" | "alerts" | "shortcuts" | "about";
type Choice = { value: string; label: string };
const DEFAULTS = {
  theme: "system", darkTheme: "codex", lightTheme: "codex", language: "system", density: "comfortable", defaultView: "auto", chatWidth: "default",
  showThinking: false, expandThinking: false, foldWork: true, foldUpdates: false, showDelegatedTasks: false, keepScreenOn: false, enterSends: true,
  composerAttachLongPaste: true, showQuickReplies: false, quickReplies: ["continue", "yes", "no", "commit and push", "retry"],
  terminalInputMode: "direct", terminalDisplayMode: "fit", terminalWheelSpeed: 1, terminalRenderer: "auto", terminalSecretField: null,
  terminalKeyboardOnRequest: false, terminalFoldKeyBar: false, paneClipboard: true, keyBarCustomStyle: "full", alertsOn: true, alertInput: true,
  alertDone: "long", alertSound: false,
} as const;

const SECTIONS: readonly Section[] = ["appearance", "chat", "terminal", "alerts", "shortcuts", "about"];
const SHARED = new Set<string>(SHARED_SETTING_KEYS);
const THEMES = [
  ["codex", "Codex"], ["amber", "Amber"], ["catppuccin", "Catppuccin"], ["charcoal", "Charcoal"], ["tokyo-night", "Tokyo Night"],
] as const;
const SHORTCUTS: readonly [Key, keyof typeof w][] = [
  ["settings", "shortcutSettings"], ["list", "shortcutSidebar"], ["search", "shortcutSearch"], ["begin", "shortcutNewWork"],
  ["write", "shortcutFocus"], ["face", "shortcutView"], ["tabBefore", "shortcutPreviousTab"], ["tabAfter", "shortcutNextTab"],
  ["paneBefore", "shortcutPreviousPane"], ["paneAfter", "shortcutNextPane"], ["up", "shortcutScrollUp"], ["down", "shortcutScrollDown"],
];
const KEY_NAMES: Readonly<Partial<Record<Key, string>>> = {
  settings: "settings", list: "toggle-sidebar", search: "palette", begin: "new-session", write: "focus-input", face: "toggle-view",
  tabBefore: "previous-tab", tabAfter: "next-tab", paneBefore: "previous-pane", paneAfter: "next-pane", up: "scroll-up", down: "scroll-down",
};

const valueOf = (name: string, fallback: unknown): unknown => Object.hasOwn(all, name) ? all[name] : fallback;
const boolOf = (name: string, fallback: boolean): boolean => valueOf(name, fallback) === true;
const numberOf = (name: string, fallback: number, least: number, most: number): number => {
  const value = Number(valueOf(name, fallback));
  return Number.isFinite(value) ? Math.min(most, Math.max(least, Math.round(value))) : fallback;
};

let sharedWritesAllowed = true;
const saveEvents = new EventTarget();
let saveFailed = false;
let sharedBlocked = false;
function tellSave(): void { saveEvents.dispatchEvent(new Event("change")); }
function setSharedWritesAllowed(allowed: boolean): void { sharedWritesAllowed = allowed; if (allowed) sharedBlocked = false; tellSave(); }
function useSaveState(): { failed: boolean; blocked: boolean } {
  const [, redraw] = useState(0);
  useEffect(() => { const hear = () => redraw((value) => value + 1); saveEvents.addEventListener("change", hear); return () => saveEvents.removeEventListener("change", hear); }, []);
  return { failed: saveFailed, blocked: sharedBlocked || !sharedWritesAllowed };
}

function storageKey(name: string): string | null {
  return ({
    uiFontFamily: "ovis:ui-font", terminalFontSize: "ovis:terminal-font-size", terminalLineHeight: "ovis:terminal-line-height", fileFontSize: "ovis:file-font-size",
    terminalDisplayMode: "ovis:terminal-display-mode", terminalSecretField: "ovis:terminal-password-field", terminalKeyboardOnRequest: "ovis:terminal-keyboard-on-request",
    terminalFoldKeyBar: "ovis:terminal-fold-key-bar", paneClipboard: "ovis:terminal-osc52", terminalWheelSpeed: "ovis:terminal-wheel-speed", terminalRenderer: "ovis:terminal-renderer",
    terminalFontFamily: "ovis:terminal-font", keyBarCustomStyle: "ovis:key-bar-custom-style", composerAttachLongPaste: "ovis:composer-attach-long-paste",
    showThinking: "ovis:show-thinking", expandThinking: "ovis:expand-thinking", foldWork: "ovis:fold-work", foldUpdates: "ovis:fold-updates", showDelegatedTasks: "ovis:show-delegated-tasks",
    enterSends: "ovis:enter-sends", alertsOn: "ovis:alerts-on", alertSound: "ovis:alert-sound",
  } as Record<string, string>)[name] ?? null;
}

async function syncPreferences(news: Record<string, unknown>): Promise<void> {
  if (!sharedWritesAllowed) return;
  const shared = Object.fromEntries(Object.entries(news).filter(([name]) => SHARED.has(name)));
  if (Object.keys(shared).length === 0) return;
  const response = await request("/api/preferences", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ settings: shared }),
  });
  if (response.status === 403) { sharedBlocked = true; tellSave(); throw new Error("read_only"); }
  if (!response.ok) throw new Error(`preferences: ${response.status}`);
  const body = await response.json().catch(() => null) as { settings?: unknown } | null;
  if (body?.settings && typeof body.settings === "object") change(body.settings as Record<string, unknown>);
}

function save(news: Record<string, unknown>): void {
  if (!sharedWritesAllowed) news = Object.fromEntries(Object.entries(news).filter(([name]) => !SHARED.has(name)));
  if (Object.keys(news).length === 0) return;
  for (const [name, value] of Object.entries(news)) {
    const key = storageKey(name);
    if (key !== null) {
      const wrapped = name === "terminalFontSize" || name === "terminalLineHeight" ? { value } : value;
      remember(key, JSON.stringify(wrapped));
    }
  }
  change(news);
  Object.assign(all, news);
  settings.sound = all["alertSound"] === true;
  if (Object.keys(news).some((name) => ["theme", "darkTheme", "lightTheme", "uiFontFamily", "uiFontSize", "chatFontFamily", "chatFontSize", "fileFontSize", "density", "chatWidth"].includes(name))) { void paint(); applyTypography(); }
  if (news.alertSound === true) void import("../sound.ts").catch(() => {});
  saveFailed = false;
  tellSave();
  void syncPreferences(news).then(() => { saveFailed = false; tellSave(); }, () => { saveFailed = true; tellSave(); });
}

function applyTypography(): void {
  const { style, dataset } = document.documentElement;
  const typography = liveTypography();
  for (const property of ["--ui", "--chat", "--chat-ui", "--file-scale", "--file-ui", "--file-lead", "--font-ui", "--font-chat"]) style.removeProperty(property);
  if (typography.uiScale !== 1) style.setProperty("--ui", String(typography.uiScale));
  if (typography.chatScale !== 1) style.setProperty("--chat", String(typography.chatScale));
  if (typography.chatUi !== null) style.setProperty("--chat-ui", String(typography.chatUi));
  if (typography.fileScale !== null) style.setProperty("--file-scale", String(typography.fileScale));
  if (typography.fileUi !== null) { style.setProperty("--file-ui", String(typography.fileUi)); style.setProperty("--file-lead", String(typography.fileUi)); }
  if (typeof all["chatWidth"] === "string") dataset["chat"] = all["chatWidth"] as string; else delete dataset["chat"];
  if (typography.uiFont) style.setProperty("--font-ui", typography.uiFont);
  if (typography.chatFont) style.setProperty("--font-chat", typography.chatFont);
}

function saveAlertFilter(name: string, value: unknown): void {
  const current = typeof saved("ovis:alert-filters") === "object" && saved("ovis:alert-filters") !== null ? saved("ovis:alert-filters") as Record<string, unknown> : {};
  const next = { ...current, [name]: value };
  if (value === undefined) delete next[name];
  remember("ovis:alert-filters", JSON.stringify(next));
  tellSave();
}

function Select({ label, value, options, onChange }: { label: string; value: string; options: readonly Choice[]; onChange: (value: string) => void }) {
  const selected = options.find((option) => option.value === value) ?? options[0]!;
  return (
    <BaseSelect.Root value={selected.value} onValueChange={(next) => { if (typeof next === "string") onChange(next); }}>
      <BaseSelect.Trigger aria-label={text(label)} className="inline-flex h-9 next-settings-select-width max-w-full items-center justify-between gap-2 rounded-md border border-hair-strong bg-input px-2 text-sm text-strong touch:h-11">
        <BaseSelect.Value>{selected.label}</BaseSelect.Value><BaseSelect.Icon><ChevronDown size={14} aria-hidden /></BaseSelect.Icon>
      </BaseSelect.Trigger>
      <BaseSelect.Portal>
        <BaseSelect.Positioner className="z-50">
          <BaseSelect.Popup className="next-settings-select-width overflow-hidden rounded-md border border-hair-strong bg-frame p-1 text-sm text-strong shadow-card">
            <BaseSelect.List>
              {options.map((option) => <BaseSelect.Item key={option.value} value={option.value} className="cursor-pointer rounded px-2 py-1.5 next-settings-highlight"><BaseSelect.ItemText>{option.label}</BaseSelect.ItemText></BaseSelect.Item>)}
            </BaseSelect.List>
          </BaseSelect.Popup>
        </BaseSelect.Positioner>
      </BaseSelect.Portal>
    </BaseSelect.Root>
  );
}

function Toggle({ label, value, onChange, disabled = false }: { label: string; value: boolean; onChange: (value: boolean) => void; disabled?: boolean }) {
  return (
    <Switch.Root
      checked={value}
      disabled={disabled}
      onCheckedChange={(checked) => onChange(checked)}
      nativeButton
      render={<button type="button" aria-label={text(label)} />}
      className="group relative inline-flex h-6 w-11 next-settings-shrink items-center rounded-full border border-line-strong bg-line-strong p-0.5 next-settings-switch-transition next-settings-switch touch:h-7 next-settings-touch-wide"
    >
      <Switch.Thumb className="block next-settings-thumb-size rounded-full bg-primary shadow-sm transition-transform next-settings-thumb-checked next-settings-thumb-touch" />
    </Switch.Root>
  );
}

function Stepper({ label, value, min, max, onChange }: { label: string; value: number; min: number; max: number; onChange: (value: number) => void }) {
  return <span className="inline-flex items-center gap-1"><button type="button" className="grid size-9 place-items-center rounded-md border border-hair-strong bg-input text-lg touch:size-11" aria-label={`${text(label)} −`} disabled={value <= min} onClick={() => onChange(value - 1)}>−</button><output className="min-w-12 text-center tabular-nums">{value}</output><button type="button" className="grid size-9 place-items-center rounded-md border border-hair-strong bg-input text-lg touch:size-11" aria-label={`${text(label)} +`} disabled={value >= max} onClick={() => onChange(value + 1)}>+</button></span>;
}

function Row({ label, description, children, reset, notice }: { label: keyof typeof w; description?: keyof typeof w; children: ReactNode; reset?: () => void; notice?: string }) {
  return <div className="flex min-w-0 flex-wrap items-center justify-between next-settings-row-gap-x next-settings-row-gap-y px-4 py-3 next-settings-row-touch"><div className="min-w-0 flex-1"><p className="m-0 flex items-center gap-1 text-sm font-medium text-strong">{text(label)}{reset && <button type="button" className="grid size-6 place-items-center rounded text-dim hover:bg-hover" aria-label={`${text("restoreDefaults")}: ${text(label)}`} onClick={reset}><RotateCcw size={13} /></button>}</p>{description && <p className="m-0 mt-1 max-w-prose text-xs text-dim">{text(description)}</p>}{notice && <p className="m-0 mt-1 text-xs text-dim" role="status">{notice}</p>}</div><div className="ml-auto max-w-full">{children}</div></div>;
}

function Group({ title, children }: { title?: keyof typeof w; children: ReactNode }) {
  return <section className="min-w-0">{title && <h2 className="mb-2 px-1 text-xs font-semibold next-settings-uppercase tracking-wide text-dim">{text(title)}</h2>}<div className="overflow-hidden rounded-lg border border-hair bg-frame shadow-card next-settings-card-lines">{children}</div></section>;
}

function text(key: string): string { return (w[key as keyof typeof w] as string | undefined) ?? key; }
function localFont(name: string): string { const value = saved(name); return typeof value === "string" ? value : ""; }
function liveTypography(): { uiScale: number; chatScale: number; chatUi: number | null; fileScale: number | null; fileUi: number | null; uiFont: string | null; chatFont: string | null } {
  const body = all["density"] === "compact" ? 13 : 14, ui = numberOf("uiFontSize", body, 9, 20), chat = Object.hasOwn(all, "chatFontSize") ? numberOf("chatFontSize", ui, 9, 24) : null, file = Object.hasOwn(all, "fileFontSize") ? numberOf("fileFontSize", 14, 9, 24) : null, tight = all["density"] === "compact" && !touch && !matchMedia("(max-width: 768px)").matches ? 14 / 15 : 1;
  return { uiScale: ui / 14, chatScale: (chat ?? ui) / body * tight, chatUi: chat === null ? null : chat / 14, fileScale: file === null ? null : file / body * tight, fileUi: file === null ? null : file / 14, uiFont: font(saved("ovis:ui-font")), chatFont: font(all["chatFontFamily"]) };
}
function shortcutOverride(name: string): string | null | undefined { const value = all["shortcutOverrides"]; if (typeof value !== "object" || value === null) return undefined; const chosen = (value as Record<string, unknown>)[name]; return chosen === null || typeof chosen === "string" ? chosen : undefined; }
function currentTheme(name: "darkTheme" | "lightTheme"): string { const value = all[name]; return typeof value === "string" && THEMES.some(([id]) => id === value) ? value : DEFAULTS[name]; }

function Appearance() {
  const theme = settings.theme ?? "system";
  const typography = liveTypography(), uiSize = Math.round(typography.uiScale * 14) || 14;
  const chatSize = Math.round(typography.chatScale * 14) || uiSize;
  const terminalSize = numberOf("terminalFontSize", matchMedia("(max-width: 768px)").matches ? 13 : 14, 9, 22);
  const languageValue = String(valueOf("language", DEFAULTS.language));
  const themeChoices: readonly Choice[] = [{ value: "system", label: text("system") }, { value: "dark", label: text("dark") }, { value: "light", label: text("light") }];
  const themeName = (id: string): string => text(id === "tokyo-night" ? "tokyoNight" : id) || id;
  return <div className="next-settings-stack">
    <Group><Row label="theme" description="themeDescription"><Select label="theme" value={theme} options={themeChoices} onChange={(value) => save({ theme: value })} /></Row><Row label="darkTheme"><Select label="darkTheme" value={currentTheme("darkTheme")} options={THEMES.map(([value]) => ({ value, label: themeName(value) }))} onChange={(value) => save({ darkTheme: value, palette: value })} /></Row><Row label="lightTheme"><Select label="lightTheme" value={currentTheme("lightTheme")} options={THEMES.map(([value]) => ({ value, label: themeName(value) }))} onChange={(value) => save({ lightTheme: value, palette: value })} /></Row></Group>
    <Group title="typography"><Row label="interfaceFontSize"><Stepper label="interfaceFontSize" value={uiSize} min={9} max={20} onChange={(value) => save({ uiFontSize: value })} /></Row><Row label="interfaceFont"><Select label="interfaceFont" value={localFont("ovis:ui-font") || "default"} options={[{ value: "default", label: text("default") }, { value: "system-ui", label: text("system") }, { value: '"Noto Sans"', label: "Noto Sans" }]} onChange={(value) => save({ uiFontFamily: value === "default" ? "" : value })} /></Row><Row label="terminalFont"><input aria-label={text("terminalFont")} className="h-9 next-settings-font-width max-w-full rounded-md border border-hair-strong bg-input px-2 text-sm touch:h-11" value={String(valueOf("terminalFontFamily", ""))} placeholder="Ovis Mono" onChange={(event) => save({ terminalFontFamily: event.target.value })} /></Row><Row label="terminalFontSize"><Stepper label="terminalFontSize" value={terminalSize} min={9} max={22} onChange={(value) => save({ terminalFontSize: value })} /></Row><Row label="chatFont"><input aria-label={text("chatFont")} className="h-9 next-settings-font-width max-w-full rounded-md border border-hair-strong bg-input px-2 text-sm touch:h-11" value={String(valueOf("chatFontFamily", ""))} placeholder="Ovis Sans" onChange={(event) => save({ chatFontFamily: event.target.value })} /></Row><Row label="chatFontSize"><Stepper label="chatFontSize" value={chatSize} min={9} max={24} onChange={(value) => save({ chatFontSize: value })} /></Row></Group>
    <Group><Row label="density"><Select label="density" value={String(valueOf("density", DEFAULTS.density))} options={[{ value: "comfortable", label: text("comfortable") }, { value: "compact", label: text("compact") }]} onChange={(value) => save({ density: value })} /></Row><Row label="language" description="languageDescription"><Select label="language" value={languageValue === "en" || languageValue === "ko" || languageValue === "ja" || languageValue === "zh" ? languageValue : "system"} options={[{ value: "system", label: text("system") }, { value: "en", label: text("english") }, { value: "ko", label: text("korean") }, { value: "ja", label: text("japanese") }, { value: "zh", label: text("chinese") }]} onChange={(value) => save({ language: value === "system" ? null : value })} /></Row></Group>
  </div>;
}

function Chat() {
  const view = String(valueOf("defaultView", DEFAULTS.defaultView));
  const thinking = !boolOf("showThinking", DEFAULTS.showThinking) ? "hidden" : boolOf("expandThinking", DEFAULTS.expandThinking) ? "expanded" : "folded";
  const replies = Array.isArray(all["quickReplies"]) ? all["quickReplies"].filter((reply): reply is string => typeof reply === "string") : [...DEFAULTS.quickReplies];
  return <div className="next-settings-stack">
    <Group title="conversation">
      <Row label="panesOpenIn"><Select label="panesOpenIn" value={view} options={[{ value: "auto", label: text("auto") }, { value: "chat", label: text("chat") }, { value: "terminal", label: text("terminal") }]} onChange={(value) => save({ defaultView: value })} /></Row>
      <Row label="showThinking"><Select label="showThinking" value={thinking} options={[{ value: "hidden", label: text("hidden") }, { value: "folded", label: text("folded") }, { value: "expanded", label: text("expanded") }]} onChange={(value) => save(value === "hidden" ? { showThinking: false } : { showThinking: true, expandThinking: value === "expanded" })} /></Row>
      <Row label="chatWidth"><Select label="chatWidth" value={String(valueOf("chatWidth", DEFAULTS.chatWidth))} options={[{ value: "narrow", label: text("narrow") }, { value: "default", label: text("default") }, { value: "wide", label: text("wide") }, { value: "full", label: text("full") }]} onChange={(value) => save({ chatWidth: value })} /></Row>
      <Row label="collapseWork"><Select label="collapseWork" value={!boolOf("foldWork", DEFAULTS.foldWork) ? "off" : boolOf("foldUpdates", DEFAULTS.foldUpdates) ? "updates" : "commands"} options={[{ value: "off", label: text("off") }, { value: "commands", label: text("commands") }, { value: "updates", label: text("commandsUpdates") }]} onChange={(value) => save({ foldWork: value !== "off", foldUpdates: value === "updates" })} /></Row>
      <Row label="showDelegatedTasks"><Toggle label="showDelegatedTasks" value={boolOf("showDelegatedTasks", DEFAULTS.showDelegatedTasks)} onChange={(value) => save({ showDelegatedTasks: value })} /></Row>
      <Row label="keepScreenOn"><Toggle label="keepScreenOn" value={boolOf("keepScreenOn", DEFAULTS.keepScreenOn)} onChange={(value) => save({ keepScreenOn: value })} /></Row>
    </Group>
    <Group title="composer">
      <Row label={language === "ko" ? "returnNewLine" : "enterSends"}><Toggle label="enterSends" value={valueOf("enterSends", DEFAULTS.enterSends) !== false} onChange={(value) => save({ enterSends: value })} /></Row>
      <Row label="attachLongPastes"><Toggle label="attachLongPastes" value={valueOf("composerAttachLongPaste", DEFAULTS.composerAttachLongPaste) !== false} onChange={(value) => save({ composerAttachLongPaste: value })} /></Row>
    </Group>
    <Group title="quickReplies">
      <Row label="showQuickReplies"><Toggle label="showQuickReplies" value={boolOf("showQuickReplies", DEFAULTS.showQuickReplies)} onChange={(value) => save({ showQuickReplies: value })} /></Row>
      {boolOf("showQuickReplies", DEFAULTS.showQuickReplies) && <div className="space-y-2 px-4 py-3">
        {replies.map((reply, index) => <div className="flex gap-2" key={`${index}-${reply}`}><input aria-label={`${text("quickReplies")} ${index + 1}`} className="h-9 min-w-0 flex-1 rounded-md border border-hair-strong bg-input px-2 text-sm touch:h-11" value={reply} onChange={(event) => save({ quickReplies: replies.map((one, at) => at === index ? event.target.value : one) })} /><button type="button" className="rounded px-2 text-dim hover:bg-hover" aria-label={`${text("removeReply")} ${index + 1}`} onClick={() => save({ quickReplies: replies.filter((_, at) => at !== index) })}>×</button></div>)}
        <button type="button" className="rounded-md border border-hair-strong px-3 py-2 text-sm hover:bg-hover touch:min-h-11" onClick={() => save({ quickReplies: [...replies, ""] })}>{text("addReply")}</button>
      </div>}
    </Group>
  </div>;
}

function Terminal() {
  return <div className="next-settings-stack"><Group><Row label="terminalInputMode"><Select label="terminalInputMode" value={valueOf("terminalInputMode", DEFAULTS.terminalInputMode) === "line" ? "line" : "direct"} options={[{ value: "direct", label: text("directTyping") }, { value: "line", label: text("inputLine") }]} onChange={(value) => save({ terminalInputMode: value })} /></Row><Row label="terminalDisplayMode" description="terminalReload"><Select label="terminalDisplayMode" value={valueOf("terminalDisplayMode", DEFAULTS.terminalDisplayMode) === "wrap" || valueOf("terminalDisplayMode", DEFAULTS.terminalDisplayMode) === "original" ? String(valueOf("terminalDisplayMode", DEFAULTS.terminalDisplayMode)) : "fit"} options={[{ value: "fit", label: text("fitToScreen") }, { value: "wrap", label: text("wrapToScreen") }, { value: "original", label: text("originalWidth") }]} onChange={(value) => save({ terminalDisplayMode: value })} /></Row><Row label="passwordField"><Toggle label="passwordField" value={valueOf("terminalSecretField", touch) !== false} onChange={(value) => save({ terminalSecretField: value })} /></Row><Row label="wheelScrollSpeed"><Stepper label="wheelScrollSpeed" value={numberOf("terminalWheelSpeed", DEFAULTS.terminalWheelSpeed, 1, 10)} min={1} max={10} onChange={(value) => save({ terminalWheelSpeed: value })} /></Row><Row label="terminalDrawing" description="terminalReload"><Select label="terminalDrawing" value={String(valueOf("terminalRenderer", DEFAULTS.terminalRenderer))} options={[{ value: "auto", label: text("autoDrawing") }, { value: "webgl2", label: text("gpuWebgl") }, { value: "dom", label: text("pageText") }]} onChange={(value) => save({ terminalRenderer: value })} /></Row></Group><Group title="keyBar"><Row label="keyBarLayout"><Select label="keyBarLayout" value={saved("ovis:key-bar-custom-style") === "lean" ? "lean" : "full"} options={[{ value: "full", label: text("fullscreen") }, { value: "lean", label: text("lean") }]} onChange={(value) => save({ keyBarCustomStyle: value })} /></Row><Row label="keyBar"><a className="inline-flex min-h-9 items-center rounded-md border border-hair-strong px-3 text-sm text-accent hover:bg-hover touch:min-h-11" href={`${HOME}/settings/terminal`} onClick={(event) => { event.preventDefault(); history.replaceState(history.state, "", `${HOME}/settings/terminal`); dispatchEvent(new PopStateEvent("popstate", { state: history.state })); }}>{text("editKeyBar")}</a></Row><Row label="keyboardOnRequest"><Toggle label="keyboardOnRequest" value={valueOf("terminalKeyboardOnRequest", saved("ovis:terminal-keyboard-on-request") === true) === true} onChange={(value) => save({ terminalKeyboardOnRequest: value })} /></Row><Row label="foldKeyBar"><Toggle label="foldKeyBar" value={valueOf("terminalFoldKeyBar", saved("ovis:terminal-fold-key-bar") === true) === true} onChange={(value) => save({ terminalFoldKeyBar: value })} /></Row><Row label="clipboardFromPane"><Toggle label="clipboardFromPane" value={valueOf("paneClipboard", true) !== false} onChange={(value) => save({ paneClipboard: value })} /></Row></Group></div>;
}

function notificationPermission(): NotificationPermission | "unsupported" {
  return typeof Notification === "undefined" ? "unsupported" : Notification.permission;
}
function Alerts() {
  const [, redraw] = useState(0);
  const permission = notificationPermission();
  const filters = typeof saved("ovis:alert-filters") === "object" && saved("ovis:alert-filters") !== null ? saved("ovis:alert-filters") as Record<string, unknown> : {};
  const ask = async (): Promise<void> => { if (typeof Notification !== "undefined") await Notification.requestPermission(); redraw((value) => value + 1); };
  const input = boolOf("alertInput", DEFAULTS.alertInput), permissionAlerts = (filters.permission ?? input) !== false;
  const long = valueOf("alertDone", DEFAULTS.alertDone) !== "off", any = valueOf("alertDone", DEFAULTS.alertDone) === "always";
  const workers = filters.workers === true, errors = filters.error !== false;
  return <div className="next-settings-stack"><Group><Row label="alertsOnDevice" description="browserPermission"><div className="flex items-center gap-3"><Toggle label="alertsOnDevice" value={boolOf("alertsOn", DEFAULTS.alertsOn)} onChange={(value) => { save({ alertsOn: value }); if (value) void ask(); }} />{permission === "default" && <button type="button" className="rounded-md border border-hair-strong px-2 py-1 text-xs text-accent" onClick={() => void ask()}>{text("requestPermission")}</button>}</div></Row><Row label="alertMeWhen"><div className="grid grid-cols-2 gap-2 text-xs"><Toggle label="needsInput" value={input} onChange={(value) => save({ alertInput: value })} /><span>{text("needsInput")}</span><Toggle label="needsPermission" value={permissionAlerts} onChange={(value) => saveAlertFilter("permission", value)} /><span>{text("needsPermission")}</span><Toggle label="longTurnFinished" value={long} onChange={(value) => save({ alertDone: value ? "long" : "off" })} /><span>{text("longTurnFinished")}</span><Toggle label="anyTurnFinished" value={any} onChange={(value) => save({ alertDone: value ? "always" : "long" })} /><span>{text("anyTurnFinished")}</span><Toggle label="taskFinished" value={workers && long} onChange={(value) => { saveAlertFilter("workers", value); if (value && !long) save({ alertDone: "long" }); }} /><span>{text("taskFinished")}</span><Toggle label="stoppedOnError" value={errors} onChange={(value) => saveAlertFilter("error", value)} /><span>{text("stoppedOnError")}</span></div></Row><Row label="playSounds"><Toggle label="playSounds" value={boolOf("alertSound", DEFAULTS.alertSound)} onChange={(value) => save({ alertSound: value })} /></Row><p className="m-0 px-4 pb-3 text-xs text-dim" role="status">{permission === "unsupported" ? text("notificationUnsupported") : permission === "denied" ? text("notificationDenied") : text("notificationGranted")}</p></Group></div>;
}

function Shortcuts() {
  return <div className="next-settings-stack"><Group>{SHORTCUTS.map(([key, label]) => { const name = KEY_NAMES[key], override = name === undefined ? undefined : shortcutOverride(name); return <Row key={key} label={label}><span className="inline-flex min-h-9 items-center rounded-md bg-key px-3 font-mono text-xs text-strong touch:min-h-11">{override === null ? text("off") : override ?? written(key) ?? text("off")}</span></Row>; })}</Group><p className="text-xs text-dim">{text("shortcutsOther")}</p></div>;
}

function About() {
  return <div className="next-settings-stack"><Group title="about"><Row label="version"><span className="text-sm text-strong"><AppVersion /></span></Row><Row label="website"><a className="text-sm text-accent" href="https://ovis.sh/" target="_blank" rel="noreferrer">{text("openWebsite")}</a></Row><Row label="sourceCode"><a className="text-sm text-accent" href="https://github.com/ovis-sh/ovis" target="_blank" rel="noreferrer">{text("openSource")}</a></Row><Row label="questionsChat"><a className="text-sm text-accent" href="https://ovis.sh/discord" target="_blank" rel="noreferrer">{text("joinDiscord")}</a></Row></Group><Group><Row label="otherSettings" description="otherDescription"><a className="inline-flex min-h-9 items-center rounded-md border border-hair-strong px-3 text-sm text-accent hover:bg-hover touch:min-h-11" href={settingsAt()}>{text("openToday")}</a></Row></Group></div>;
}
declare const __APP_VERSION__: string;
function AppVersion() { return <>{typeof __APP_VERSION__ === "string" ? __APP_VERSION__ : "0.5.19"}</>; }

function useServerPreferences(watching: boolean): { failed: boolean; retry: () => void } {
  const [failed, setFailed] = useState(false);
  const [attempt, retry] = useState(0);
  useEffect(() => {
    let live = true;
    void request("/api/preferences", { cache: "no-store" }).then(async (response) => {
      if (!response.ok) throw new Error(String(response.status));
      const body = await response.json() as { settings?: unknown };
      if (live && body.settings && typeof body.settings === "object") change(body.settings as Record<string, unknown>);
    }).catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [attempt]);
  useEffect(() => { setSharedWritesAllowed(!watching); }, [watching]);
  return { failed, retry: () => { setFailed(false); retry((value) => value + 1); } };
}

export function SettingsScreen({ path, pcs }: ScreenProps) {
  const sectionName = path.split("/").at(-1) as Section | undefined;
  const section = sectionName && SECTIONS.includes(sectionName) ? sectionName : "appearance";
  const title = section as keyof typeof w;
  const watching = ownOf(pcs).watch;
  const server = useServerPreferences(watching);
  const saveState = useSaveState();
  const content = section === "appearance" ? <Appearance /> : section === "chat" ? <Chat /> : section === "terminal" ? <Terminal /> : section === "alerts" ? <Alerts /> : section === "shortcuts" ? <Shortcuts /> : <About />;
  const back = (): void => { if ((history.state as { from?: unknown } | null)?.from !== undefined) history.back(); else go(`${HOME}/`); };
  return <div className="flex h-full min-w-0 flex-col bg-panel"><header className="flex h-[calc(3.25rem+var(--top))] next-settings-shrink items-center gap-2 border-b border-hair bg-chrome px-3 pt-safe"><button type="button" className="grid size-9 place-items-center rounded-md text-dim hover:bg-hover touch:size-11 wide:hidden" aria-label={text("back")} onClick={back}><ArrowLeft size={18} /></button><Settings2 size={18} className="text-dim" aria-hidden /><h1 className="m-0 text-base font-semibold text-strong">{text(title)}</h1></header><div className="flex min-h-0 flex-1"><nav className="hidden next-settings-nav-width next-settings-shrink overflow-y-auto border-r border-hair bg-chrome p-3 next-settings-nav-wide" aria-label={text("settings")}><ul className="m-0 list-none next-settings-list-gap next-settings-zero">{SECTIONS.map((name) => <li key={name}><a href={`${HOME}/settings/${name}`} aria-current={section === name ? "page" : undefined} className="flex min-h-9 items-center rounded-md px-3 text-sm text-dim hover:bg-hover next-settings-current touch:min-h-11">{text(name)}</a></li>)}</ul><div className="mt-5 border-t border-hair pt-3"><a href={settingsAt()} className="flex min-h-9 items-center rounded-md px-3 text-sm text-dim hover:bg-hover touch:min-h-11">{text("otherSettings")}</a></div></nav><main className="scrolls min-w-0 flex-1 overflow-y-auto"><div className="mx-auto w-full max-w-3xl next-settings-stack p-4 pb-safe next-settings-wide-pad"><h2 className="sr-only">{text(title)}</h2>{(saveState.blocked || saveState.failed) && <div className="rounded-md border border-hair-strong bg-well px-3 py-2 text-xs text-blocked" role="alert">{saveState.blocked ? text("watching") : text("saveFailed")}</div>}{content}{server.failed && <div className="flex items-center justify-between gap-3 text-xs text-blocked" role="alert"><span>{text("loadingFailed")}</span><button type="button" className="rounded-md border border-hair-strong px-3 py-2 text-accent touch:min-h-11" onClick={server.retry}>{text("tryAgain")}</button></div>}</div></main></div></div>;
}
