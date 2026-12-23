import { memo, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronRight } from "lucide-react";

import { useT, type Translate } from "../lib/i18n.ts";
import { notificationState } from "../lib/notifications.ts";
import { usePushHealth } from "../lib/pushHealth.ts";
import { pushSupported } from "../lib/push.ts";
import { runningAppVersion } from "../lib/runningVersion.ts";
import { GENERAL_PAGES, settingsPage, SETTINGS_PAGES, type SettingsPageId } from "../lib/settingsPages.ts";
import { heldWords, looserWords, settingsQueryWords } from "../lib/settingsSearch.ts";
import { agentDisplayName } from "../../../../packages/protocol/agent-names.ts";
import { SUPPORTED_AGENT_KINDS } from "../../../../packages/protocol/supported-agents.ts";
import { alertsHereOn } from "./SettingsAlertRows.tsx";
import { SettingsGroup, SettingsPageName, SettingsQuery, SettingsRowName } from "./SettingsControls.tsx";
import { SettingsAt, useSettingsFacts, useSettingsHere, type SettingsHere } from "./SettingsFacts.tsx";
import { LIST_PAGES, SettingsIcons, SettingsLink } from "./SettingsRows.tsx";
import { changedCount, MORE_OF, rowsHere, SETTINGS } from "./SettingsTable.tsx";

declare const __APP_VERSION__: string;

/** a page's name: a computer's first page holds the four of General, and is called so there */
export function settingsPageName(page: SettingsPageId, narrow: boolean, t: Translate): string {
  return page === "appearance" && !narrow ? t("General") : settingsPage(page)!.label(t);
}

/**
 * The groups of one page; `headed`: under others of its kind, so its name heads them, with its way to More settings.
 * Kept as drawn while a search is typed: each row reads the search itself, and some of them take long to draw.
 */
const Groups = memo(function Groups({ page, headed = false }: { page: SettingsPageId; headed?: boolean }) {
  const t = useT();
  const here = useSettingsHere();
  const name = settingsPage(page)!.label(t);
  return (
    <SettingsAt.Provider value={page}>
      <SettingsPageName.Provider value={name}>
        {SETTINGS[page].map(({ id, title, rows, Body }, index) => {
          if (Body !== undefined) return <Body key={id} />;
          const shown = rows.filter((entry) => entry.when?.(here) ?? true);
          if (shown.length === 0) return null;
          const first = headed && index === 0;
          return (
            <SettingsGroup key={id} section={id} className={first ? "settings-part" : undefined} title={title?.(t) ?? (first ? name : undefined)} end={first ? <MoreLink page={page} /> : undefined}>
              {shown.map(({ id, Row }) => <SettingsRowName.Provider key={id} value={id}><Row /></SettingsRowName.Provider>)}
            </SettingsGroup>
          );
        })}
      </SettingsPageName.Provider>
    </SettingsAt.Provider>
  );
});

/** what the rest of a page is behind, at the end of its heading */
function MoreLink({ page }: { page: SettingsPageId }) {
  const t = useT();
  const { openPage } = useSettingsFacts();
  const more = MORE_OF[page]!;
  return (
    <button type="button" className="settings-more inline-flex flex-none items-center gap-[var(--space-half)] min-h-[var(--pointer-target)] pointer-coarse:min-h-[var(--touch-target)] pointer-coarse:-my-2 px-[var(--settings-inset)] border-0 rounded-sm bg-transparent text-text-dim text-meta cursor-pointer hover:text-text-strong focus-visible:[outline:var(--ring)] [&_svg]:w-[var(--icon-size-sm)] [&_svg]:h-[var(--icon-size-sm)]"
      data-opens={more} aria-label={`${settingsPage(page)!.label(t)}: ${t("More settings")}`} onClick={() => openPage(more, page)}>
      {t("More settings")}<ChevronRight aria-hidden="true" />
    </button>
  );
}

/** "3 changed", or nothing */
function useChanged(): (page: SettingsPageId) => string | undefined {
  const t = useT();
  const here = useSettingsHere();
  return (page) => {
    const count = changedCount(page, here);
    return count === 0 ? undefined : t("{count} changed", { count });
  };
}

