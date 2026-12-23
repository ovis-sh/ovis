import { useRef } from "react";
import { flushSync } from "react-dom";
import { ClipboardPaste, Layers, Plus, Sparkles, X } from "lucide-react";

import { useT } from "../lib/i18n.ts";
import { enterSendsOn, secretFieldOn, useSettings } from "../lib/settings.ts";
import { DEFAULT_SETTINGS } from "../lib/settings-model.ts";
import { QUICK_REPLIES_MAX, QUICK_REPLY_MAX_CHARS } from "../lib/settings-sanitize.ts";
import { useMediaQuery } from "../lib/useMediaQuery.ts";
import { ChipToggles, Segmented, SettingsRow, Toggle } from "./SettingsControls.tsx";
import { PictureChoice, TypingPicture } from "./SettingsPictures.tsx";

export function TerminalInputRow() {
  const { settings, update } = useSettings();
  const t = useT();
  return (
    <SettingsRow label={t("Terminal input mode")} description={t("How you type into a terminal pane on this device: Direct typing sends each key straight to the terminal, and Input line puts a text box under it, where a line is written first and then sent.")} wide reset={["terminalInputMode"]}>
      {/* "auto", the stored default, types straight into the grid on every device: it reads as Direct typing */}
      <PictureChoice label={t("Terminal input mode")} value={settings.terminalInputMode === "line" ? "line" : "direct"} onChange={(terminalInputMode) => update({ terminalInputMode })} pictures={[
        { value: "direct", name: t("Direct typing"), picture: <TypingPicture line={false} /> },
        { value: "line", name: t("Input line"), picture: <TypingPicture line /> },
      ]} />
    </SettingsRow>
  );
}

export function EnterRow() {
  const { settings, update } = useSettings();
  const t = useT();
  const touch = useMediaQuery("(pointer: coarse)");
  return (
    <SettingsRow label={t("Enter key")} keywords={`${t("Enter sends")} ${t("Return inserts a new line")} ${t("return key send newline")}`} wide reset={["enterSends"]}
      description={touch ? t("What Enter does in the message box on this device. With New line, the Send button sends.") : t("What Enter does in the message box on this device. With Sends, Shift+Enter starts a new line; with New line, Ctrl+Enter (⌘+Enter on a Mac) sends.")}>
      <Segmented label={t("Enter key")} value={enterSendsOn(settings, touch) ? "send" : "line"} onChange={(does) => update({ enterSends: does === "send" })} options={[{ value: "send", label: t("Sends") }, { value: "line", label: t("New line") }]} />
    </SettingsRow>
  );
}

/** the message box's optional buttons, each off by default; the suggestion chip is drawn on a touch screen only (Composer.tsx) */
export function ComposerButtonsRow() {
  const { settings, update } = useSettings();
  const t = useT();
  const touch = useMediaQuery("(pointer: coarse)");
  return (
    <SettingsRow label={t("Composer buttons")} description={touch
      ? t("Optional buttons for the message box, each off until you turn it on. Paste and send sends the text copied on this device as a message; Artifacts lists the pages a Claude Code session published; Suggestion offers the prompt the agent suggests next.")
      : t("Optional buttons for the message box, each off until you turn it on. Paste and send sends the text copied on this device as a message; Artifacts lists the pages a Claude Code session published.")} wide reset={touch ? ["composerPasteSend", "composerArtifacts", "suggestionChip"] : ["composerPasteSend", "composerArtifacts"]}
      keywords={[t("Paste and send button"), t("A button in the empty message box sends the text copied on this device as a message."), t("Artifacts chip"), t("A chip in a Claude Code pane's message box lists the pages its session published with the Artifact tool."), ...(touch ? [t("Suggestion chip"), t("A chip above the message box puts the prompt the agent suggests next (Claude Code or omp) into the box. With a keyboard, Tab does it.")] : [])].join(" ")}>
      <ChipToggles label={t("Composer buttons")} chips={[
        { icon: ClipboardPaste, label: t("Paste and send"), on: settings.composerPasteSend, onChange: (composerPasteSend) => update({ composerPasteSend }) },
        { icon: Layers, label: t("Artifacts (Claude Code)"), on: settings.composerArtifacts, onChange: (composerArtifacts) => update({ composerArtifacts }) },
        ...(touch ? [{ icon: Sparkles, label: t("Suggestion"), on: settings.suggestionChip, onChange: (suggestionChip: boolean) => update({ suggestionChip }) }] : []),
      ]} />
    </SettingsRow>
  );
}

export function SecretFieldRow() {
  const { settings, update } = useSettings();
  const t = useT();
  const touch = useMediaQuery("(pointer: coarse)");
  return (
    <SettingsRow label={t("Password field")} description={t("When a terminal asks for a password, type it in a masked field instead of the terminal, so a phone keyboard does not learn it. On by default on a touch screen; Input line always uses it.")} reset={["terminalSecretField"]}>
      <Toggle label={t("Password field")} checked={secretFieldOn(settings, touch)} onChange={(terminalSecretField) => update({ terminalSecretField })} />
    </SettingsRow>
  );
}

/** the replies themselves: the terminal's key bar offers them too, whether or not they stand above the message box */
export function QuickReplyList() {
  const { settings, update } = useSettings();
  const t = useT();
  const list = useRef<HTMLOListElement>(null);
  return (
    <div className="settings-item">
      <ol ref={list} className="quick-replies-list">
        {settings.quickReplies.map((reply, index) => (
          <li key={index}>
            <input
              className="input"
              value={reply}
              maxLength={QUICK_REPLY_MAX_CHARS}
              aria-label={t("Quick reply {number}", { number: index + 1 })}
              spellCheck={false}
              autoCapitalize="off"
              autoCorrect="off"
              onChange={(event) => update({ quickReplies: settings.quickReplies.map((current, at) => at === index ? event.target.value : current) })}
            />
            <button type="button" className="icon-button" aria-label={t("Remove quick reply {number}", { number: index + 1 })} title={t("Remove quick reply {number}", { number: index + 1 })} onClick={() => update({ quickReplies: settings.quickReplies.filter((_, at) => at !== index) })}>
              <X aria-hidden="true" />
            </button>
          </li>
        ))}
      </ol>
      <div className="settings-actions">
        <button type="button" className="btn" disabled={settings.quickReplies.length >= QUICK_REPLIES_MAX} onClick={() => {
          // drawn at once: a phone opens its keyboard only for a field that takes the focus within the tap
          flushSync(() => update({ quickReplies: [...settings.quickReplies, ""] }));
          list.current?.querySelector<HTMLInputElement>("li:last-child .input")?.focus();
        }}><Plus aria-hidden="true" />{t("Add reply")}</button>
        <button type="button" className="btn btn-ghost" onClick={() => update({ quickReplies: [...DEFAULT_SETTINGS.quickReplies] })}>{t("Restore defaults")}</button>
      </div>
    </div>
  );
}
