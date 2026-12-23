import type { ComponentType } from "react";

import { currentSettingsPage } from "../lib/deepLink.ts";
import { canReuseExternalLinkTab, linkBrowsers } from "../lib/externalLink.ts";
import { FILE_OPEN_TARGETS } from "../lib/filePresentation.ts";
import type { Translate } from "../lib/i18n.ts";
import { settingChanged } from "../lib/settings.ts";
import { CHAT_WIDTHS, type Settings } from "../lib/settings-model.ts";
import { settingsPage, SETTINGS_PAGES, type SettingsPageId } from "../lib/settingsPages.ts";
import { AgentGroupNames } from "./AgentGroupNames.tsx";
import { AgentsSettings } from "./AgentsSettings.tsx";
import { FileTextSizeRow } from "./FileTextSizeRow.tsx";
import { GhosttyConfigImport } from "./GhosttyConfigImport.tsx";
import { KeyBarEditor } from "./KeyBarEditor.tsx";
import { KeyBarRow } from "./KeyBarSettings.tsx";
import { LinkBrowserRow } from "./LinkBrowserRow.tsx";
import { PredictiveEchoSetting } from "./PredictiveEchoSetting.tsx";
import { AboutPage, PluginsGroup, RuntimeFacts } from "./SettingsAboutPage.tsx";
import { ModelsPage, PermissionsPage } from "./SettingsAgentTopics.tsx";
import { AlertDoneRow, AlertInputRow, AlertKindRow, alertKindWords, AlertPcs, AlertsHereRow, AlertSoundRow, AlertTestRow, type AlertKind } from "./SettingsAlertRows.tsx";
import { SettingsGroup } from "./SettingsControls.tsx";
import { DevicesMore } from "./SettingsDevicesMore.tsx";
import { DevicesPage } from "./SettingsDevicesPage.tsx";
import { useSettingsFacts, type SettingsHere } from "./SettingsFacts.tsx";
import { ChatFontPage, fontName, fontWords, InterfaceFontPage, TerminalFontPage } from "./SettingsFontPage.tsx";
import { GitHubPage } from "./SettingsGitHubPage.tsx";
import { ChatSizeRow, ColorsPage, colorsName, InterfaceSizeRow, LanguageRow, MarkdownStyleRow, TerminalLineHeightRow, TerminalSizeRow, TextSample, ThemeRow, themeWords, WorkingStyleRow } from "./SettingsLookRows.tsx";
import { AgentsOrderRow, CollapseWorkRow, HerdrWindowRow, PanesOpenRow, RendererRow, ReuseLinkTabRow, ScrollbackRow, ShowThinkingRow, SidebarRowsRow, StatusIndicatorsRow, TerminalImagesRow, WebLinksRow, WheelSpeedRow } from "./SettingsPaneRows.tsx";
import { choice, opens, toggle, type SettingsEntry } from "./SettingsRows.tsx";
import { ShortcutsPage } from "./SettingsShortcutsPage.tsx";
import { ComposerButtonsRow, EnterRow, QuickReplyList, SecretFieldRow, TerminalInputRow } from "./SettingsTypingRows.tsx";
import { PlanLimitsRow, StatusLineRow, UsageAccounts, UsageSourceRow } from "./SettingsUsageRows.tsx";
import { ThemeFiles } from "./ThemeFiles.tsx";

export interface SettingsSection {
  /** its name in a link: `?settings=<page>&section=<id>` */
  id: string;
  title?: (t: Translate) => string;
  rows: readonly SettingsEntry[];
  /** draws the section's own rows, which `rows` then only names and counts */
  Body?: ComponentType;
  /** the other groups the Body draws, by the names links know them by */
  also?: readonly string[];
}

type Name = (t: Translate) => string;
type When = (here: SettingsHere) => boolean;

/** one setting with a row of its own */
const row = (id: string, keys: readonly (keyof Settings)[], name: Name, Row: ComponentType, more: { when?: When; changed?: When; rare?: boolean } = {}): SettingsEntry => ({ id, keys, name, Row, ...more });
/** a setting its section's Body draws */
const drawn = (id: string, keys: readonly (keyof Settings)[], name: Name, more: { when?: When; changed?: When } = {}): SettingsEntry => row(id, keys, name, () => null, more);

