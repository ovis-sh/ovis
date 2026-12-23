import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type ReactNode, type RefObject } from "react";
import { ArrowLeft, Search, SlidersHorizontal, X } from "lucide-react";

import "./SettingsDialog.css";
import "./AccountMethods.css";

import type { HerdrCoreFacts, HerdrRuntimeFacts, Machine, MachineSettings } from "../../../../packages/protocol/machines.ts";
import type { HealthAuth } from "../../../../packages/protocol/protocol.ts";
import type { AppActions } from "../lib/actions.ts";
import { machineRequest } from "../lib/api.ts";
import { currentSettingsPage } from "../lib/deepLink.ts";
import { useT } from "../lib/i18n.ts";
import { requestedSettingsPage, requestSettingsPage } from "../lib/paletteSettings.ts";
import type { PushActionResult } from "../lib/pushHealth.ts";
import { onSettingsHistory, recordSettings, settingsEntry, settingsLevels, type SettingsEntry } from "../lib/settingsHistory.ts";
import { FRONT_PAGES, GENERAL_PAGES, settingsPage, settingsPath, shownSettingsPage, trailAt, trailBack, trailOn, trailTo, type SettingsPageId } from "../lib/settingsPages.ts";
import type { UpdatesModel } from "../lib/updates.ts";
import type { SecurityFacts } from "../lib/useAccess.ts";
import { useMediaQuery } from "../lib/useMediaQuery.ts";
import type { UserError } from "../lib/userError.ts";
import { settingsQueryWords } from "../lib/settingsSearch.ts";
import { CrashProbe, RegionCrash } from "./AppCrash.tsx";
import { RenderBoundary } from "./RenderBoundary.tsx";
import { SettingsHome, settingsPageName, SettingsPageBody, SettingsResults } from "./SettingsBody.tsx";
import { SettingsBare, SettingsQuery } from "./SettingsControls.tsx";
import { SettingsFactsContext, type SettingsFacts } from "./SettingsFacts.tsx";
import { SETTINGS, settingsPlace } from "./SettingsTable.tsx";
import { Button } from "./ui/Button.tsx";
import { cn } from "./ui/cn.ts";
import { UiDialog, UiDialogHeader, type UiDialogProps } from "./ui/Dialog.tsx";
import { UiTabs, UiTabsList, UiTabsPanel, UiTabsTab } from "./ui/Tabs.tsx";

export interface SettingsDialogProps {
  open: boolean;
  /** this PC lists account-opens-all/1 now (its step-2 switch is on), from the local socket's features */
  opensAll?: () => boolean;
  /** this PC's last feature list lacked account-opens-all/1 (an explicit withdrawal, S32-1) */
  withdrawn?: () => boolean;
  section?: "updates" | null;
  linkPage?: string | null;
  linkSection?: string | null;
  onPage?: (page: string | null) => void;
  onClose: () => void;
  onUsageLogin: (paneId: string) => void;
  onOpenPane: (machineId: string, paneId: string) => void;
  actions: AppActions;
  updates: UpdatesModel;
  auth: HealthAuth | null;
  herdrVersion: string | null;
  herdrRuntime?: "herdr" | "herdr-core" | null;
  herdrCore?: HerdrCoreFacts | null;
  herdrRuntimeFacts?: HerdrRuntimeFacts | null;
  /** this PC's own core takes hc's restore_screen (packages/protocol/machines.ts HerdrIdentity) */
  herdrRestoreScreen?: boolean;
  picturesByDefault?: boolean;
  bootId?: string | null;
  onServerRestarted?: () => void;
  /** what protects this server, from the last bridge health check: never an earlier answer once one fails */
  security: SecurityFacts;
  onEnableNotifications: () => Promise<PushActionResult>;
  onDisableNotifications: () => Promise<void>;
  saveError: UserError | null;
  savePaused: boolean;
  saveRetrying: boolean;
  onRetrySave: () => void;
  overPreview?: boolean;
  machines?: readonly Machine[];
}

const NARROW_QUERY = "(max-width: 640px)";

