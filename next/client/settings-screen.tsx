import { Select } from "@base-ui/react/select";
import { Switch } from "@base-ui/react/switch";
import { ALargeSmall, AppWindow, ArrowLeft, Bell, BellRing, Bot, Brain, Check, CheckCheck, ChevronDown, ChevronRight, ClipboardCopy, ClipboardPaste, Code, CornerDownLeft, Cpu, ExternalLink, FileText, FlaskConical, FoldVertical, Gauge, GitPullRequest, Globe, History, Image as ImageIcon, Info, Keyboard, Languages, Layers, ListChecks, LockKeyhole, type LucideIcon, MessageCircleQuestionMark, MessageSquare, MessageSquareReply, MessagesSquare, Minus, Monitor, Mouse, MoveHorizontal, MoveVertical, OctagonX, Palette, PanelBottom, Paperclip, Plus, Rows3, Server, ShieldAlert, ShieldCheck, Smartphone, Sparkles, SquareTerminal, SunMoon, TextCursorInput, Timer, Type, Vibrate, Volume2, WrapText, X } from "lucide-react";
import { type KeyboardEvent as ReactKeyboardEvent, type ReactNode, useEffect, useState, useSyncExternalStore } from "react";
import { alertsNow, canAlert, TURNED, turnOff, turnOn } from "./alerts.ts";
import { Awaited } from "./awaited.tsx";
import { chatSettings, DEFAULT_REPLIES } from "./chat/settings.ts";
import { cameFrom, go } from "./go.ts";
import { KEYS, type Key, written } from "./keys.ts";
import { later } from "./later.ts";
import type { ScreenProps } from "./main.tsx";
import { ONE_SIDED } from "./one-sided.ts";
import { matching, settingsLink, TOOL, useNarrow } from "./parts.tsx";
import type { PcView } from "./pc.ts";
import { lastLooked, ownOf, pcOf } from "./pcs.ts";
import { recall } from "./remember.ts";
import { alertsOf, all, chatSize, chosen, fields, fileSize, heard, pending, saved, set, settings, settingsVersion, subscribeSettings, touch, uiSize } from "./settings.ts";
import { discardFailed, RENDERER_CHOICES, RENDERER_KEY, retrySave, storedRenderer, syncPc, useSaveState } from "./settings-sync.ts";
import { HISTORY_MB, SIZES, terminalSettings } from "./terminal/settings.ts";
import { fetch, HOME } from "./way.ts";
import { isOutdated, t } from "./words.ts";
import type { SettingsWords } from "./words/settings/en.ts";

type Group = keyof SettingsWords["groups"];
type ThemeKey = keyof SettingsWords["themes"];
/** The pages in the order and under the headings of today's settings. */
const PAGES: readonly (readonly [heading: "agents" | "connections" | null, pages: readonly [Group, LucideIcon][]])[] = [
  [null, [["appearance", Palette], ["chat", MessageSquare], ["terminal", SquareTerminal], ["alerts", Bell], ["shortcuts", Keyboard]]],
  ["agents", [["agents", Bot], ["permissions", ShieldCheck], ["models", Cpu], ["usage", Gauge]]],
  ["connections", [["runtime", Layers], ["devices", Server], ["github", GitPullRequest]]],
  [null, [["experimental", FlaskConical], ["about", Info]]],
];
const GROUPS = PAGES.flatMap(([, pages]) => pages);
const useAgentsPages = later(() => import("./settings-agents.tsx"));
const AGENT_PAGES = new Set<Group>(["agents", "permissions", "models", "usage", "runtime", "experimental"]);
const useDevices = later(() => import("./settings-devices.tsx")), useGitHub = later(() => import("./settings-github.tsx"));
const LazyDevices = (props: { pcs: readonly PcView[]; on: boolean }) => { const mod = useDevices(); return mod ? <mod.DevicesSettings {...props} /> : <Awaited part={useDevices} />; };
const LazyGitHub = (props: { pcs: readonly PcView[] }) => { const mod = useGitHub(); return mod ? <mod.GitHubSettings {...props} /> : <Awaited part={useGitHub} />; };
const THEMES: readonly ThemeKey[] = ["amber", "charcoal", "codex", "catppuccin", "catppuccin-latte", "tokyo-night", "tokyo-night-day"];
const PALETTES: Record<string, string> = {
  "amber dark": "#12100e #181613 #211e1a #2d2924 #f0a830 #d8d0c3 #9b9183 #e8e0d3", "amber light": "#eeeae2 #faf8f3 #f2eee6 #dcd4c6 #8c5000 #2a251f #685e52 #2a251f",
  "charcoal dark": "#0f0f0f #171717 #1f1f1f #262626 #e8e4dc #cbc7c0 #918c85 #e8e4dc", "charcoal light": "#f2f2f0 #fafaf9 #efefed #dcdcd8 #242424 #242424 #5f5b56 #242424",
  "codex dark": "#15171b #1b1e24 #22262e #2d323d #5b9cf6 #e3e7ee #98a1b2 #eef2f7", "codex light": "#fbfcfd #f3f5f8 #eaeef4 #d8dee7 #2f6feb #1d2229 #555f6e #1d2229",
  "catppuccin dark": "#1e1e2e #181825 #2c2d3e #313244 #cba6f7 #cdd6f4 #bac2de #d1d5e1", "catppuccin light": "#eff1f5 #e6e9ef #fafbfc #ccd0da #712fc6 #4c4f69 #5c5f77 #4c4f5f",
  "tokyo-night dark": "#1a1b26 #1a1b26 #24283b #414868 #7aa2f7 #c0caf5 #a9b1d6 #c7cbdd", "tokyo-night light": "#e1e2e7 #e1e2e7 #c4c8da #a8aecb #2e7de9 #274dab #41508a #4f5664",
};
const usePhone = matching("(pointer: coarse) and (max-width: 500px), (pointer: coarse) and (max-height: 500px)"), useDarkSystem = matching("(prefers-color-scheme: dark)");
export const CARD = "overflow-hidden rounded-lg border border-hair bg-frame divide-y divide-hair", BTN = "inline-flex min-h-8.5 items-center justify-center gap-1.5 rounded-md border border-line-strong bg-raised px-3 text-sm text-strong hover:bg-hover disabled:opacity-50 touch:min-h-11";
export const INPUT = "h-8.5 min-w-0 rounded-md border border-line-strong bg-input px-2.5 text-sm text-strong outline-none focus:border-accent disabled:opacity-50 touch:h-11", ARROWS: Record<string, string> = { ArrowUp: "↑", ArrowDown: "↓", ArrowLeft: "←", ArrowRight: "→" };
let returnTo: string | undefined;