const touch: When = (here) => here.touch;
const pointer: When = (here) => !here.touch;
const notPhone: When = (here) => !here.phone;
const usageShown: When = (here) => here.settings.showUsage;
/** the sidebar has one list already with the Agents list hidden */
const oneList: When = ({ settings }) => settings.sidebarAgentTree && settings.sidebarHideAgentsList;

const editKeyBar = (when: When): SettingsEntry => opens("key-bar", { when, name: (t) => t("Edit key bar"), others: (t) => t("terminal key bar keyboard clipboard") });
const keyBar = (when: When): SettingsEntry => row("keyBarItems", ["keyBarItems"], (t) => t("Key bar"), KeyBarRow, { when });
const alertKind = (kind: AlertKind, changed: When): SettingsEntry => row(kind, [], (t) => alertKindWords(kind, t)[0], () => <AlertKindRow kind={kind} />, { changed });

function Sample() {
  return <SettingsGroup section="text-sample"><TextSample /></SettingsGroup>;
}

/** the longer pages, each given what it needs of what the app told Settings */
function Agents({ view }: { view: "agents" | "accounts" | "more" }) {
  const { watching, onUsageLogin, onOpenPane, onClose } = useSettingsFacts();
  return <AgentsSettings view={view} watching={watching} onLocalLogin={onUsageLogin} onOpenPane={onOpenPane} onOpenGuide={onClose} />;
}

function Devices() {
  const { opensAll, withdrawn, auth, security, actions, onClose, machines, pcSettings } = useSettingsFacts();
  return <DevicesPage opensAll={opensAll} withdrawn={withdrawn} auth={auth} security={security} onRevokedAll={actions.refresh} connectPc={actions.connectPc} onHome={onClose} machines={machines} pcSettings={pcSettings} />;
}

function DevicesBehind() {
  const { auth, security, actions, machines } = useSettingsFacts();
  return <DevicesMore auth={auth} security={security} onSignOut={actions.lock} onRevokedAll={actions.refresh} machines={machines} />;
}

function About() {
  const { updates, herdrVersion, herdrRuntime = null, herdrRuntimeFacts = null } = useSettingsFacts();
  return <AboutPage updates={updates} herdrVersion={herdrVersion} herdrRuntime={herdrRuntime} herdrRuntimeFacts={herdrRuntimeFacts} />;
}

function Runtime() {
  const { herdrVersion, herdrRuntime = null, herdrCore = null, herdrRuntimeFacts = null, bootId = null, onServerRestarted, onOpenPane, herdrRestoreScreen = false } = useSettingsFacts();
  return <RuntimeFacts version={herdrVersion} runtime={herdrRuntime} core={herdrCore} facts={herdrRuntimeFacts} bootId={bootId} onServerRestarted={onServerRestarted} onOpenPane={onOpenPane} restoreScreen={herdrRestoreScreen} />;
}

function GitHub() {
  const { machines, watching, onOpenPane } = useSettingsFacts();
  return <GitHubPage machines={machines} watching={watching} onOpenPane={onOpenPane} />;
}

function GhosttyImport() {
  const { picturesByDefault = false, herdrRuntime, machines } = useSettingsFacts();
  return <GhosttyConfigImport keepsHistory={picturesByDefault || herdrRuntime === "herdr-core" || machines.some((machine) => machine.runtime === "herdr-core")} />;
}

/**
 * Every setting of Ovis, each in one line on the page it is set on: Settings draws its pages from this, finds a setting
 * by it, counts what was changed and lands a link. A setting goes by taking its line out, moves by moving it.
 *
 * In front stands what one install in twenty has changed, and what a person needs when something is wrong (sign-in,
 * devices, alerts, updates); everything else is a topic of More settings.
 */
