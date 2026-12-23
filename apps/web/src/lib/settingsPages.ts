import { useMemo } from "react";
import { Bell, Bot, CircleEllipsis, Command, FileText, FlaskConical, Gauge, Info, Keyboard, MessageSquare, MonitorSmartphone, Palette, PanelLeft, SquareTerminal, Type, type LucideIcon } from "lucide-react";

import type { Translate } from "./i18n.ts";
import { useTouchPhone } from "../components/SettingsControls.tsx";

/**
 * Settings' pages. The first ten are what a person meets on opening it; the rest are a step into one of those, or a
 * topic of More settings. Which setting is on which page is components/SettingsTable.tsx.
 */
export type SettingsPageId =
  | "appearance" | "typing" | "sidebar" | "chat" | "usage" | "alerts" | "agents" | "environments" | "about" | "more"
  | "colors" | "text" | "font-interface" | "font-terminal" | "key-bar" | "quick-replies"
  | "more-appearance" | "font-chat" | "more-typing" | "shortcuts" | "more-sidebar" | "more-chat" | "files" | "terminal"
  | "more-alerts" | "more-usage" | "more-agents" | "more-environments" | "experimental";

export interface SettingsPage {
  id: SettingsPageId;
  icon: LucideIcon;
  label: (t: Translate) => string;
  /** the page it is opened from, and Back returns to; none for a page of the first screen */
  parent?: SettingsPageId;
}

export const SETTINGS_PAGES: readonly SettingsPage[] = [
  { id: "appearance", icon: Palette, label: (t) => t("Appearance") },
  { id: "typing", icon: Keyboard, label: (t) => t("Typing") },
  { id: "sidebar", icon: PanelLeft, label: (t) => t("Sidebar") },
  { id: "chat", icon: MessageSquare, label: (t) => t("Chat") },
  { id: "usage", icon: Gauge, label: (t) => t("Usage") },
  { id: "alerts", icon: Bell, label: (t) => t("Alerts") },
  { id: "agents", icon: Bot, label: (t) => t("Agents") },
  { id: "environments", icon: MonitorSmartphone, label: (t) => t("PCs & devices") },
  { id: "about", icon: Info, label: (t) => t("Updates & help") },
  { id: "more", icon: CircleEllipsis, label: (t) => t("More settings") },

  { id: "colors", icon: Palette, label: (t) => t("Colors"), parent: "appearance" },
  { id: "text", icon: Type, label: (t) => t("Text"), parent: "appearance" },
  { id: "font-interface", icon: Type, label: (t) => t("Interface font"), parent: "text" },
  { id: "font-terminal", icon: Type, label: (t) => t("Terminal font"), parent: "text" },
  { id: "key-bar", icon: Keyboard, label: (t) => t("Key bar"), parent: "typing" },
  { id: "quick-replies", icon: MessageSquare, label: (t) => t("Quick replies"), parent: "typing" },

  { id: "more-appearance", icon: Palette, label: (t) => t("Appearance"), parent: "more" },
  { id: "font-chat", icon: Type, label: (t) => t("Chat font"), parent: "more-appearance" },
  { id: "more-typing", icon: Keyboard, label: (t) => t("Typing"), parent: "more" },
  { id: "shortcuts", icon: Command, label: (t) => t("Shortcuts"), parent: "more" },
  { id: "more-sidebar", icon: PanelLeft, label: (t) => t("Sidebar"), parent: "more" },
  { id: "more-chat", icon: MessageSquare, label: (t) => t("Chat"), parent: "more" },
  { id: "files", icon: FileText, label: (t) => t("Files & links"), parent: "more" },
  { id: "terminal", icon: SquareTerminal, label: (t) => t("Terminal"), parent: "more" },
  { id: "more-alerts", icon: Bell, label: (t) => t("Alerts"), parent: "more" },
  { id: "more-usage", icon: Gauge, label: (t) => t("Usage"), parent: "more" },
  { id: "more-agents", icon: Bot, label: (t) => t("Agents"), parent: "more" },
  { id: "more-environments", icon: MonitorSmartphone, label: (t) => t("PCs & devices"), parent: "more" },
  { id: "experimental", icon: FlaskConical, label: (t) => t("Experimental"), parent: "more" },
];