export const Card = ({ title, children }: { title?: string | undefined; children: ReactNode }) => <section className="flex min-w-0 flex-col gap-2">{title && <h2 className="px-4 text-xs font-semibold text-dim">{title}</h2>}<div className={CARD}>{children}</div></section>;
export const Row = ({ icon: Icon, label, note, wide, children }: { icon?: LucideIcon; label: string; note?: ReactNode; wide?: boolean; children: ReactNode }) => (
  <div className="flex min-w-0 flex-wrap items-center justify-between px-4 py-2.5 touch:py-3" style={{ columnGap: "1rem", rowGap: "0.5rem" }}>
    <div className={`flex min-w-0 flex-1 flex-col gap-0.5 ${wide ? "max-wide:basis-full" : ""}`}><span className="flex items-center gap-2 text-sm font-medium text-strong">{Icon && <Icon size={16} className="flex-none text-dim" aria-hidden="true" />}<span className="min-w-0">{label}</span></span>{note && <span className={`text-xs text-dim ${Icon ? "pl-6" : ""}`}>{note}</span>}</div>
    <div className={`flex items-center gap-2 ${wide ? "max-w-full flex-none justify-end max-wide:basis-full max-wide:flex-1" : "flex-none"}`}>{children}</div>
  </div>
);
export const Toggle = ({ label, checked, disabled = false, onChange }: { label: string; checked: boolean; disabled?: boolean | undefined; onChange: (on: boolean) => void }) => (
  <Switch.Root nativeButton render={<button type="button" />} aria-label={label} checked={checked} disabled={disabled} onCheckedChange={onChange}
    className={`relative inline-flex h-5 w-9 flex-none items-center rounded-full border p-0.5 disabled:opacity-50 ${checked ? "border-accent bg-accent" : "border-line-strong bg-input"}`}>
    <Switch.Thumb className={`block size-3.5 rounded-full transition-transform ${checked ? "bg-on-primary" : "bg-dim"}`} style={{ transform: checked ? "translateX(1rem)" : undefined }} />
  </Switch.Root>
);
export const SwitchRow = ({ icon, label, note, checked, disabled, onChange }: { icon: LucideIcon; label: string; note?: ReactNode; checked: boolean; disabled?: boolean | undefined; onChange: (v: boolean) => void }) => <Row icon={icon} label={label} note={note}><Toggle label={label} checked={checked} disabled={disabled} onChange={onChange} /></Row>;
export function Choice({ label, value, disabled = false, stretch = false, options, onChange }: { label: string; value: string; disabled?: boolean | undefined; stretch?: boolean; options: readonly { value: string; label: string }[]; onChange: (value: string) => void }) {
  const current = options.find((o) => o.value === value)?.label ?? value;
  return (
    <Select.Root value={value} items={options} disabled={disabled} onValueChange={(next) => { if (typeof next === "string") onChange(next); }}>
      <Select.Trigger aria-label={label} className={`inline-flex h-8.5 items-center justify-between gap-2 rounded-md border border-line-strong bg-input px-3 text-sm text-strong hover:bg-hover disabled:opacity-50 touch:h-11 ${stretch ? "w-40 max-wide:min-w-0 max-wide:flex-1" : "min-w-40 max-w-full"}`}>
        <span className="min-w-0 truncate"><Select.Value>{() => current}</Select.Value></span><Select.Icon className="flex-none text-dim"><ChevronDown size={14} aria-hidden="true" /></Select.Icon>
      </Select.Trigger>
      <Select.Portal><Select.Positioner sideOffset={4} alignItemWithTrigger={false} className="z-50"><Select.Popup className="min-w-40 overflow-y-auto rounded-lg border border-hair-strong bg-pop p-1 shadow-menu outline-none"><Select.List>
        {options.map((opt) => <Select.Item key={opt.value} value={opt.value} className={`flex min-h-8.5 cursor-pointer items-center justify-between gap-2 rounded-sm px-2.5 text-sm outline-none data-highlighted:bg-hover touch:min-h-11 ${opt.value === value ? "font-semibold text-strong" : "text-text"}`}><Select.ItemText>{opt.label}</Select.ItemText><Select.ItemIndicator><Check size={14} className="text-accent" aria-hidden="true" /></Select.ItemIndicator></Select.Item>)}
      </Select.List></Select.Popup></Select.Positioner></Select.Portal>
    </Select.Root>
  );
}
function stepRadio(e: ReactKeyboardEvent<HTMLDivElement>): void {
  if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"].includes(e.key)) return;
  const radios = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]:not(:disabled)')], at = Math.max(0, radios.indexOf(document.activeElement as HTMLButtonElement));
  const next = radios[e.key === "Home" ? 0 : e.key === "End" ? radios.length - 1 : (at + (e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : -1) + radios.length) % radios.length];
  if (!next) return;
  e.preventDefault(); next.focus(); next.scrollIntoView?.({ block: "nearest", inline: "nearest" }); next.click();
}
export const Segmented = <T extends string>({ label, value, disabled = false, options, onChange }: { label: string; value: T; disabled?: boolean | undefined; options: readonly { value: T; label: string; disabled?: boolean }[]; onChange: (value: T) => void }) => {
  const activeTab = options.some((o) => o.value === value && !disabled && !o.disabled) ? value : options.find((o) => !disabled && !o.disabled)?.value;
  return <div role="radiogroup" aria-label={label} onKeyDown={stepRadio} className="inline-flex flex-wrap gap-0.5 rounded-md border border-hair bg-input p-0.5 max-wide:flex-1">
    {options.map((opt) => <button key={opt.value} type="button" role="radio" aria-checked={opt.value === value} tabIndex={opt.value === activeTab ? 0 : -1} disabled={disabled || opt.disabled === true} onClick={() => { if (opt.value !== value) onChange(opt.value); }} className={`min-h-7 flex-1 rounded-sm px-2.5 text-xs whitespace-nowrap touch:min-h-10 ${opt.value === value ? "bg-tab font-medium text-strong shadow-card" : "text-dim hover:text-text"} disabled:opacity-50`}>{opt.label}</button>)}
  </div>;
};
const Stepper = ({ label, text, value, min, max, step = 1, dec, inc, onChange }: { label: string; text: string; value: number; min: number; max: number; step?: number; dec: string; inc: string; onChange: (v: number) => void }) => {
  const clamp = (n: number) => Math.min(max, Math.max(min, Math.round(n / step) * step));
  return <div role="group" aria-label={label} className="inline-flex items-center rounded-md border border-line-strong bg-input">
    <button type="button" aria-label={dec} disabled={value <= min} onClick={() => onChange(clamp(value - step))} className="grid size-8 place-items-center text-dim hover:text-strong disabled:opacity-40 touch:size-11"><Minus size={14} aria-hidden="true" /></button>
    <output className="min-w-12 px-1.5 text-center text-sm font-medium text-strong tabular-nums">{text}</output>
    <button type="button" aria-label={inc} disabled={value >= max} onClick={() => onChange(clamp(value + step))} className="grid size-8 place-items-center text-dim hover:text-strong disabled:opacity-40 touch:size-11"><Plus size={14} aria-hidden="true" /></button>
  </div>;
};
function FontField({ label, value, placeholder, onCommit }: { label: string; value: string; placeholder: string; onCommit: (v: string) => void }) {
  const [draft, setDraft] = useState(value); useEffect(() => setDraft(value), [value]);
  const commit = (): void => { const clean = draft.trim().slice(0, 120); setDraft(clean); if (clean !== value) onCommit(clean); };
  return <input className={`${INPUT} w-40 max-wide:flex-1`} value={draft} placeholder={placeholder} aria-label={label} spellCheck={false} autoCapitalize="off" autoCorrect="off" onChange={(e) => setDraft(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); commit(); } }} />;
}
const Chip = ({ icon: Icon, label, on, disabled = false, onClick }: { icon: LucideIcon; label: string; on: boolean; disabled?: boolean | undefined; onClick: () => void }) => (
  <button type="button" aria-pressed={on} disabled={disabled} onClick={onClick} className={`inline-flex min-h-8 items-center gap-1.5 rounded-full border px-3 text-xs touch:min-h-10 ${on ? "border-accent bg-accent-soft font-medium text-strong" : "border-line-strong bg-input text-dim hover:text-text"} disabled:opacity-50`}><Icon size={14} aria-hidden="true" /><span>{label}</span></button>
);