export function SettingsDialog(props: SettingsDialogProps) {
  return props.open ? <RenderBoundary resetKey={null} fallback={() => <SettingsCrash onClose={props.onClose} overPreview={props.overPreview ?? false} />}>
    <CrashProbe region="settings" />
    <OpenSettingsDialog {...props} />
  </RenderBoundary> : null;
}

/**
 * Settings' own place in the document, under the dialogs mounted after it (FilesDialog), and its history entries
 * (lib/settingsHistory.ts) in place of the shared dialog's. A press on the backdrop closes it as the button goes down.
 */
function SettingsSurface({ overPreview, ...props }: Pick<UiDialogProps, "onClose" | "onEscape" | "initialFocus" | "render" | "aria-label" | "className" | "children"> & { overPreview: boolean }) {
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  return (
    <div ref={setHost} className="contents">
      <UiDialog
        {...props}
        container={host}
        overModal={overPreview}
        zIndex={overPreview ? "z-[calc(var(--z-modal)+2)]" : undefined}
        manageBack={false}
        sheetGrip={false}
        disablePointerDismissal
        scrimProps={{ onMouseDown: (event) => { if (event.target === event.currentTarget) props.onClose(); } }}
        scrimClassName={cn("[@media(max-width:640px)]:items-end [@media(max-width:640px)]:p-0", overPreview && "settings-over-preview")}
      />
    </div>
  );
}

function SettingsCrash({ onClose, overPreview }: { onClose: () => void; overPreview: boolean }) {
  const t = useT();
  useEffect(() => { recordSettings([{ page: null, keyBar: false }]); }, []);
  const closeRef = useRef<HTMLButtonElement>(null);
  return (
    <SettingsSurface onClose={onClose} overPreview={overPreview} initialFocus={closeRef} aria-label={t("Settings")} className="[@media(max-width:640px)]:rounded-b-none">
      <RegionCrash message={t("Settings can't be shown.")} retry={onClose} retryLabel={t("Close")} buttonRef={closeRef} />
    </SettingsSurface>
  );
}

function SaveFailure({ error, paused, retrying, onRetry }: { error: UserError; paused: boolean; retrying: boolean; onRetry: () => void }) {
  const t = useT();
  return <div className="settings-save-error flex flex-col gap-2" role="alert" data-paused={paused || undefined}>
    {error.detail === null ? <p className="m-0 text-status-blocked text-xs">{error.message}</p> : <details className="settings-details group">
      <summary className="m-0 text-status-blocked text-xs">{error.message}<span className="settings-details-toggle">{t("Details")}</span></summary>
      <code className="hidden group-open:block text-text-dim font-ui [overflow-wrap:anywhere]">{error.detail}</code>
    </details>}
    <div className="settings-save-local flex flex-wrap items-center gap-y-2 gap-x-3">
      <p className="flex-[1_1_12rem] m-0 [overflow-wrap:break-word] text-text-dim text-md [@media(hover:none)_and_(pointer:coarse)]:text-chat">{retrying ? t("Sending the change to the server…") : t("Not saved on the server yet; reloading or closing this page can undo the change.")}</p>
      <Button className="text-md pointer-coarse:[&.btn]:min-h-[var(--touch-target)] [@media(hover:none)_and_(pointer:coarse)]:text-chat disabled:opacity-100 disabled:text-text-dim pointer-fine:active:enabled:bg-elevated pointer-fine:active:enabled:border-accent [@media(hover:none)_and_(pointer:coarse)]:active:enabled:opacity-100 [@media(hover:none)_and_(pointer:coarse)]:active:enabled:bg-hover" disabled={retrying} aria-busy={retrying} onClick={onRetry}>{t("Retry")}</Button>
    </div>
  </div>;
}

/** where Settings is, and the setting or the group on it to show first */
interface Place { trail: SettingsPageId[]; name: string | null }