/** the row at a page's end that opens the rest of it, where this device has any */
function MoreRow({ page }: { page: SettingsPageId }) {
  const t = useT();
  const here = useSettingsHere();
  const changed = useChanged();
  const more = MORE_OF[page];
  if (more === undefined || rowsHere(more, here).length === 0) return null;
  return <SettingsAt.Provider value={page}><SettingsGroup><SettingsLink page={more} label={t("More settings")} value={changed(more)} /></SettingsGroup></SettingsAt.Provider>;
}

/** whether an alert would reach this device now */
function useAlertsWord(): string {
  const t = useT();
  const { settings } = useSettingsHere();
  const { health } = usePushHealth();
  if (settings.alertsOn && notificationState() === "denied") return t("Not allowed");
  if (!alertsHereOn(settings.alertsOn)) return t("Off|state");
  if (!pushSupported()) return t("On in the app");
  return health.problem === null ? t("On|state") : t("Needs attention");
}

/** what the first screen says of a page beside its name, where one word tells what is behind it */
function usePageWord(): (page: SettingsPageId) => string | undefined {
  const t = useT();
  const { settings } = useSettingsHere();
  const { updates } = useSettingsFacts();
  const changed = useChanged();
  const alerts = useAlertsWord();
  const words: Partial<Record<SettingsPageId, string | undefined>> = {
    usage: settings.showUsage ? undefined : t("Off|state"),
    alerts,
    about: updates.status?.available === true ? t("Update ready") : runningAppVersion(updates.status, __APP_VERSION__).replace(/ \(.*/, ""),
    more: changed("more"),
  };
  return (page) => words[page];
}

const HOME: readonly (readonly SettingsPageId[])[] = [["typing", "sidebar", "chat", "usage", "alerts"], ["agents", "environments", "about"], ["more"]];

/** A phone's first screen: how Ovis looks, set right here, then a row for every other page. */
export function SettingsHome() {
  const t = useT();
  const word = usePageWord();
  return (
    <SettingsIcons.Provider value={true}>
      <Groups page="appearance" />
      {HOME.map((pages) => (
        <SettingsGroup key={pages[0]}>
          {pages.map((page) => <SettingsLink key={page} page={page} label={settingsPage(page)!.label(t)} value={word(page)} />)}
        </SettingsGroup>
      ))}
    </SettingsIcons.Provider>
  );
}

/** the topics of More settings that have something for this device, each with what it holds */
function MoreTopics() {
  const t = useT();
  const here = useSettingsHere();
  const changed = useChanged();
  const topics = SETTINGS_PAGES.filter(({ id, parent }) => parent === "more" && rowsHere(id, here).length > 0);
  return (
    <SettingsAt.Provider value="more">
      <SettingsIcons.Provider value={true}>
        <SettingsGroup section="more">
          {topics.map(({ id, label }) => <SettingsLink key={id} page={id} label={label(t)} value={changed(id)} note={rowsHere(id, here).filter(({ rare }) => rare !== true).map((entry) => entry.name(t)).join(", ")} />)}
        </SettingsGroup>
      </SettingsIcons.Provider>
    </SettingsAt.Provider>
  );
}

/** the pages whose names mostly stand alone: the agents and the shortcuts, by their own names */
const NO_SENTENCES: ReadonlySet<SettingsPageId> = new Set(["more-agents", "shortcuts"]);

/** A finger has nothing to rest on a name with, so the pages of what is rarely used say how to read what a row does. */
function TapHint({ page }: { page: SettingsPageId }) {
  const t = useT();
  return useSettingsHere().touch && !NO_SENTENCES.has(page) ? <p className="settings-hint settings-tap-hint px-[calc(var(--space-4)+var(--hairline))]">{t("Tap a name to read what it does.")}</p> : null;
}

export function SettingsPageBody({ page, narrow }: { page: SettingsPageId; narrow: boolean }): ReactNode {
  if (page === "more") return <MoreTopics />;
  if (page === "appearance" && !narrow) return GENERAL_PAGES.map((id) => <Groups key={id} page={id} headed />);
  return <>{settingsPage(page)!.parent === "more" && <TapHint page={page} />}<Groups page={page} /><MoreRow page={page} /></>;
}

/** the names a page is found by: its own, its settings', and on the agents' page theirs */
function namesOn(page: SettingsPageId, t: Translate): string[] {
  const agents = page === "agents" ? [...SUPPORTED_AGENT_KINDS].flatMap((kind) => [kind, agentDisplayName(kind)]) : [];
  return [settingsPage(page)!.label(t), ...SETTINGS[page].flatMap(({ rows }) => rows.map((entry) => entry.name(t))), ...agents];
}

/** the pages a search looks through, of those with something for this device: first those where something is called just that, then those with a name that, said after its page's, holds the most of it */
function searchedPages(words: readonly string[], here: SettingsHere, t: Translate): SettingsPageId[] {
  const asked = words.join("");
  const pages = SETTINGS_PAGES.map(({ id }) => id).filter((id) => !LIST_PAGES.has(id) && rowsHere(id, here).length > 0);
  const near = new Map(pages.map((page) => [page, Math.max(...namesOn(page, t).map((name) => settingsQueryWords(name, t).join("") === asked ? 99 : heldWords(words, `${settingsPage(page)!.label(t)} ${name}`)))]));
  return pages.sort((a, b) => near.get(b)! - near.get(a)!);
}

/** how long a search may find nothing, as what a page asks its server for comes in, before what is near is shown */
const NEAR_MS = 300;

/** The settings a search finds, on their own pages and ready to change, or else those that come near it. */
export function SettingsResults({ onOpen }: { onOpen: (page: SettingsPageId, name: string | null) => void }) {
  const t = useT();
  const words = useContext(SettingsQuery);
  const asked = words.join(" ");
  const looser = looserWords(words);
  /** the last search that had its time, and whether it had found nothing by then */
  const [tried, setTried] = useState<{ asked: string; empty: boolean } | null>(null);
  const said = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (looser === null) return;
    const timer = setTimeout(() => setTried({ asked, empty: firstFound(said.current!.parentElement) === null }), NEAR_MS);
    return () => clearTimeout(timer);
  }, [asked, looser === null]);
  const near = looser !== null && tried?.asked === asked && tried.empty;
  // "No settings match." is said once nothing came near either
  const settled = looser === null || tried?.asked === asked;
  return (
    <SettingsQuery.Provider value={near ? looser : words}>
      <p className="settings-search-empty m-0 text-text-dim text-sm" role="status">{settled && t("No settings match.")}</p>
      <p ref={said} className="settings-search-near m-0 text-text-dim text-sm empty:hidden" role="status">{near && t("No exact match. The closest settings:")}</p>
      <FoundPages words={near ? looser : words} onOpen={onOpen} />
    </SettingsQuery.Provider>
  );
}