export const SETTINGS: Readonly<Record<SettingsPageId, readonly SettingsSection[]>> = {
  appearance: [{ id: "theme", rows: [
    row("mode", ["theme"], (t) => t("Theme"), ThemeRow),
    opens("colors", { state: colorsName, others: themeWords }),
    opens("text"),
    row("language", ["language"], (t) => t("Language"), LanguageRow),
  ] }],
  colors: [{ id: "colors", Body: ColorsPage, also: ["dark-theme", "light-theme"], rows: [
    drawn("darkTheme", ["darkTheme"], (t) => t("Dark theme")),
    drawn("lightTheme", ["lightTheme"], (t) => t("Light theme")),
  ] }],
  text: [
    { id: "text-sample", Body: Sample, rows: [] },
    { id: "typography", rows: [
      row("uiFontSize", ["uiFontSize"], (t) => t("Interface font size"), InterfaceSizeRow),
      row("chatFontSize", ["chatFontSize"], (t) => t("Chat font size"), ChatSizeRow),
      row("terminalFontSize", ["terminalFontSize"], (t) => t("Terminal font size"), TerminalSizeRow),
      opens("font-interface", { state: ({ settings }, t) => fontName("interface", settings, t), others: (t) => fontWords("interface", t) }),
      opens("font-terminal", { state: ({ settings }, t) => fontName("terminal", settings, t), others: (t) => fontWords("terminal", t) }),
      choice("density", (t) => [t("Density"), t("On this device, Compact makes text one step smaller and rows shorter, so more fits on the screen. Comfortable is the roomier default.")],
        (t) => [{ value: "comfortable", label: t("Comfortable") }, { value: "compact", label: t("Compact") }]),
    ] },
  ],
  "font-interface": [{ id: "fonts", Body: InterfaceFontPage, rows: [drawn("uiFontFamily", ["uiFontFamily"], (t) => t("Interface font"))] }],
  "font-terminal": [{ id: "fonts", Body: TerminalFontPage, rows: [drawn("terminalFontFamily", ["terminalFontFamily"], (t) => t("Terminal font"))] }],

  typing: [{ id: "composer", rows: [
    row("terminalInputMode", ["terminalInputMode"], (t) => t("Terminal input mode"), TerminalInputRow),
    keyBar(touch),
    editKeyBar(touch),
    row("enterSends", ["enterSends"], (t) => t("Enter key"), EnterRow),
    opens("quick-replies", { state: ({ settings }, t) => t(settings.showQuickReplies ? "On|state" : "Off|state") }),
  ] }],
  "key-bar": [{ id: "key-bar", Body: KeyBarEditor, rows: [drawn("keys", ["keyBarItems"], (t) => t("Key bar"))] }],
  "quick-replies": [{ id: "quick-replies", rows: [
    toggle("showQuickReplies", (t) => [t("Show above the message box|quick replies switch"), t("Shows the replies listed here as one-tap buttons above the message box, on every device. A tap sends the reply as if you typed it: it waits its turn while the agent works, and answers a question the agent is asking."), `${t("Show above the message box")} ${t("canned snippets phrases")}`]),
    row("quickReplies", ["quickReplies"], (t) => t("Quick replies"), QuickReplyList),
  ] }],

  sidebar: [{ id: "sidebar", rows: [
    row("sidebarRows", ["sidebarRows"], (t) => t("Sidebar rows"), SidebarRowsRow),
    row("agentOrder", ["agentOrder", "agentGroups", "agentSort"], (t) => t("Agents order"), AgentsOrderRow),
    choice("agentGroupSort", (t) => [t("Within a state"), t("The order inside each state's group: the longest wait first, the latest change first, or by name.")],
      (t) => [{ value: "wait", label: t("Longest wait") }, { value: "recent", label: t("Recent") }, { value: "name", label: t("Name") }], ({ settings }) => settings.agentGroups),
    row("statusIndicators", ["statusIndicators"], (t) => t("Status indicators"), StatusIndicatorsRow),
  ] }],

  chat: [{ id: "conversation", rows: [
    row("showThinking", ["showThinking", "expandThinking"], (t) => t("Show thinking"), ShowThinkingRow),
    row("defaultView", ["defaultView"], (t) => t("Panes open in"), PanesOpenRow),
  ] }],

  usage: [
    { id: "plan-limits", rows: [
      row("showUsage", ["showUsage", "usageCount"], (t) => t("Plan limits"), PlanLimitsRow),
      choice("usageGlance", (t) => [t("Limit shown"), t("Which limit the meter shows first: the week's or the 5-hour session's. An account without that limit shows the one closest to running out.")],
        (t) => [{ value: "week", label: t("Weekly") }, { value: "session", label: t("Session") }], usageShown),
    ] },
    { id: "usage-accounts", Body: UsageAccounts, rows: [] },
    { id: "other-accounts", Body: () => <Agents view="accounts" />, also: ["usage-connection"], rows: [drawn("accounts", [], (t) => t("Other accounts"))] },
  ],

  alerts: [{ id: "alerts", rows: [
    row("push", ["alertsOn"], (t) => t("Alerts on this device"), AlertsHereRow),
    row("alertInput", ["alertInput"], (t) => t("An agent needs you"), AlertInputRow),
    row("alertDone", ["alertDone"], (t) => t("An agent finishes"), AlertDoneRow),
    row("alertSound", ["alertSound"], (t) => t("Play sounds"), AlertSoundRow),
    row("alertTest", [], (t) => t("Test notification"), AlertTestRow),
  ] }],

  agents: [{ id: "agents-installed", Body: () => <Agents view="agents" />, also: ["guide", "install"], rows: [
    drawn("agent-accounts", ["usageOrder", "usageHidden"], (t) => t("Accounts")),
    drawn("install-agent", [], (t) => t("Setup guide")),
  ] }],

  environments: [{ id: "devices", Body: Devices, also: ["account", "connect", "pcs", "connect-others"], rows: [
    drawn("account", [], (t) => t("Account")),
    drawn("connection", [], (t) => t("Add a connection")),
  ] }],

  about: [{ id: "updates", Body: About, also: ["preview-app-update", "herdr-update", "telemetry", "about"], rows: [
    drawn("update", [], (t) => t("Updates")),
    drawn("telemetry", [], (t) => t("Send anonymous usage counts")),
  ] }],

  more: [],

  "more-appearance": [
    { id: "look", rows: [
      row("workingStyle", ["workingStyle"], (t) => t("Working indicator"), WorkingStyleRow),
      choice("agentMarks", (t) => [t("Agent logos"), t("Color draws each agent's logo in its brand colors; Mono draws them without color. The choice applies on every device.")],
        (t) => [{ value: "color", label: t("Color") }, { value: "mono", label: t("Mono") }]),
      choice("phoneTabs", (t) => [t("Tabs on a phone"), t("On this device, where a phone shows the open workspace's tabs. Under the header: a row of their own shows two or three tabs at once and takes a little height from the pane. In the header: the tabs take the title's place, so the pane keeps its height, but about one tab shows at a time; swipe the row, or tap the arrow beside it to list them all."), t("tab row tab bar tabs header phone mobile")],
        (t) => [{ value: "row", label: t("Under the header") }, { value: "header", label: t("In the header") }], (here) => here.phone),
      row("customThemes", ["customThemes"], (t) => t("Theme file"), ThemeFiles),
    ] },
    { id: "typography-more", title: (t) => t("Text"), rows: [
      opens("font-chat", { state: ({ settings }, t) => fontName("chat", settings, t), others: (t) => fontWords("chat", t) }),
      row("fileFontSize", ["fileFontSize"], (t) => t("File text size"), FileTextSizeRow),
      row("terminalLineHeight", ["terminalLineHeight"], (t) => t("Terminal line height"), TerminalLineHeightRow),
    ] },
    { id: "markdown", rows: [row("markdownStyle", ["markdownStyle"], (t) => t("Chat Markdown"), MarkdownStyleRow)] },
  ],
  "font-chat": [{ id: "fonts", Body: ChatFontPage, rows: [drawn("chatFontFamily", ["chatFontFamily"], (t) => t("Chat font"))] }],

  "more-typing": [
    { id: "composer-more", rows: [
      row("composerButtons", ["composerPasteSend", "composerArtifacts", "suggestionChip"], (t) => t("Composer buttons"), ComposerButtonsRow),
      toggle("composerAttachLongPaste", (t) => [t("Attach long pastes"), t("On this device, paste 1,500 or more characters or 25 or more lines as a text file. Paste as text puts it back in the message box.")]),
      toggle("autoSendQueued", (t) => [t("Send queued messages automatically"), t("On every device, follow-ups go to the agent's own queue when available. Otherwise, Ovis waits for the turn to end and can still send after you disconnect. Turn this off to wait for Send now.")]),
      row("terminalSecretField", ["terminalSecretField"], (t) => t("Password field"), SecretFieldRow),
    ] },
    { id: "key-bar-more", title: (t) => t("On a touch screen"), rows: [
      keyBar(pointer),
      editKeyBar(pointer),
      toggle("terminalKeyboardOnRequest", (t) => [t("Don't open the keyboard when tapping the terminal"), t("On this device, a tap on the terminal no longer brings up the keyboard; the key bar's keyboard key shows and hides it."), t("Keyboard only from the key bar")], touch),
      toggle("terminalFoldKeyBar", (t) => [t("Hide the key bar in the input line"), t("On this device, with Input line chosen, the key bar stays folded under the line until its Terminal keys button opens it."), t("Fold the key bar")], touch),
      toggle("terminalAttachButton", (t) => [t("Attach files button"), t("Adds a button that picks files on this device, uploads them to the PC and puts their paths in the terminal. It sits in the input line, or in the key bar while you type directly."), t("upload")], touch),
      toggle("chatKeyRow", (t) => [t("Keys over the keyboard in Chat"), t("While you type in Chat, a row of Esc, Tab, arrows and Enter sits over the keyboard, to pick from an agent's menu or stop it without going to the terminal.")], touch),
      toggle("terminalDoubleTapPaste", (t) => [t("Double-tap the terminal to paste"), t("Two quick taps anywhere on the terminal paste, like the key bar's Paste key.")], touch),
      // iOS has no vibration for a web page: the row is offered where it can work
      toggle("keyBarHaptics", (t) => [t("Vibrate on key press"), t("A short buzz on each key bar key."), t("haptic buzz vibration")], (here) => here.touch && typeof navigator.vibrate === "function"),
    ] },
  ],

  shortcuts: [{ id: "shortcuts", Body: ShortcutsPage, also: ["herdr-keys"], rows: [
    drawn("shortcutOverrides", ["shortcutOverrides"], (t) => t("Shortcuts"), { when: notPhone }),
    drawn("herdrPrefixKeys", ["herdrPrefixKeys"], (t) => t("Use herdr's prefix keys"), { when: notPhone }),
  ] }],

  "more-sidebar": [{ id: "sidebar-more", rows: [
    toggle("autoTabNames", (t) => [t("Name tabs from the first message"), t("On every device, a tab that has only a number shows the first few words of the first message sent in it. A name you gave a tab is never replaced.")]),
    toggle("sidebarFilter", (t) => [t("Sidebar filter"), t("Keeps a Filter field above the sidebar's lists on this device, to narrow the workspaces and agents by name. When off, Filter workspaces and agents in the command palette still opens it while you use it.")]),
    toggle("sidebarPeek", (t) => [t("Show the sidebar on hover"), t("On this device, while the sidebar is hidden, resting the mouse on its button shows it over the pane until the mouse leaves. A click on the button keeps it open.")], notPhone),
    toggle("sidebarBackgroundWorkspaces", (t) => [t("Background workspaces apart"), t("On this device, workspaces a tool marked as background (role=background in herdr) move below the others, under a folded heading. The one you have open and any whose agent is asking you something stay in sight.")]),
    toggle("sidebarContext", (t) => [t("Context left on agent rows"), t("On this device, each agent's row shows how much of its context is left, as the ring in the message box does. It turns red at 20% or less, and shows only for agents whose context size is known.")]),
    toggle("sidebarAgentTree", (t) => [t("Agents under workspaces"), t("On this device, the PCs list shows each workspace's agents under it.")]),
    toggle("sidebarHideAgentsList", (t) => [t("Hide the Agents list")], ({ settings }) => settings.sidebarAgentTree),
    toggle("sidebarListSwitch", (t) => [t("List switch atop the sidebar"), t("On this device, a row at the top of the sidebar shows All, only Workspaces or only Agents.")], (here) => !oneList(here)),
    toggle("foldHelpers", (t) => [t("Fold helpers under their agent"), t("On this device, an agent's helpers fold into one line under it in the Agents list, with their count. A helper that needs you and the one you selected stay in sight.")]),
  ] }],

  "more-chat": [{ id: "conversation-more", rows: [
    choice("chatWidth", (t) => [t("Chat width"), t("How wide the conversation and the message box may run on a large screen. A pane narrower than that is not affected."), t("chat layout")],
      (t) => CHAT_WIDTHS.map((width) => ({ value: width, label: t(width === "narrow" ? "Narrow" : width === "wide" ? "Wide" : width === "full" ? "Full" : "Default") })), notPhone),
    row("foldWork", ["foldWork", "foldUpdates"], (t) => t("Collapse work"), CollapseWorkRow),
    toggle("showDelegatedTasks", (t) => [t("Show delegated tasks"), t("Tasks this agent hands to other panes, or gets from them, above the message box.")]),
  ] }],

  files: [{ id: "file-viewer", rows: [
    choice("fileOpen", (t) => [t("Open files"), t("Where a file opens when you press its name in the chat, the terminal or Files. Beside the pane keeps each file you open, pictures, PDFs and videos too, as a tab next to its pane until you close it. Changes opened from Files go there too, and the Files button at the top right opens the lists of files, changes and the pull request there. A folder opens in a popup.")],
      (t) => FILE_OPEN_TARGETS.map((target) => ({ value: target, label: target === "split" ? t("Beside the pane") : t("In a popup") })), (here) => here.filePanel),
    row("webLinks", ["webLinks"], (t) => t("Web links"), WebLinksRow),
    row("linkBrowser", [], (t) => t("Browser for links"), LinkBrowserRow, { when: () => linkBrowsers() !== null }),
    toggle("wrapCode", (t) => [t("Wrap long lines"), t("On this device, a long line in the file viewer and in diffs continues on the next line. When off, it runs past the edge and scrolls sideways."), t("code blocks")]),
    toggle("editTextFiles", (t) => [t("Edit text files"), t("Adds Edit to the file viewer for a text file in the pane's folder. Saving asks first, and refuses if the file changed after you opened it."), t("editor edit save")]),
    toggle("reopenFileOnReturn", (t) => [t("Reopen files on return"), t("A file left open in a popup when you switch to another tab shows again when you come back to that tab. When off, the tab comes back without it. A file beside its pane always stays with its tab.")]),
    row("reuseExternalLinkTab", ["reuseExternalLinkTab"], (t) => t("Reuse tab for external links"), ReuseLinkTabRow, { when: canReuseExternalLinkTab }),
  ] }],

  terminal: [
    { id: "terminal", rows: [
      choice("terminalDisplayMode", (t) => [t("Terminal display mode"), t("How a terminal pane fits this screen: Fit to screen resizes the terminal to this screen's width, Wrap to screen keeps the PC's width and wraps long lines to fit, and Original width keeps the PC's width to pan sideways.")],
        (t) => [{ value: "fit", label: t("Fit to screen") }, { value: "wrap", label: t("Wrap to screen|short") }, { value: "original", label: t("Original width|short") }]),
      row("terminalWheelSpeed", ["terminalWheelSpeed"], (t) => t("Wheel scroll speed"), WheelSpeedRow, { when: notPhone }),
      // herdr's TUI keeps a pane's history itself: the browser keeps one only for herdr-core's panes
      row("terminalScrollbackMb", ["terminalScrollbackMb"], (t) => t("Scrollback"), ScrollbackRow, { when: (here) => here.core }),
      row("predictiveEcho", ["predictiveEcho", "predictiveEchoUnderline"], (t) => t("Predictive echo (experimental)"), PredictiveEchoSetting),
      row("terminalRenderer", ["terminalRenderer"], (t) => t("Terminal drawing"), RendererRow),
      toggle("paneClipboard", (t) => [t("Clipboard from a pane"), t("Lets a program in a pane put text on this device's clipboard, which is how vim, tmux and Claude Code copy; when off, such a copy does not arrive. Any program in a pane can use it, so turn it off before running something you do not trust.")]),
      row("terminalImages", ["terminalImages"], (t) => t("Show pictures in the terminal"), TerminalImagesRow, { when: (here) => here.core }),
      row("herdrWindow", ["releasePaneAway", "followHerdrFocus"], (t) => t("herdr window"), HerdrWindowRow, { when: (here) => here.herdrWindow }),
    ] },
    { id: "runtime", Body: Runtime, rows: [drawn("restoreLostScreen", ["restoreLostScreen"], (t) => t("Terminal runtime"))] },
    { id: "plugins", Body: PluginsGroup, rows: [drawn("herdr-plugins", [], (t) => t("herdr plugins"))] },
    { id: "ghostty", rows: [row("ghosttyConfig", [], (t) => t("Ghostty config"), GhosttyImport)] },
  ],

  "more-alerts": [
    { id: "alerts-more", rows: [
      alertKind("permission", ({ filters, settings }) => filters.permission !== undefined && filters.permission !== settings.alertInput),
      alertKind("error", ({ filters }) => filters.error === false),
      alertKind("workers", ({ filters }) => filters.workers === true),
    ] },
    { id: "alert-pcs", Body: AlertPcs, rows: [drawn("pcs", [], (t) => t("Alerts from"), { when: (here) => here.pcs > 1, changed: ({ filters }) => filters.pcsOff.length > 0 })] },
  ],

  "more-usage": [{ id: "usage-more", rows: [
    row("usageSource", ["usageSource"], (t) => t("Read usage from"), UsageSourceRow, { when: (here) => usageShown(here) && here.pcs > 1 }),
    choice("usageSort", (t) => [t("Sort accounts"), t("Groups accounts by provider and orders each provider's accounts by saved order, most remaining, or most used.")],
      (t) => [{ value: "manual", label: t("Saved order") }, { value: "remaining", label: t("Most left") }, { value: "used", label: t("Most used") }], usageShown),
    row("statusLine", [], (t) => t("Read Claude's limits from its status line"), StatusLineRow, { when: usageShown, rare: true }),
  ] }],

  "more-agents": [
    { id: "agent-permissions", Body: () => <PermissionsPage watching={useSettingsFacts().watching} />, also: ["skip-all"], rows: [drawn("permissions", ["claudeLaunchMode", "codexLaunchMode", "agentPermissions", "piApprovals"], (t) => t("Permissions"))] },
    { id: "agent-models", Body: () => <ModelsPage watching={useSettingsFacts().watching} />, rows: [drawn("models", ["claudeLaunchModel", "claudeLaunchEffort", "codexLaunchModel", "codexLaunchEffort", "agentModels"], (t) => t("Models"))] },
    { id: "integrations", Body: () => <Agents view="more" />, also: ["agent-skills", "integrations-missing"], rows: [drawn("skills", [], (t) => t("Agent skills"))] },
  ],

  "more-environments": [
    { id: "devices-more", Body: DevicesBehind, also: ["sidebar-pcs", "remote-more", "this-app", "phone-more", "relay", "relay-usage"], rows: [
      drawn("sidebarPcs", [], (t) => t("Show in sidebar"), { when: (here) => here.pcs > 1 }),
      drawn("pcLoad", ["pcLoad"], (t) => t("PC load in the status bar")),
      drawn("keepScreenOn", ["keepScreenOn"], (t) => t("Keep screen on")),
      drawn("relay", [], (t) => t("Ovis relay")),
    ] },
    { id: "github", Body: GitHub, also: ["github-accounts"], rows: [drawn("showPullRequests", ["showPullRequests"], (t) => t("GitHub"))] },
  ],

  experimental: [
    { id: "experimental", rows: [
      toggle("agentNamedGroups", (t) => [t("Named agent groups"), t("Splits the Agents list into groups you name, such as Agents, Replies or Tasks, on every device. New workspace and New tab let you pick a group, and an agent's menu moves it to another.")]),
      row("agentGroupNames", ["agentGroupNames"], (t) => t("Group name"), AgentGroupNames, { when: ({ settings }) => settings.agentNamedGroups }),
      toggle("agentLocks", (t) => [t("Lock pinned agents"), t("Adds Lock agent to a pinned agent's menu. Ovis then offers no way to close a locked agent's pane, tab or workspace, on any device; herdr itself or a script can still close it.")]),
      toggle("collie", (t) => [t("Collie"), t("On this device, adds Call the Collie to a project's menu: one agent of the project that hands the work to other agents and asks you only what you must decide. Its tab stands first and opens in Chat.")]),
      toggle("codexDrag", (t) => [t("Codex panes: let Codex select and scroll"), t("On this device, a drag in a Codex pane goes to Codex, which selects through its whole history and scrolls while the drag is held past the edge. On herdr's TUI, Codex's own copy does not reach this device's clipboard; Shift+drag (Option+drag on a Mac) still selects and copies in Ovis.")]),
    ] },
    { id: "experimental-agents", title: (t) => t("Agents"), rows: [
      toggle("composerBtw", (t) => [t("OMP: side conversations chip"), t("On this device, adds a chip to an OMP pane's message box that lists the side conversations its session saved with /btw.")]),
      toggle("opencodeParentEnds", (t) => [t("OpenCode: subagent ends from their session"), t("On every device, an OpenCode subagent counts as running until the session that started it is told it has ended, not just until it goes idle. When off, the subagent's own state decides.")]),
      toggle("ompHeldFiles", (t) => [t("OMP on macOS herdr-core: chat from the session it holds open"), t("On a Mac running herdr-core, the Herdr app's core, an OMP pane's chat is read from the session file its omp has open, so omp -c and resumed sessions show their chat. When off, such a pane shows the terminal instead.")]),
    ] },
  ],
};