/** a page and a name on it; on a computer, one of General's pages is a part of it, named by its first group */
function placeOf(page: SettingsPageId, name: string | null, narrow: boolean): Place {
  return { trail: trailTo(page), name: name ?? (!narrow && page !== "appearance" && GENERAL_PAGES.includes(page) ? SETTINGS[page][0]!.id : null) };
}

/** the page an entry of the browser's history holds, whichever version wrote it: the key bar's editor was once a layer over its page */
function entryPage(entry: SettingsEntry): SettingsPageId | null {
  return entry.keyBar ? "key-bar" : settingsPage(currentSettingsPage(entry.page))?.id ?? null;
}

/** Where Settings opens: on what it was asked for, where the browser's history was, on the link's page, else at its start. */
function startPlace({ section, linkPage, linkSection }: SettingsDialogProps, narrow: boolean): Place {
  if (section === "updates") return placeOf("about", "updates", narrow);
  const asked = requestedSettingsPage();
  if (asked !== null) {
    const { page, section: name } = settingsPlace(asked.page, asked.section ?? null);
    if (page !== null) return placeOf(page, name, narrow);
  }
  const entry = settingsEntry(window.history.state);
  const restored = entry === null ? null : entryPage(entry);
  if (entry !== null && restored !== null) return { trail: trailAt([], narrow, { page: restored, depth: entry.depth }), name: null };
  const linked = settingsPlace(linkPage ?? null, linkSection ?? null);
  return linked.page === null ? { trail: [], name: null } : placeOf(linked.page, linked.section, narrow);
}

/** the first of a row's controls to give the focus to: never a text field, which would bring up a phone's keyboard */
function controlOf(row: HTMLElement): HTMLElement {
  return row.matches("button") ? row
    : row.querySelector<HTMLElement>('[role="radio"][aria-checked="true"]') ?? row.querySelector<HTMLElement>("button:not(.settings-reset, :disabled), select:not(:disabled)") ?? row;
}

const LANDED_MS = 1600;
let unmark: (() => void) | null = null;

/** Puts a setting or a group in sight with the focus on it, and marks it for a moment. */
export function land(target: HTMLElement): void {
  const row = target.hasAttribute("data-setting");
  const control = row ? controlOf(target) : target;
  if (control === target && row && !target.matches("button")) target.tabIndex = -1;
  control.focus({ preventScroll: true });
  target.scrollIntoView({ block: row ? "center" : "start" });
  unmark?.();
  // an agent is one folded row: what a link or a search leads to is its details
  const fold = target.querySelector<HTMLElement>(":scope > * > [data-unfolds]");
  if (fold !== null && (fold.getAttribute("aria-expanded") ?? fold.getAttribute("aria-pressed")) === "false") fold.click();
  target.dataset["landed"] = "";
  const timer = window.setTimeout(() => unmark?.(), LANDED_MS);
  unmark = () => { window.clearTimeout(timer); delete target.dataset["landed"]; unmark = null; };
}

/**
 * Where the focus and the scroll go as a page opens: to the setting a link or a search names, to Back on a page
 * opened by a row of the last one, and back to that row on the way back. A group that comes late (what a PC answers)
 * is waited for until the person moves, and one that is landed on stays in sight while what is above it grows.
 */