/** a page's title opens it on the first of what is found there */
function FoundPages({ words, onOpen }: { words: readonly string[]; onOpen: (page: SettingsPageId, name: string | null) => void }) {
  const t = useT();
  return searchedPages(words, useSettingsHere(), t).map((page) => {
    const parent = settingsPage(page)!.parent;
    const label = settingsPage(page)!.label(t);
    // a page in front and its rarely used rest have one name: read out, the rest has More settings before it too
    const name = parent === undefined ? label : `${settingsPage(parent)!.label(t)} › ${label}`;
    return (
      <section key={page} className="settings-search-page" aria-label={name}>
        <button type="button" className="settings-search-page-title inline-flex self-start items-center gap-1 min-w-[var(--pointer-target)] min-h-[var(--pointer-target)] pointer-coarse:min-w-[var(--touch-target)] pointer-coarse:min-h-[var(--touch-target)] p-0 bg-transparent border-0 rounded-sm text-text-strong text-md font-semibold cursor-pointer [&_svg]:w-[var(--icon-size-md)] [&_svg]:h-[var(--icon-size-md)] [&_svg]:text-text-dim"
          data-search-page={page} aria-label={t("Open {page}", { page: name })} title={t("Open {page}", { page: name })}
          onClick={(event) => onOpen(page, firstFound(event.currentTarget.closest(".settings-search-page")))}>
          {parent !== undefined && <><span className="font-medium text-text-dim">{settingsPage(parent)!.label(t)}</span><ChevronRight aria-hidden="true" /></>}
          <span>{label}</span>
          {parent === undefined && <ChevronRight aria-hidden="true" />}
        </button>
        <Groups page={page} />
      </section>
    );
  });
}

/** the first setting or group shown in a page's results, by the name a link would give it */
export function firstFound(results: Element | null): string | null {
  const found = [...results?.querySelectorAll<HTMLElement>("[data-section][data-found], .settings-card > [data-setting], .settings-card > [data-found]") ?? []];
  for (const element of found) {
    const name = element.dataset["setting"] || element.dataset["section"] || element.closest<HTMLElement>("[data-section]")?.dataset["section"];
    if (name) return name;
  }
  return null;
}