/** the topic of More settings that holds the rest of a page in front */
export const MORE_OF: Readonly<Partial<Record<SettingsPageId, SettingsPageId>>> = {
  appearance: "more-appearance", colors: "more-appearance", text: "more-appearance", typing: "more-typing", sidebar: "more-sidebar", chat: "more-chat",
  usage: "more-usage", alerts: "more-alerts", agents: "more-agents", environments: "more-environments",
};

/** the lines of a page that this device has something to do with */
export function rowsHere(page: SettingsPageId, here: SettingsHere): SettingsEntry[] {
  return SETTINGS[page].flatMap(({ rows }) => rows).filter((entry) => entry.when?.(here) ?? true);
}

/** how many lines of a page, and of the pages it opens, are not as Ovis comes */
export function changedCount(page: SettingsPageId, here: SettingsHere): number {
  const own = rowsHere(page, here).filter((entry) => entry.changed?.(here) === true || entry.keys.some((key) => settingChanged(here.settings, key))).length;
  return SETTINGS_PAGES.filter(({ parent }) => parent === page).reduce((sum, { id }) => sum + changedCount(id, here), own);
}

/** groups that were renamed, or whose rows another group took: links written for them still land */
const MOVED: Readonly<Record<string, string>> = {
  "agent-claude": "agent-models", "agent-codex": "agent-models", phone: "devices", remote: "devices", "chat-more": "conversation-more", links: "file-viewer",
  "file-viewer-more": "file-viewer", "terminal-more": "terminal", interface: "language",
};

/** Where a link or a request lands: the page that holds the group or the row it names, whatever page held it when the link was made. */
export function settingsPlace(page: string | null, section: string | null = null): { page: SettingsPageId | null; section: string | null } {
  const asked = settingsPage(currentSettingsPage(page))?.id ?? null;
  if (section === null) return { page: asked, section };
  const name = MOVED[section] ?? section;
  const group = (id: SettingsPageId): boolean => SETTINGS[id].some((each) => each.id === name || each.also?.includes(name) === true);
  const line = (id: SettingsPageId): boolean => SETTINGS[id].some(({ rows }) => rows.some((entry) => entry.id === name));
  if (asked !== null && (group(asked) || line(asked))) return { page: asked, section: name };
  const held = SETTINGS_PAGES.find(({ id }) => group(id)) ?? SETTINGS_PAGES.find(({ id }) => line(id));
  return { page: held?.id ?? asked, section: name };
}