const BY_ID = new Map<string, SettingsPage>(SETTINGS_PAGES.map((page) => [page.id, page]));

export function settingsPage(id: string | null): SettingsPage | null {
  return id === null ? null : BY_ID.get(id) ?? null;
}

/** A computer shows these on one page, General, one under the other; a phone gives each a page and the first the opening screen. */
export const GENERAL_PAGES: readonly SettingsPageId[] = ["appearance", "typing", "sidebar", "chat"];

/** the pages opened from the first screen: the menu on a computer (with General for its four), the rows on a phone */
export const FRONT_PAGES: readonly SettingsPage[] = SETTINGS_PAGES.filter(({ parent }) => parent === undefined);

/** where a page is drawn: null is a phone's opening screen, which holds Appearance */
export function shownSettingsPage(id: SettingsPageId, narrow: boolean): SettingsPageId | null {
  if (!GENERAL_PAGES.includes(id)) return id;
  return !narrow ? "appearance" : id === "appearance" ? null : id;
}

/** the pages a person steps through to one, that one last */
export function trailTo(id: SettingsPageId): SettingsPageId[] {
  const parent = BY_ID.get(id)!.parent;
  return parent === undefined ? [id] : [...trailTo(parent), id];
}

/**
 * The screens of a trail, from the first one down: what Back steps through. The first is the menu's selected entry on a
 * computer and the opening screen (null) on a phone, where General's pages are screens of their own.
 */
export function settingsPath(trail: readonly SettingsPageId[], narrow: boolean): (SettingsPageId | null)[] {
  const path: (SettingsPageId | null)[] = narrow ? [null] : [];
  for (const id of trail) {
    const shown = shownSettingsPage(id, narrow);
    if (shown !== path.at(-1)) path.push(shown);
  }
  return path.length === 0 ? ["appearance"] : path;
}

/** one screen back along a trail */
export function trailBack(trail: readonly SettingsPageId[], narrow: boolean): SettingsPageId[] {
  const depth = settingsPath(trail, narrow).length;
  let end = trail.length;
  while (end > 0 && settingsPath(trail.slice(0, end), narrow).length >= depth) end--;
  return trail.slice(0, end);
}

/** The trail after the browser went to one of its own entries: back along it, on by the step it took before, or, for one it does not know, the usual way to that page. */
export function trailAt(trail: readonly SettingsPageId[], narrow: boolean, entry: { page: SettingsPageId | null; depth: number }): SettingsPageId[] {
  for (let end = trail.length; end >= 0; end--) {
    const path = settingsPath(trail.slice(0, end), narrow);
    if (path.length === entry.depth && path.at(-1) === entry.page) return trail.slice(0, end);
  }
  if (entry.page === null) return [];
  const on = [...trail, entry.page];
  return entry.depth === settingsPath(trail, narrow).length + 1 && settingsPath(on, narrow).length === entry.depth ? on : trailTo(entry.page);
}

/**
 * The trail after a link on the page `from` was followed to `page`. A page opened from another than its own parent returns
 * there: More settings of Typing, opened on Typing. Only a phone's first screen leads to a page of the menu, and a computer
 * has those side by side: one opened on a phone is still the menu's when the window grows wide.
 */
export function trailOn(trail: readonly SettingsPageId[], narrow: boolean, from: SettingsPageId, page: SettingsPageId): SettingsPageId[] {
  if (BY_ID.get(page)!.parent === undefined) return [page];
  const here = trail.at(-1);
  const same = here !== undefined && shownSettingsPage(here, narrow) === shownSettingsPage(from, narrow);
  return [...(same ? [...trail.slice(0, -1), from] : trailTo(from)), page];
}

/** The pages this device has: no Shortcuts on a phone. */
export function useSettingsPages(): readonly SettingsPage[] {
  const phone = useTouchPhone();
  return useMemo(() => SETTINGS_PAGES.filter(({ id }) => id !== "shortcuts" || !phone), [phone]);
}