function ThemeStrip({ w, own, watchOnly, side, onSide }: { w: SettingsWords; own: PcView; watchOnly: boolean; side: "dark" | "light"; onSide: (s: "dark" | "light") => void }) {
  const active = chosen(side), other = side === "dark" ? "light" : "dark", modeOf = (id: ThemeKey) => ONE_SIDED[id] ?? side;
  const imported = typeof fields(saved("ovis:custom-themes"))[side] === "string" && fields(saved("ovis:custom-themes"))[side] !== "";
  const first = THEMES.filter((id) => modeOf(id) === side), rest = THEMES.filter((id) => modeOf(id) !== side), label = side === "dark" ? w.appearance.darkTheme : w.appearance.lightTheme;
  // one that only the old Ovis draws has no card here, and the keyboard needs one to come in by
  const stop = !imported && THEMES.some((id) => id === active) ? active : first[0];
  const card = (id: ThemeKey) => {
    const [bg, panel, raised, line, accent, text, dim, primary] = PALETTES[`${id.replace(/-(?:latte|day)$/, "")} ${modeOf(id)}`]!.split(" "), on = !imported && active === id;
    return (
      <button key={id} type="button" role="radio" aria-checked={on} tabIndex={id === stop ? 0 : -1} disabled={watchOnly} onClick={() => set(side === "dark" ? "darkTheme" : "lightTheme", id, own)} style={{ width: "7rem" }}
        className={`flex flex-none flex-col gap-1.5 rounded-lg border p-1.5 text-left text-xs disabled:opacity-50 ${on ? "border-line-strong bg-hover font-medium text-strong shadow-card" : "border-transparent text-dim hover:bg-hover hover:text-text"}`}>
        <span className="flex h-13.5 w-full gap-1 rounded-sm border p-1" aria-hidden="true" style={{ background: bg, borderColor: line }}>
          <span className="flex w-8 flex-col gap-1 rounded-xs border p-1" style={{ background: panel, borderColor: line }}><i className="block h-1 rounded-full" style={{ background: accent }} /><i className="block h-1 w-4/5 rounded-full opacity-70" style={{ background: dim }} /></span>
          <span className="flex flex-1 flex-col gap-1 rounded-xs border p-1" style={{ background: raised, borderColor: line }}><i className="block h-1 rounded-full" style={{ background: text }} /><i className="block h-1 w-4/5 rounded-full opacity-70" style={{ background: dim }} /><b className="mt-auto ml-auto size-1.5 rounded-full" style={{ background: primary }} /></span>
        </span>
        <span className="truncate">{w.themes[id]}</span>
      </button>
    );
  };
  return (
    <div className="flex flex-col gap-2.5 px-4 py-3">
      <div className="flex items-center justify-between gap-2"><span className="flex items-center gap-2 text-sm font-medium text-strong"><Palette size={16} className="text-dim" aria-hidden="true" />{label}</span><button type="button" className="text-xs font-medium text-accent hover:underline" onClick={() => onSide(other)}>{other === "dark" ? w.appearance.showDark : w.appearance.showLight}</button></div>
      <div role="radiogroup" aria-label={label} onKeyDown={stepRadio} className="flex items-stretch gap-2 overflow-x-auto pb-1 [scrollbar-width:none]">{first.map(card)}{rest.length > 0 && <span className="my-2 w-px flex-none bg-line-strong" aria-hidden="true" />}{rest.map(card)}</div>
    </div>
  );
}