function SettingsFocus({ path, searching, landing, scrolls, bodyRef, backRef, navRef }: {
  path: readonly (SettingsPageId | null)[];
  searching: boolean;
  landing: RefObject<string | null>;
  scrolls: RefObject<Map<SettingsPageId | null, number>>;
  bodyRef: RefObject<HTMLDivElement | null>;
  backRef: RefObject<HTMLButtonElement | null>;
  navRef: RefObject<HTMLDivElement | null>;
}) {
  const shown = useRef<readonly (SettingsPageId | null)[] | null>(null);
  const awaited = useRef<string | null>(null);
  const following = useRef<HTMLElement | null>(null);
  const page = path.at(-1) ?? null;
  const key = path.join("/");
  useLayoutEffect(() => {
    const body = bodyRef.current;
    if (body === null || searching) { awaited.current = null; following.current = null; return; }
    const before = shown.current;
    shown.current = path;
    const find = (name: string): HTMLElement | null => body.querySelector<HTMLElement>(`[data-section="${CSS.escape(name)}"]`) ?? body.querySelector<HTMLElement>(`[data-setting="${CSS.escape(name)}"]`);
    const name = landing.current;
    landing.current = null;
    const left = before?.at(-1) ?? null;
    if (name !== null) {
      const target = find(name);
      if (target !== null) { land(target); following.current = target; }
      else {
        (backRef.current ?? navRef.current?.querySelector<HTMLElement>('[aria-selected="true"]') ?? body).focus({ preventScroll: true });
        awaited.current = name;
      }
    } else if (before === null) (backRef.current ?? navRef.current?.querySelector<HTMLElement>('[aria-selected="true"]') ?? body).focus({ preventScroll: true });
    else if (before.length > path.length) {
      body.scrollTop = scrolls.current.get(page) ?? 0;
      const opener = left === null ? null : body.querySelector<HTMLElement>(`[data-opens="${left}"]`);
      if (!navRef.current?.contains(document.activeElement)) (opener ?? body).focus({ preventScroll: true });
    } else if (left !== page && !navRef.current?.contains(document.activeElement)) (backRef.current ?? body).focus({ preventScroll: true });
    // a search opened the page it was over: what was pressed is gone, and the focus with it
    else if (document.activeElement === null || document.activeElement === document.body) body.focus({ preventScroll: true });

    // The subscription is made again whenever this runs, so development's replay of the effect keeps following.
    const moves = ["wheel", "touchstart", "pointerdown", "keydown"] as const;
    const wait = awaited.current;
    if (wait !== null) {
      const anchor = document.activeElement;
      const moved = (event: FocusEvent): void => { if (event.target !== anchor) stop(); };
      const unsubscribe = (): void => {
        observer.disconnect();
        for (const move of moves) body.removeEventListener(move, stop);
        document.removeEventListener("focusin", moved);
      };
      const stop = (): void => { awaited.current = null; unsubscribe(); };
      const observer = new MutationObserver(() => {
        const target = find(wait);
        if (target === null) return;
        stop();
        land(target);
      });
      observer.observe(body, { childList: true, subtree: true });
      for (const move of moves) body.addEventListener(move, stop, { passive: true });
      document.addEventListener("focusin", moved);
      return () => { unsubscribe(); };
    }
    const target = following.current;
    if (target === null || !body.contains(target)) { following.current = null; return; }
    const observer = new ResizeObserver(() => target.scrollIntoView({ block: target.hasAttribute("data-setting") ? "center" : "start" }));
    const unsubscribe = (): void => {
      observer.disconnect();
      for (const move of moves) body.removeEventListener(move, stop);
    };
    const stop = (): void => { following.current = null; unsubscribe(); };
    for (const element of body.children) observer.observe(element);
    for (const move of moves) body.addEventListener(move, stop, { passive: true });
    return unsubscribe;
  }, [key, searching]);
  return null;
}

const HEAD_BUTTON = "pointer-coarse:[&.icon-button]:w-[var(--touch-target)] pointer-coarse:[&.icon-button]:h-[var(--touch-target)]";
const BODY = "modal-body settings-body flex min-h-0 flex-1 flex-col bg-surface-well outline-none";
const BODY_LIST = `${BODY} gap-5 overflow-y-auto px-5 pt-4 pb-6 [&>*]:flex-none [@media(max-width:640px)]:gap-4 [@media(max-width:640px)]:px-4 [@media(max-width:640px)]:pt-3`;
/** the key bar's editor has a scroll and a foot of its own */
const BODY_WHOLE = `${BODY} overflow-hidden [&>*]:flex-1 [&>*]:min-h-0`;

