import { RENDERER_CHOICES } from "../lib/ghostty/rendererPick.ts";
import { HERDR_WINDOW_CHOICES, type HerdrWindowChoice } from "../lib/herdrWindow.ts";
import { useT } from "../lib/i18n.ts";
import { DOC_PANEL_QUERY } from "../lib/panelWidth.ts";
import { forgetPaneViews, terminalScrollbackBytes, useSettings } from "../lib/settings.ts";
import { TERMINAL_SCROLLBACK_MB_CHOICES, TERMINAL_WHEEL_SPEED_MAX, TERMINAL_WHEEL_SPEED_MIN } from "../lib/settings-sanitize.ts";
import { useMediaQuery } from "../lib/useMediaQuery.ts";
import { WEB_LINK_TARGETS } from "../lib/webPanel.ts";
import { Segmented, SettingsRow, SettingsSelect, Stepper, Toggle, useTouchPhone } from "./SettingsControls.tsx";
import { useSettingsFacts } from "./SettingsFacts.tsx";
import { PictureChoice, SidebarRowsPicture, StatusPicture } from "./SettingsPictures.tsx";

export function SidebarRowsRow() {
  const { settings, update } = useSettings();
  const t = useT();
  return (
    <SettingsRow label={t("Sidebar rows")} description={t("One line gives each workspace and each agent in the sidebar a single line with its name; Two lines add a second line: under a workspace's name, what its pane is on, and in the Agents list, under an agent's task, its workspace. The choice applies on every device.")} keywords={t("workspace project folder list")} wide reset={["sidebarRows"]}>
      <PictureChoice label={t("Sidebar rows")} value={settings.sidebarRows} onChange={(sidebarRows) => update({ sidebarRows })} pictures={[
        { value: "one", name: t("One line"), picture: <SidebarRowsPicture two={false} /> },
        { value: "two", name: t("Two lines"), picture: <SidebarRowsPicture two /> },
      ]} />
    </SettingsRow>
  );
}

const ORDERS = ["waiting", "workspace", "activity", "name", "state"] as const;
type Order = (typeof ORDERS)[number];

/** By state is this device's grouping (agentGroups), Name its sort (agentSort); the others are every browser's order (agentOrder), with both of those off. */
export function AgentsOrderRow() {
  const { settings, update } = useSettings();
  const t = useT();
  const names: Record<Order, string> = { waiting: t("Waiting first"), workspace: t("Workspaces"), activity: t("Activity"), name: t("Name"), state: t("By state") };
  const choose = (order: Order): void => update(order === "state" ? { agentGroups: true } : order === "name" ? { agentGroups: false, agentSort: { ...settings.agentSort, by: "name" } } : { agentOrder: order, agentGroups: false, agentSort: { ...settings.agentSort, by: "order" } });
  return (
    <SettingsRow label={t("Agents order")} description={t("The order of the Agents list. Waiting first puts the agents that need you on top and folds the ready ones; Workspaces keeps the workspaces' order; Activity puts an agent that needs you first, then the one that changed last; By state groups the agents by what they are doing.")} keywords={`${Object.values(names).join(" ")} ${t("reorder sort arrange")}`} htmlFor="settings-agents-order" reset={["agentOrder", "agentGroups", "agentSort"]}>
      <SettingsSelect id="settings-agents-order" value={settings.agentGroups ? "state" : settings.agentSort.by === "name" ? "name" : settings.agentOrder} onChange={(event) => choose(event.target.value as Order)}>
        {ORDERS.map((order) => <option key={order} value={order}>{names[order]}</option>)}
      </SettingsSelect>
    </SettingsRow>
  );
}

export function StatusIndicatorsRow() {
  const { settings, update } = useSettings();
  const t = useT();
  return (
    <SettingsRow label={t("Status indicators")} description={t("How an agent's state is marked in the sidebar and on tabs, on this device. In the sidebar, Classic leaves a ready agent unmarked, while Dots and Symbols mark every state, as herdr's own terminal app does.")} wide reset={["statusIndicators"]}>
      <PictureChoice label={t("Status indicators")} value={settings.statusIndicators} onChange={(statusIndicators) => update({ statusIndicators })} pictures={[
        { value: "classic", name: t("Classic"), picture: <StatusPicture indicators="classic" /> },
        { value: "dots", name: t("Dots"), picture: <StatusPicture indicators="dots" /> },
        { value: "symbols", name: t("Symbols"), picture: <StatusPicture indicators="symbols" /> },
      ]} />
    </SettingsRow>
  );
}