function AppearancePage({ w, own, watchOnly, narrow }: { w: SettingsWords; own: PcView; watchOnly: boolean; narrow: boolean }) {
  const sysDark = useDarkSystem(), [picked, setPicked] = useState<"dark" | "light" | null>(null);
  const uiFontRaw = typeof saved("ovis:ui-font") === "string" ? String(saved("ovis:ui-font")) : "";
  const preset = uiFontRaw === "" ? "default" : uiFontRaw === "system-ui" ? "system" : uiFontRaw === '"Noto Sans"' ? "noto" : "custom";
  const [customFont, setCustomFont] = useState(preset === "custom");
  const lh = terminalSettings.lineHeight, chatPx = chatSize() ?? uiSize(), filePx = fileSize() ?? chatPx;
  const usageOn = pending.has("showUsage") ? settings.usage : (pcOf(own)?.usage ?? settings.usage);
  const fontRow = (icon: LucideIcon, label: string, famKey: string, placeholder: string, sizeKey: string, val: number, min: number, max: number) => (
    <Row icon={icon} label={label} wide><div className="flex flex-wrap items-center justify-end gap-2 max-wide:flex-1">
      <FontField label={label} value={typeof all[famKey] === "string" ? all[famKey] : ""} placeholder={placeholder} onCommit={(v) => set(famKey, v, own)} />
      <Stepper label={label} value={val} text={`${val}px`} min={min} max={max} dec={w.appearance.dec(label)} inc={w.appearance.inc(label)} onChange={(v) => set(sizeKey, v, own)} />
    </div></Row>
  );
  return <>
    <Card>
      <Row icon={SunMoon} label={w.appearance.theme} wide><Segmented label={w.appearance.theme} value={settings.theme ?? "system"} disabled={watchOnly} onChange={(v) => set("theme", v, own)} options={[{ value: "dark", label: w.appearance.dark }, { value: "light", label: w.appearance.light }, { value: "system", label: w.appearance.system }]} /></Row>
      <ThemeStrip w={w} own={own} watchOnly={watchOnly} side={picked ?? settings.theme ?? (sysDark ? "dark" : "light")} onSide={setPicked} />
    </Card>
    <Card title={w.sections.typography}>
      <Row icon={ALargeSmall} label={w.appearance.uiFontSize}><Stepper label={w.appearance.uiFontSize} value={uiSize()} text={`${uiSize()}px`} min={9} max={20} dec={w.appearance.dec(w.appearance.uiFontSize)} inc={w.appearance.inc(w.appearance.uiFontSize)} onChange={(v) => set("uiFontSize", v, own)} /></Row>
      <Row icon={Type} label={w.appearance.uiFont}><Choice label={w.appearance.uiFont} value={customFont || preset === "custom" ? "custom" : preset} options={[{ value: "default", label: w.default }, { value: "system", label: w.appearance.system }, { value: "noto", label: "Noto Sans" }, { value: "custom", label: w.appearance.custom }]} onChange={(v) => { setCustomFont(v === "custom"); if (v !== "custom") set("uiFontFamily", v === "system" ? "system-ui" : v === "noto" ? '"Noto Sans"' : "", own); }} /></Row>
      {(customFont || preset === "custom") && <Row icon={Type} label={w.appearance.uiFontCustom} wide><FontField label={w.appearance.uiFontCustom} value={uiFontRaw} placeholder='"Noto Sans JP", "Segoe UI"' onCommit={(v) => set("uiFontFamily", v, own)} /></Row>}
      {fontRow(SquareTerminal, w.appearance.terminalFont, "terminalFontFamily", 'D2Coding, "Cascadia Mono"', "terminalFontSize", terminalSettings.size, SIZES.least, SIZES.most)}
      <Row icon={MoveVertical} label={w.appearance.terminalLineHeight}><Stepper label={w.appearance.terminalLineHeight} value={lh} text={`${lh.toFixed(2).replace(/(\.\d)0$/, "$1")}×`} min={1} max={1.6} step={0.05} dec={w.appearance.dec(w.appearance.terminalLineHeight)} inc={w.appearance.inc(w.appearance.terminalLineHeight)} onChange={(v) => set("terminalLineHeight", Number(v.toFixed(2)), own)} /></Row>
      {fontRow(MessageSquare, w.appearance.chatFont, "chatFontFamily", 'D2Coding, "Segoe UI"', "chatFontSize", chatPx, 9, 24)}
      <Row icon={FileText} label={w.appearance.fileFontSize}>{fileSize() !== null && <button type="button" className="text-xs text-dim hover:text-strong" onClick={() => set("fileFontSize", null, own)}>{w.reset}</button>}<Stepper label={w.appearance.fileFontSize} value={filePx} text={`${filePx}px`} min={9} max={24} dec={w.appearance.dec(w.appearance.fileFontSize)} inc={w.appearance.inc(w.appearance.fileFontSize)} onChange={(v) => set("fileFontSize", v, own)} /></Row>
    </Card>
    <Card>
      <Row icon={Rows3} label={w.appearance.density} wide><Segmented label={w.appearance.density} value={all["density"] === "compact" ? "compact" : "comfortable"} onChange={(v) => set("density", v, own)} options={[{ value: "comfortable", label: w.appearance.comfortable }, { value: "compact", label: w.appearance.compact }]} /></Row>
      <Row icon={Languages} label={w.appearance.language} note={isOutdated() && <span className="inline-flex items-center gap-2 text-accent">{w.reloadLanguage}<button type="button" className="underline" onClick={() => location.reload()}>{w.reload}</button></span>}><Choice label={w.appearance.language} value={settings.language ?? "system"} disabled={watchOnly} onChange={(v) => set("language", v, own)} options={[{ value: "system", label: w.appearance.system }, { value: "en", label: "English" }, { value: "zh", label: w.appearance.oldOnly("简体中文") }, { value: "ja", label: w.appearance.oldOnly("日本語") }, { value: "ko", label: "한국어" }]} /></Row>
      {!narrow && <SwitchRow icon={Gauge} label={w.appearance.pcLoad} checked={settings.pcLoad} onChange={(v) => set("pcLoad", v, own)} />}
      <SwitchRow icon={Gauge} label={w.appearance.showUsage} note={usageOn ? w.reloadUsage : undefined} checked={usageOn} disabled={watchOnly} onChange={(v) => set("showUsage", v, own)} />
    </Card>
  </>;
}