function OpenSettingsDialog(props: SettingsDialogProps) {
  const { onPage, onClose, saveError, savePaused, saveRetrying, onRetrySave, overPreview = false, machines = [], updates, auth } = props;
  const t = useT();
  const narrow = useMediaQuery(NARROW_QUERY);
  const [start] = useState(() => startPlace(props, narrow));
  // the request is read, not taken, so a remount in development finds it again
  useEffect(() => requestSettingsPage(null), []);
  const [trail, setTrail] = useState<readonly SettingsPageId[]>(start.trail);
  const landing = useRef<string | null>(start.name);
  const path = settingsPath(trail, narrow);
  const page = path.at(-1) ?? null;
  const key = path.join("/");
  useEffect(() => { recordSettings(settingsLevels(path)); }, [key]);
  const named = page === null ? null : trail.at(-1) ?? page;
  useEffect(() => { onPage?.(named); }, [onPage, named]);
  const history = useRef<(entry: SettingsEntry | null, own: boolean) => void>(() => {});
  history.current = (entry, own) => {
    if (own || entry === null) return;
    setQuery("");
    setTrail(trailAt(trail, narrow, { page: entryPage(entry), depth: entry.depth }));
  };
  useEffect(() => onSettingsHistory((entry, own) => history.current(entry, own)), []);

  const [query, setQuery] = useState("");
  const words = useMemo(() => settingsQueryWords(query, t), [query, t]);
  const searching = words.length > 0;
  const searchRef = useRef<HTMLInputElement>(null);
  const backRef = useRef<HTMLButtonElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const navRef = useRef<HTMLDivElement>(null);
  const scrolls = useRef(new Map<SettingsPageId | null, number>());
  /** whether a press began on the page that is drawn: the rest of a double click on the row that opened it did not */
  const pressedHere = useRef(false);
  useLayoutEffect(() => { pressedHere.current = false; }, [key]);

  const go = (next: readonly SettingsPageId[], name: string | null = null): void => {
    landing.current = name;
    scrolls.current.delete(settingsPath(next, narrow).at(-1) ?? null);
    setQuery("");
    setTrail(next);
  };
  const openPage = (to: SettingsPageId, from: SettingsPageId): void => go(trailOn(trail, narrow, from, to));
  const goBack = (): void => setTrail(trailBack(trail, narrow));

  const readsPc = searching || page === "environments" || page === "more-environments";
  const [pcSettings, setPcSettings] = useState<MachineSettings | null>(null);
  useEffect(() => {
    if (!readsPc) return;
    let live = true;
    machineRequest<MachineSettings>("/settings").then((settings) => { if (live) setPcSettings(settings); }, () => { if (live) setPcSettings(null); });
    return () => { live = false; };
  }, [readsPc]);

  const facts: SettingsFacts = { ...props, machines, watching: auth?.role === "watch", pcSettings, narrow, openPage };
  const nav = FRONT_PAGES.filter(({ id }) => shownSettingsPage(id, false) === id);
  const onTabKey = (event: ReactKeyboardEvent<HTMLButtonElement>, index: number): void => {
    const to = event.key === "ArrowDown" ? index + 1 : event.key === "ArrowUp" ? index - 1 : event.key === "Home" ? 0 : event.key === "End" ? nav.length - 1 : null;
    if (to === null) return;
    event.preventDefault();
    const next = nav[(to + nav.length) % nav.length]!.id;
    navRef.current?.querySelector<HTMLElement>(`[data-settings-page="${next}"]`)?.focus();
    go([next]);
  };

  const parent = path.length > 1 ? path.at(-2) ?? null : null;
  const backLabel = parent === null ? t("Back to settings") : t("Back to {page}", { page: settingsPageName(parent, narrow, t) });
  const title = page === null ? t("Settings") : settingsPageName(page, narrow, t);
  const failure = saveError !== null && <SaveFailure error={saveError} paused={savePaused} retrying={saveRetrying} onRetry={onRetrySave} />;
  // a phone's first screen is one list under the search: the field stands where its title would
  const home = narrow && page === null;
  const search = (
    <div className={cn("settings-search relative flex items-center", home ? "flex-1 min-w-0" : "flex-none")}>
      <Search className="absolute left-3 w-[var(--icon-size-md)] h-[var(--icon-size-md)] text-text-dim pointer-events-none" aria-hidden="true" />
      <input
        ref={searchRef}
        type="search"
        className="input settings-search-input box-border w-full min-w-0 pl-[calc(var(--space-3)+var(--icon-size-md)+var(--space-2))]"
        value={query}
        placeholder={t("Search settings")}
        aria-label={t("Search settings")}
        aria-controls={searching ? "settings-search-results" : undefined}
        autoComplete="off"
        spellCheck={false}
        onChange={(event) => setQuery(event.target.value)}
      />
    </div>
  );
  const header = (
    <UiDialogHeader bordered className={cn("settings-header flex-none", narrow && "[&.modal-header]:ps-4 [&.modal-header]:pe-2 [&.modal-header]:py-2")}>
      {path.length > 1 && !searching && <Button variant="icon" className={cn("settings-back", HEAD_BUTTON, narrow ? "-ms-3" : "-ms-2")} ref={backRef} aria-label={backLabel} title={backLabel} onClick={goBack}><ArrowLeft aria-hidden="true" /></Button>}
      <h2 className={home ? "visually-hidden" : "modal-title flex min-w-0 flex-1 items-baseline gap-2 m-0 text-section-title font-semibold text-text-strong"}>
        <span className="min-w-0 truncate">{searching && !narrow ? t("Search results") : title}</span>
        {/* one name for a page and for its rarely used rest: which of the two this is */}
        {!searching && page !== null && settingsPage(page)!.parent === "more" && <span className="settings-title-more min-w-0 truncate text-text-dim text-sm font-medium">{t("More settings")}</span>}
      </h2>
      {home && search}
      <Button variant="icon" className={HEAD_BUTTON} aria-label={t("Close settings")} title={t("Close settings")} onClick={onClose}><X aria-hidden="true" /></Button>
    </UiDialogHeader>
  );
  const content: ReactNode = page === null ? <SettingsHome /> : <SettingsPageBody page={page} narrow={narrow} />;
  const bodyProps = {
    // the page's own name, where a tab's panel would say its tab's for the pages behind it too
    ref: bodyRef, tabIndex: -1, "aria-label": title, "aria-labelledby": undefined, "data-page": page ?? "home",
    className: page === "key-bar" ? BODY_WHOLE : BODY_LIST,
    onScroll: (event: { currentTarget: HTMLElement }) => { scrolls.current.set(page, event.currentTarget.scrollTop); },
    // the rest of a double click on the row that opened this page: what now stands under the pointer is a setting nobody aimed at
    onClickCapture: (event: ReactMouseEvent) => {
      if (event.detail === 1) pressedHere.current = true;
      else if (event.detail > 1 && !pressedHere.current) { event.preventDefault(); event.stopPropagation(); }
    },
  };
  const results = (
    <div id="settings-search-results" className={cn(BODY_LIST, "settings-search-results")} role="region" aria-label={t("Search results")}>
      {failure}
      <p className="settings-search-empty m-0 text-text-dim text-sm" role="status">{t("No settings match.")}</p>
      <SettingsQuery.Provider value={words}>
        <SettingsResults onOpen={(to, name) => { const place = placeOf(to, name, narrow); go(place.trail, place.name); }} />
      </SettingsQuery.Provider>
    </div>
  );

  return (
    <SettingsSurface
      onClose={onClose}
      onEscape={() => {
        if (query !== "") {
          setQuery("");
          searchRef.current?.focus();
        } else if (page === "key-bar") goBack();
        else return false;
        return true;
      }}
      overPreview={overPreview}
      initialFocus={() => backRef.current ?? bodyRef.current ?? true}
      render={<section />}
      aria-label={t("Settings")}
      className={cn(
        "settings-dialog w-[min(100%,calc(var(--content-w)*1.25))] h-[min(100%,50rem)] [@media(max-width:640px)]:h-[92%] [@media(max-width:640px)]:rounded-b-none [&_.icon-button_svg]:w-[var(--icon-size)] [&_.icon-button_svg]:h-[var(--icon-size)] pointer-coarse:[&_.input]:min-h-[var(--touch-target)]",
        !narrow && "[&.modal]:flex-row",
      )}
    >
      <SettingsFactsContext.Provider value={facts}>
        <SettingsBare.Provider value={true}>
          {narrow ? <>
            {header}
            {searching && page === null ? results : <div key={key} role="region" {...bodyProps}>{failure}{content}</div>}
          </> : (
            <UiTabs orientation="vertical" value={path[0]} onValueChange={(next) => { if (typeof next === "string") go([next as SettingsPageId]); }} className="settings-tabs-root [&[data-orientation]]:contents">
              <nav className="settings-nav flex flex-[0_0_15rem] flex-col gap-3 min-h-0 px-3 py-4 overflow-y-auto bg-nav border-r border-border-hairline" aria-label={t("Settings")}>
                <p className="settings-nav-title m-0 px-3 pt-1 text-text-strong text-section-title font-semibold" aria-hidden="true">{t("Settings")}</p>
                {search}
                <UiTabsList ref={navRef} className="settings-tabs [&[data-orientation]]:gap-[var(--space-half)]">
                  {nav.map(({ id, icon }, index) => {
                    const Icon = id === "appearance" ? SlidersHorizontal : icon;
                    const selected = !searching && path[0] === id;
                    return (
                      <UiTabsTab
                        key={id}
                        value={id}
                        className="settings-tab [&.settings-tab]:flex [&.settings-tab]:justify-start [&.settings-tab]:gap-3 [&.settings-tab]:h-auto [&.settings-tab]:min-h-[var(--control-h)] pointer-coarse:[&.settings-tab]:min-h-[var(--touch-target)] [&.settings-tab]:px-3 [&.settings-tab]:rounded-md [&.settings-tab]:text-text [&.settings-tab]:text-sm [&.settings-tab]:font-medium [&.settings-tab]:text-left [&.settings-tab]:hover:bg-[var(--side-hover)] [&.settings-tab]:aria-selected:bg-[var(--side-selected)] [&.settings-tab]:aria-selected:text-text-strong [&.settings-tab]:aria-selected:font-[var(--fw-selected)] [&.settings-tab]:aria-selected:contrast-more:shadow-[inset_0_0_0_var(--hairline)_var(--text)] motion-reduce:transition-none [&_svg]:flex-none [&_svg]:w-[var(--icon-size-md)] [&_svg]:h-[var(--icon-size-md)] [&_svg]:text-text-dim aria-selected:[&_svg]:text-accent"
                        data-settings-page={id}
                        aria-selected={selected}
                        aria-controls={selected ? "settings-panel" : undefined}
                        tabIndex={path[0] === id ? 0 : -1}
                        onClick={() => go([id])}
                        onKeyDown={(event) => onTabKey(event, index)}
                      >
                        <Icon aria-hidden="true" />
                        <span className="flex-1 min-w-0 overflow-hidden text-ellipsis whitespace-nowrap">{settingsPageName(id, false, t)}</span>
                        {id === "about" && updates.status?.available === true && <span className="settings-tab-news flex-none w-[var(--dot-size-sm)] h-[var(--dot-size-sm)] rounded-pill bg-accent" role="img" aria-label={t("Update ready")} title={t("Update ready")} />}
                      </UiTabsTab>
                    );
                  })}
                </UiTabsList>
              </nav>
              <div className="settings-main flex flex-1 flex-col min-w-0 min-h-0">
                {header}
                {searching ? results : <UiTabsPanel key={key} value={path[0]} keepMounted id="settings-panel" {...bodyProps}>{failure}{content}</UiTabsPanel>}
              </div>
            </UiTabs>
          )}
        </SettingsBare.Provider>
      </SettingsFactsContext.Provider>
      <SettingsFocus path={path} searching={searching} landing={landing} scrolls={scrolls} bodyRef={bodyRef} backRef={backRef} navRef={navRef} />
    </SettingsSurface>
  );
}