/** showThinking is every browser's, whether reasoning starts open (expandThinking) this device's */
export function ShowThinkingRow() {
  const { settings, update } = useSettings();
  const t = useT();
  return (
    <SettingsRow label={t("Show thinking")} description={t("The agent's reasoning in the chat: left out, folded to one line, or open. Hidden or shown applies on every device; folded or open is this device's own.")} keywords={t("reasoning thoughts")} wide reset={["showThinking", "expandThinking"]}>
      <Segmented label={t("Show thinking")} value={!settings.showThinking ? "hidden" : settings.expandThinking ? "expanded" : "folded"} onChange={(shown) => update(shown === "hidden" ? { showThinking: false } : { showThinking: true, expandThinking: shown === "expanded" })} options={[{ value: "hidden", label: t("Hidden") }, { value: "folded", label: t("Folded") }, { value: "expanded", label: t("Expanded") }] as const} />
    </SettingsRow>
  );
}

export function PanesOpenRow() {
  const { settings, update } = useSettings();
  const t = useT();
  return (
    <SettingsRow label={t("Panes open in")} description={t("Whether a pane first shows its chat or its terminal, on this device. Auto opens an agent pane in Chat on a touch screen and in Terminal otherwise; a shell pane always opens in Terminal. A pane you switch yourself stays as you left it; changing this choice puts every pane back on it.")} wide reset={["defaultView"]} resetAlso={{ changed: false, restore: forgetPaneViews }}>
      <Segmented label={t("Panes open in")} value={settings.defaultView} options={[{ value: "auto", label: t("Auto") }, { value: "chat", label: t("Chat") }, { value: "terminal", label: t("Terminal") }]} onChange={(defaultView) => {
        if (settings.defaultView === defaultView) return;
        forgetPaneViews();
        update({ defaultView });
      }} />
    </SettingsRow>
  );
}

export function CollapseWorkRow() {
  const { settings, update } = useSettings();
  const t = useT();
  const phone = useTouchPhone();
  return (
    <SettingsRow label={t("Collapse work")} description={t("Group commands, file reads and edits on this device. You can include progress updates. Replies stay visible.")} keywords={t("collapse fold messages steps tool output")} wide reset={["foldWork", "foldUpdates"]}>
      <Segmented label={t("Collapse work")} value={!settings.foldWork ? "off" : settings.foldUpdates ? "updates" : "commands"}
        onChange={(mode) => update(() => ({ foldWork: mode !== "off", foldUpdates: mode === "updates" }))}
        options={[
          { value: "off", label: t("Off") },
          { value: "commands", label: phone ? t("Commands") : t("Commands only"), name: t("Commands only") },
          { value: "updates", label: phone ? t("+ Updates") : t("Commands & updates"), name: t("Commands & updates") },
        ] as const} />
    </SettingsRow>
  );
}

export function WebLinksRow() {
  const { settings, update } = useSettings();
  const t = useT();
  const beside = useMediaQuery(DOC_PANEL_QUERY);
  return (
    <SettingsRow label={t("Web links")} description={t(beside ? "Where a web address opens when you click it; Shift-click opens it the other way. Only a page the pane's PC serves on its own localhost, such as a dev server, opens beside the pane: any other site opens in a new tab. The page is kept for its pane's tab until you close it." : "Where a web address opens when you press it; Shift-click opens it the other way. Only a page the pane's PC serves on its own localhost, such as a dev server, opens in the app: any other site opens in a new tab. The page is kept for its pane's tab until you close it.")} keywords={t("open links")} wide reset={["webLinks"]}>
      <Segmented label={t("Web links")} value={settings.webLinks} onChange={(webLinks) => update({ webLinks })} options={WEB_LINK_TARGETS.map((webLinks) => ({ value: webLinks, label: webLinks === "panel" ? t(beside ? "Beside the pane" : "In the app") : t("In a new tab") }))} />
    </SettingsRow>
  );
}

export function ReuseLinkTabRow() {
  const { settings, update } = useSettings();
  const t = useT();
  return (
    <SettingsRow label={t("Reuse tab for external links")} description={t("Links that open outside Ovis reuse one browser tab and do not open a new one each time.")} reset={["reuseExternalLinkTab"]}
      condition={<span className="settings-condition">{t("The site in that tab can see and navigate this Ovis tab.")}</span>}>
      <Toggle label={t("Reuse tab for external links")} checked={settings.reuseExternalLinkTab} onChange={(reuseExternalLinkTab) => update({ reuseExternalLinkTab })} />
    </SettingsRow>
  );
}