function ChatPage({ w, own, watchOnly, phone }: { w: SettingsWords; own: PcView; watchOnly: boolean; phone: boolean }) {
  const thinking = !chatSettings.thinking ? "hidden" : chatSettings.thoughtsOpen ? "expanded" : "folded";
  const replies = Array.isArray(all["quickReplies"]) ? all["quickReplies"].filter((x): x is string => typeof x === "string") : [...DEFAULT_REPLIES];
  return <>
    <Card title={w.sections.conversation}>
      <Row icon={AppWindow} label={w.chat.defaultView} wide><Segmented label={w.chat.defaultView} value={settings.opensWith ?? "auto"} onChange={(v) => set("defaultView", v, own)} options={[{ value: "auto", label: w.chat.auto }, { value: "chat", label: w.chat.chat }, { value: "terminal", label: w.chat.terminal }]} /></Row>
      <Row icon={Brain} label={w.chat.thinking} wide><Segmented label={w.chat.thinking} value={thinking} onChange={(v) => { if (v === "hidden") set("showThinking", false, own); else { if (!chatSettings.thinking) set("showThinking", true, own); set("expandThinking", v === "expanded", own); } }} options={[{ value: "hidden", label: w.chat.hidden, disabled: watchOnly }, { value: "folded", label: w.chat.folded, disabled: watchOnly && !chatSettings.thinking }, { value: "expanded", label: w.chat.expanded, disabled: watchOnly && !chatSettings.thinking }]} /></Row>
      {!phone && <Row icon={MoveHorizontal} label={w.chat.width} wide><Segmented label={w.chat.width} value={settings.chatWidth ?? "default"} onChange={(v) => set("chatWidth", v, own)} options={[{ value: "narrow", label: w.chat.narrow }, { value: "default", label: w.default }, { value: "wide", label: w.chat.wide }, { value: "full", label: w.chat.full }]} /></Row>}
      <SwitchRow icon={Smartphone} label={w.chat.keepScreenOn} checked={settings.staysLit} onChange={(v) => set("keepScreenOn", v, own)} />
    </Card>
    <Card title={w.sections.composer}>
      <SwitchRow icon={CornerDownLeft} label={touch ? w.chat.returnNewLine : w.chat.enterSends} checked={touch ? !chatSettings.enterSends : chatSettings.enterSends} onChange={(v) => set("enterSends", touch ? !v : v, own)} />
      <Row icon={TextCursorInput} label={w.chat.composerButtons} wide><div className="flex flex-wrap gap-2"><Chip icon={Layers} label={w.chat.artifacts} on={chatSettings.artifacts} onClick={() => set("composerArtifacts", !chatSettings.artifacts, own)} />{touch && <Chip icon={Sparkles} label={w.chat.suggestion} on={chatSettings.suggests} onClick={() => set("suggestionChip", !chatSettings.suggests, own)} />}</div></Row>
      <SwitchRow icon={ClipboardPaste} label={w.chat.longPaste} checked={chatSettings.longPaste} onChange={(v) => set("composerAttachLongPaste", v, own)} />
    </Card>
    <Card title={w.sections.quickReplies}>
      <SwitchRow icon={MessageSquareReply} label={w.chat.showReplies} checked={chatSettings.showsReplies} disabled={watchOnly} onChange={(v) => set("showQuickReplies", v, own)} />
      {chatSettings.showsReplies && <div className="flex flex-col gap-2 px-4 py-3">
        <ol className="flex flex-col gap-1.5">{replies.map((reply, i) => <li key={i} className="flex items-center gap-1.5"><input className={`${INPUT} flex-1`} value={reply} maxLength={200} disabled={watchOnly} aria-label={w.chat.reply(i + 1)} onChange={(e) => set("quickReplies", replies.map((cur, at) => at === i ? e.target.value : cur), own)} /><button type="button" className={`${TOOL} text-dim`} disabled={watchOnly} aria-label={w.chat.removeReply(i + 1)} onClick={() => set("quickReplies", replies.filter((_, at) => at !== i), own)}><X size={14} aria-hidden="true" /></button></li>)}</ol>
        <div className="flex flex-wrap gap-2 pt-1"><button type="button" className={BTN} disabled={watchOnly || replies.length >= 12} onClick={() => set("quickReplies", [...replies, ""], own)}><Plus size={14} aria-hidden="true" />{w.chat.addReply}</button><button type="button" className="px-2 text-xs text-dim hover:text-strong disabled:opacity-50" disabled={watchOnly} onClick={() => set("quickReplies", [...DEFAULT_REPLIES], own)}>{w.chat.restoreReplies}</button></div>
      </div>}
    </Card>
    <Card title={w.sections.files}><SwitchRow icon={WrapText} label={w.chat.wrapCode} checked={settings.wraps} onChange={(v) => set("wrapCode", v, own)} /></Card>
  </>;
}