export function WheelSpeedRow() {
  const { settings, update } = useSettings();
  const t = useT();
  return (
    <SettingsRow label={t("Wheel scroll speed")} description={t("How far one turn of the mouse wheel scrolls a terminal pane on this device: 1× is the terminal's own step, and a higher number scrolls that many times as far.")} reset={["terminalWheelSpeed"]}>
      <Stepper label={t("Wheel scroll speed")} value={settings.terminalWheelSpeed} text={`${settings.terminalWheelSpeed}×`} min={TERMINAL_WHEEL_SPEED_MIN} max={TERMINAL_WHEEL_SPEED_MAX} decreaseLabel={t("Slower wheel scrolling")} increaseLabel={t("Faster wheel scrolling")} onChange={(terminalWheelSpeed) => update({ terminalWheelSpeed })} />
    </SettingsRow>
  );
}

export function ScrollbackRow() {
  const { settings, update } = useSettings();
  const t = useT();
  return (
    <SettingsRow label={t("Scrollback")} description={t("How much of a terminal's past output this device keeps to scroll back through. The PC keeps up to 10 MB for each terminal; this device keeps up to the size chosen here. A terminal opened after a change takes the new size.")} keywords={t("history lines output buffer")} htmlFor="terminal-scrollback" reset={["terminalScrollbackMb"]}>
      <SettingsSelect id="terminal-scrollback" value={String(terminalScrollbackBytes(settings) / 1_000_000)} onChange={(event) => update({ terminalScrollbackMb: Number(event.target.value) })}>
        {TERMINAL_SCROLLBACK_MB_CHOICES.map((mb) => <option key={mb} value={String(mb)}>{t("{n} MB", { n: mb })}</option>)}
      </SettingsSelect>
    </SettingsRow>
  );
}

export function RendererRow() {
  const { settings, update } = useSettings();
  const t = useT();
  return (
    <SettingsRow label={t("Terminal drawing")} description={t("What draws a terminal's text on this device. Auto draws on the GPU (WebGL2) on a computer with a real graphics chip, and with the page's own text on a phone, a tablet or a software GPU; if the GPU keeps failing, it goes back to the page's text until this tab is closed. A terminal opened after a change takes it.")} htmlFor="terminal-renderer" reset={["terminalRenderer"]}>
      <SettingsSelect id="terminal-renderer" value={settings.terminalRenderer} onChange={(event) => update({ terminalRenderer: RENDERER_CHOICES.find((choice) => choice === event.target.value) ?? "auto" })}>
        <option value="auto">{t("Auto")}</option><option value="webgl2">{t("GPU (WebGL2)")}</option><option value="dom">{t("Page text (DOM)")}</option>
      </SettingsSelect>
    </SettingsRow>
  );
}

export function TerminalImagesRow() {
  const { picturesByDefault = false } = useSettingsFacts();
  const { settings, update } = useSettings();
  const t = useT();
  return (
    <SettingsRow label={t("Show pictures in the terminal")} description={t("Draws the pictures a program prints in a terminal pane on this device, as imgcat or yazi do. They only arrive where this PC's terminals come from herdr-core, the Herdr app's core: herdr's TUI does not pass them on.")} reset={["terminalImages"]}>
      <Toggle label={t("Show pictures in the terminal")} checked={settings.terminalImages ?? picturesByDefault} onChange={(terminalImages) => update({ terminalImages })} />
    </SettingsRow>
  );
}

/** the three choices fold two settings (G-095) */
export function HerdrWindowRow() {
  const { settings, update } = useSettings();
  const t = useT();
  const chosen: HerdrWindowChoice = settings.followHerdrFocus ? "follow" : settings.releasePaneAway ? "alongside" : "separate";
  return (
    <SettingsRow label={t("herdr window")} description={t("For when you also use herdr's own window on this PC. Separate keeps a pane attached to Ovis, at its size here, when you leave Ovis; Use alongside gives a pane you are not using back to herdr after a short delay; Follow its focus does that and also shows in Ovis the pane you select in herdr.")} wide reset={["releasePaneAway", "followHerdrFocus"]} keywords={`${t("Use alongside herdr's own window")} ${t("Follow herdr's focus")}`}>
      <Segmented<HerdrWindowChoice> label={t("herdr window")} value={chosen} onChange={(choice) => {
        if (choice === chosen) return;
        const { releasePaneAway, followHerdrFocus } = HERDR_WINDOW_CHOICES[choice];
        update({ releasePaneAway, followHerdrFocus });
      }} options={[{ value: "separate", label: t("Separate") }, { value: "alongside", label: t("Use alongside") }, { value: "follow", label: t("Follow its focus") }]} />
    </SettingsRow>
  );
}