function TerminalPage({ w, own, pcs, phone, on }: { w: SettingsWords; own: PcView; pcs: readonly PcView[]; phone: boolean; on: boolean }) {
  const hasCore = pcs.some((p) => pcOf(p)?.runtime === "herdr-core");
  const hasHerdr = pcs.some((p) => { const r = pcOf(p)?.runtime; return r !== undefined && r !== "herdr-core"; }) || (!hasCore && pcOf(own)?.runtime !== "herdr-core");
  const style = saved("ovis:key-bar-custom-style") === "lean" ? "lean" : "full";
  const toggles: readonly [LucideIcon, string, string, boolean][] = [
    [Keyboard, w.terminal.keyboardOnRequest, "terminalKeyboardOnRequest", terminalSettings.keyboardOnRequest], [FoldVertical, w.terminal.foldBar, "terminalFoldKeyBar", terminalSettings.foldBar],
    [ClipboardPaste, w.terminal.doubleTapPaste, "terminalDoubleTapPaste", terminalSettings.tapsPaste], [Vibrate, w.terminal.haptics, "keyBarHaptics", terminalSettings.haptics],
    [Paperclip, w.terminal.attachButton, "terminalAttachButton", terminalSettings.attaches], [ClipboardCopy, w.terminal.clipboard, "paneClipboard", terminalSettings.copies],
    ...(hasCore ? [[ImageIcon, w.terminal.images, "terminalImages", terminalSettings.pictures ?? true] as [LucideIcon, string, string, boolean]] : []),
    [Mouse, w.terminal.codexDrag, "codexDrag", terminalSettings.codexDrag],
  ];
  return <>
    <Card>
      <Row icon={TextCursorInput} label={w.terminal.inputMode}><Choice label={w.terminal.inputMode} value={terminalSettings.line ? "line" : "direct"} onChange={(v) => set("terminalInputMode", v, own)} options={[{ value: "direct", label: w.terminal.direct }, { value: "line", label: w.terminal.line }]} /></Row>
      <Row icon={MoveHorizontal} label={w.terminal.displayMode} wide><Segmented label={w.terminal.displayMode} value={terminalSettings.wide} onChange={(v) => set("terminalDisplayMode", v, own)} options={[...(touch ? [] : [{ value: "fit" as const, label: w.terminal.fit }]), { value: "wrap", label: w.terminal.wrap }, { value: "original", label: w.terminal.original }]} /></Row>
      <SwitchRow icon={LockKeyhole} label={w.terminal.secretField} checked={terminalSettings.hiddenField} onChange={(v) => set("terminalSecretField", v, own)} />
      {!phone && <Row icon={Mouse} label={w.terminal.wheelSpeed} note={w.nextTerminal}><Stepper label={w.terminal.wheelSpeed} value={terminalSettings.wheelSpeed} text={`${terminalSettings.wheelSpeed}×`} min={1} max={10} dec={w.appearance.dec(w.terminal.wheelSpeed)} inc={w.appearance.inc(w.terminal.wheelSpeed)} onChange={(v) => set("terminalWheelSpeed", v, own)} /></Row>}
      {hasCore && <Row icon={History} label={w.terminal.scrollback} note={w.nextTerminal}><Choice label={w.terminal.scrollback} value={String(terminalSettings.history / 1_000_000)} onChange={(v) => set("terminalScrollbackMb", Number(v), own)} options={HISTORY_MB.map((mb) => ({ value: String(mb), label: w.terminal.mb(mb) }))} /></Row>}
      <Row icon={Cpu} label={w.terminal.renderer} note={w.nextTerminal}><Choice label={w.terminal.renderer} value={storedRenderer(recall(RENDERER_KEY))} onChange={(v) => set("terminalRenderer", v, own)} options={RENDERER_CHOICES.map((c) => ({ value: c, label: c === "webgl2" ? w.terminal.webgl2 : c === "dom" ? w.terminal.dom : w.terminal.auto }))} /></Row>
      {terminalSettings.customBar && <Row icon={PanelBottom} label={w.terminal.barStyle} wide><Segmented label={w.terminal.barStyle} value={style} onChange={(v) => set("keyBarCustomStyle", v, own)} options={[{ value: "lean", label: w.terminal.lean }, { value: "full", label: w.terminal.basic }]} /></Row>}
      {hasHerdr && <SwitchRow icon={AppWindow} label={w.terminal.herdrAlong} checked={terminalSettings.shares} onChange={(v) => set("releasePaneAway", v, own)} />}
    </Card>
    <Card title={w.sections.keyBar}>
      {toggles.map(([icon, label, key, checked]) => <SwitchRow key={key} icon={icon} label={label} checked={checked} onChange={(v) => set(key, v, own)} />)}
      <Row icon={Keyboard} label={w.terminal.editKeyBar}><a className={BTN} {...settingsLink(on, "terminal")}>{w.otherSettings}<ExternalLink size={13} aria-hidden="true" /></a></Row>
    </Card>
  </>;
}

function AlertsPage({ w, own, pcs, narrow }: { w: SettingsWords; own: PcView; pcs: readonly PcView[]; narrow: boolean }) {
  const [busy, setBusy] = useState(false), [msg, setMsg] = useState<string | null>(null);
  const now = useSyncExternalStore((fn) => { for (const ev of [TURNED, "storage"]) window.addEventListener(ev, fn); return () => { for (const ev of [TURNED, "storage"]) window.removeEventListener(ev, fn); }; }, alertsNow);
  const supported = canAlert(), denied = supported && Notification.permission === "denied";
  const togglePush = async (): Promise<void> => {
    setBusy(true); setMsg(null);
    try { if (now !== "off") { await turnOff(); setMsg(t.alertsOff); } else { const ok = await turnOn(); setMsg(ok ? t.alertsOn : Notification.permission === "denied" ? w.alerts.denied : t.alertsFailed); } }
    catch { setMsg(t.alertsFailed); } finally { setBusy(false); }
  };
  const pcsOff = Array.isArray(heard["pcsOff"]) ? heard["pcsOff"].filter((x): x is string => typeof x === "string") : [];
  return <>
    <Card>
      <Row icon={BellRing} label={w.alerts.device} note={msg ?? (!supported ? w.alerts.httpsOnly : denied ? w.alerts.denied : t.alertsNow(now))}><button type="button" className={BTN} disabled={busy || !supported || denied} onClick={() => void togglePush()}>{now === "off" ? w.alerts.turnOn : w.alerts.turnOff}</button></Row>
      <Row icon={Bell} label={w.alerts.when} wide><div className={`flex flex-wrap gap-2 ${narrow ? "justify-start" : "justify-end"}`}>
        <Chip icon={MessageCircleQuestionMark} label={w.alerts.question} on={alertsOf.question} onClick={() => set("alertInput", !alertsOf.question, own)} />
        <Chip icon={ShieldAlert} label={w.alerts.permission} on={alertsOf.permission} onClick={() => set("alertFilters", { permission: !alertsOf.permission }, own)} />
        <Chip icon={Timer} label={w.alerts.longDone} on={alertsOf.done !== "off"} onClick={() => set("alertDone", alertsOf.done !== "off" ? "off" : "long", own)} />
        <Chip icon={CheckCheck} label={w.alerts.anyDone} on={alertsOf.done === "always"} onClick={() => set("alertDone", alertsOf.done === "always" ? "long" : "always", own)} />
        <Chip icon={ListChecks} label={w.alerts.workers} on={alertsOf.workers && alertsOf.done !== "off"} onClick={() => { const next = !(alertsOf.workers && alertsOf.done !== "off"); set("alertFilters", { workers: next }, own); if (next && alertsOf.done === "off") set("alertDone", "long", own); }} />
        <Chip icon={OctagonX} label={w.alerts.error} on={alertsOf.error} onClick={() => set("alertFilters", { error: !alertsOf.error }, own)} />
      </div></Row>
      <SwitchRow icon={Volume2} label={w.alerts.sound} checked={settings.sound} onChange={(v) => set("alertSound", v, own)} />
    </Card>
    {pcs.length > 1 && <Card title={w.sections.alertsFrom}>{pcs.filter((pc) => !pc.twin).map((pc) => { const key = pc.server ?? pc.name; return <SwitchRow key={pc.address} icon={Monitor} label={pc.name || t.host} checked={!pcsOff.includes(key) && !pcsOff.includes(pc.name)} onChange={(on) => set("alertFilters", { pcsOff: on ? pcsOff.filter((x) => x !== key && x !== pc.name) : [...pcsOff, key] }, own)} />; })}</Card>}
  </>;
}

function AboutPage({ w, own }: { w: SettingsWords; own: PcView }) {
  const pc = pcOf(own), [appVer, setAppVer] = useState<string | null>(null);
  useEffect(() => { let live = true; void fetch(`${own.address}/api/updates`).then((r) => r.ok ? r.json() as Promise<{ current_version?: string }> : null).then((d) => { if (live && d?.current_version) setAppVer(`v${d.current_version}`); }, () => {}); return () => { live = false; }; }, [own.address]);
  return <>
    <Card>
      {appVer && <Row icon={Info} label={w.about.version}><span className="text-sm text-dim">{w.about.running(appVer)}</span></Row>}
      <Row icon={SquareTerminal} label={w.about.runtime}><span className="text-sm text-dim">{[pc?.runtime, pc?.version].filter(Boolean).join(" ") || own.name || "Ovis"}</span></Row>
    </Card>
    <Card title={w.groups.about}>{([[Globe, w.about.website, "https://ovis.sh/", w.about.openSite], [Code, w.about.source, "https://github.com/ovis-sh/ovis", w.about.starGithub], [MessagesSquare, w.about.community, "https://ovis.sh/discord", w.about.joinDiscord]] as const).map(([icon, label, href, text]) => <Row key={href} icon={icon} label={label}><a className={BTN} href={href} target="_blank" rel="noreferrer">{text}</a></Row>)}</Card>
  </>;
}

/** Settings of the new Ovis, in today's layout and groups, reading and writing the shared settings store. */
export function SettingsView({ pcs, at, w }: ScreenProps & { w: SettingsWords }) {
  useSyncExternalStore(subscribeSettings, settingsVersion);
  const narrow = useNarrow(), phone = usePhone(), own = ownOf(pcs), save = useSaveState(), watchOnly = own.watch || save.blocked;
  useEffect(() => { syncPc(own); }, [own.address, own.watch, own.connection]);
  const on = pcs.some(({ connection }) => connection === "live"), groups = GROUPS.filter(([id]) => id !== "shortcuts" || !phone);
  const raw = at["page"] === "environments" || at["page"] === "account" ? "devices" : at["page"] as Group | undefined, page = groups.some(([id]) => id === raw) ? raw! : narrow ? null : "appearance", from = cameFrom();
  if (from && !from.startsWith(`${HOME}/settings`)) returnTo = from;
  const close = (): void => go(returnTo && !returnTo.startsWith(`${HOME}/settings`) ? returnTo : lastLooked(pcs) ?? `${HOME}/`);
  const agentsMod = useAgentsPages(page !== null && AGENT_PAGES.has(page));
  useEffect(() => { const onKey = (e: KeyboardEvent): void => { if (e.key === "Escape" && !e.defaultPrevented && !(e.target instanceof Element && e.target.closest("[role=dialog], [role=listbox], input"))) close(); }; window.addEventListener("keydown", onKey); return () => window.removeEventListener("keydown", onKey); });
  const navLink = (id: Group, Icon: LucideIcon, replace: boolean) => <a key={id} href={`${HOME}/settings/${id}`} data-replace={replace ? "" : undefined} aria-current={page === id ? "page" : undefined} className={`flex min-h-9 items-center gap-2.5 rounded-md px-3 text-sm touch:min-h-11 ${page === id ? "bg-row font-medium text-strong" : "text-dim hover:bg-hover hover:text-text"}`}><Icon size={16} className="flex-none" aria-hidden="true" /><span className="min-w-0 flex-1 truncate">{w.groups[id]}</span>{narrow && <ChevronRight size={16} className="flex-none text-dim" aria-hidden="true" />}</a>;
  const otherLink = <a {...settingsLink(on)} className="flex min-h-9 items-center gap-2.5 rounded-md px-3 text-sm text-dim hover:bg-hover hover:text-text touch:min-h-11"><ExternalLink size={16} className="flex-none" aria-hidden="true" /><span className="min-w-0 flex-1 truncate">{w.otherSettings}</span>{narrow && <ChevronRight size={16} className="flex-none text-dim" aria-hidden="true" />}</a>;
  const banners = <>{watchOnly && <p role="status" className="rounded-lg border border-hair bg-frame px-4 py-2.5 text-xs text-dim">{w.watchOnly}</p>}{save.failed && <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-blocked bg-blocked-soft px-4 py-2.5 text-xs"><p className="min-w-0 flex-1 text-strong">{save.retrying ? w.saving : w.saveFailed}</p><div className="flex items-center gap-2"><button type="button" className={BTN} disabled={save.retrying} onClick={discardFailed}>{w.discard}</button><button type="button" className={BTN} disabled={save.retrying} onClick={() => void retrySave(own)}>{w.retry}</button></div></div>}</>;
  const body = page === "appearance" ? <AppearancePage w={w} own={own} watchOnly={watchOnly} narrow={narrow} />
    : page === "chat" ? <ChatPage w={w} own={own} watchOnly={watchOnly} phone={phone} />
    : page === "terminal" ? <TerminalPage w={w} own={own} pcs={pcs} phone={phone} on={on} />
    : page === "alerts" ? <AlertsPage w={w} own={own} pcs={pcs} narrow={narrow} />
    : page === "shortcuts" ? <Card>{(Object.keys(KEYS) as Key[]).map((key) => { const shown = written(key); return <Row key={key} label={w.shortcuts.names[key]}>{shown ? <span className="inline-flex items-center gap-1">{shown.split("+").map((p, i) => <kbd key={i} className="rounded-xs border border-hair-strong bg-key px-1.5 py-0.5 font-mono text-xs text-strong">{ARROWS[p] ?? p}</kbd>)}</span> : <span className="text-xs text-dim">{w.off}</span>}</Row>; })}<Row icon={Keyboard} label={w.shortcuts.editInOther}><a className={BTN} {...settingsLink(on, "shortcuts")}>{w.otherSettings}<ExternalLink size={13} aria-hidden="true" /></a></Row></Card>
    : page === "devices" ? <LazyDevices pcs={pcs} on={on} />
    : page === "github" ? <LazyGitHub pcs={pcs} />
    : page === "about" ? <AboutPage w={w} own={own} />
    : page && AGENT_PAGES.has(page) ? (agentsMod ? <agentsMod.AgentSettingsPages page={page as Parameters<typeof agentsMod.AgentSettingsPages>[0]["page"]} pcs={pcs} own={own} watchOnly={watchOnly} on={on} otherSettings={w.otherSettings} /> : <p className="px-4 py-3 text-xs text-dim" role="status">…</p>) : null;
  const sections = PAGES.map(([heading, pages]) => [heading, pages.filter(([id]) => groups.some(([one]) => one === id))] as const);
  const content = <div className="mx-auto flex w-full max-w-176 flex-col gap-4">{banners}{page ? body : <>{sections.map(([heading, pages], i) => <Card key={i} title={heading ? w.sections[heading] : undefined}>{pages.map(([id, icon]) => <div key={id} className="px-1 py-0.5">{navLink(id, icon, false)}</div>)}</Card>)}<div className={CARD}><div className="px-1 py-0.5">{otherLink}</div></div></>}</div>;
  return (
    <main className={`flex h-full min-w-0 bg-panel ${narrow ? "flex-col" : ""}`}>
      {!narrow && <nav aria-label={t.settings} style={{ width: "13rem" }} className="flex flex-none flex-col border-r border-hair bg-bg pt-safe"><div className="flex h-12.75 flex-none items-center px-4"><span className="text-base font-semibold text-strong">{t.settings}</span></div><div className="scrolls flex flex-1 flex-col gap-0.5 px-2 pb-3">{sections.map(([heading, pages], i) => <div key={i} className={`flex flex-col gap-0.5 ${i > 0 ? "mt-3" : ""}`}>{heading && <p className="mb-1 px-3 text-xs font-semibold text-dim">{w.sections[heading]}</p>}{pages.map(([id, icon]) => navLink(id, icon, true))}</div>)}<hr className="my-2 h-px border-0 bg-hair" />{otherLink}</div></nav>}
      <div className={`flex min-w-0 flex-1 flex-col bg-panel ${narrow ? "" : "pt-safe"}`}>
        <header className={`flex flex-none items-center gap-2 border-b border-hair ${narrow ? "h-[calc(3.25rem+var(--top))] bg-chrome px-safe-3 pt-safe" : "h-12.75 px-5"}`}>
          {narrow && page && <a href={`${HOME}/settings`} aria-label={w.back} className={`${TOOL} text-dim`}><ArrowLeft size={18} aria-hidden="true" /></a>}
          <h1 className="min-w-0 flex-1 truncate text-base font-semibold text-strong">{page ? w.groups[page] : t.settings}</h1>
          <button type="button" aria-label={w.close} className={`${TOOL} text-dim`} onClick={close}><X size={18} aria-hidden="true" /></button>
        </header>
        <div className={`scrolls flex-1 ${narrow ? "px-safe-4 py-4 pb-safe" : "p-5"}`}>{content}</div>
      </div>
    </main>
  );
}
