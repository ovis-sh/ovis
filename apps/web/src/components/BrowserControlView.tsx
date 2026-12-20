/**
 * The page an agent drives, in the browser panel's place (lib/useBrowserControl.ts): the newest frame of the headless
 * browser on the PC, who holds the page and what was last done to it. Clicking, scrolling or typing on it makes the
 * page the person's at once: the agent's actions are refused until the person hands it back or leaves it alone.
 *
 * Typing goes through a hidden text field, so committed IME text and pasted text reach the page as the person wrote
 * them, once each. The field and the page keep their keys: the panel's own Escape and Tab handling skip them
 * (`data-remote-keys`).
 */
import { useContext, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type WheelEvent } from "react";
import { Bot, MousePointer2, PanelsTopLeft, Undo2 } from "lucide-react";
import { BrowserTabContext } from "../lib/browserTabs.ts";
import { useBrowserViewport, type ResizeDisplay } from "../lib/useBrowserViewport.ts";

import { agentDisplayName } from "../../../../packages/protocol/agent-names.ts";
import { CONTROL_VIEWPORT, MAX_TYPED_TEXT, NAMED_KEYS, type ControlAction, type ControlState, type PersonInput } from "../../../../packages/protocol/browser-control.ts";
import { useT, type Translate } from "../lib/i18n.ts";
import { AgentMark } from "./AgentMark.tsx";
import { BrowserPanelDetails, type PanelFacts } from "./BrowserPanelFacts.tsx";
import { cn } from "./ui/cn.ts";

export interface BrowserControlViewProps {
  state: ControlState;
  onInput: (input: PersonInput) => void;
  onHandBack?: () => void;
  disabled?: boolean;
  resizeDisplay?: ResizeDisplay | undefined;
}

function said(t: Translate, action: ControlAction): string {
  const target = action.target ?? "";
  switch (action.kind) {
    case "navigate": return t("Opened {address}", { address: target });
    case "read": return t("Read the page");
    case "click": return target === "" ? t("Clicked the page") : t("Clicked “{name}”", { name: target });
    case "type": return target === "" ? t("Typed {count} characters", { count: action.chars ?? 0 }) : t("Typed {count} characters into “{name}”", { count: action.chars ?? 0, name: target });
    case "press": return t("Pressed {key}", { key: target });
    case "scroll": return t("Scrolled the page");
    case "screenshot": return t("Took a screenshot");
    case "take-over": return t("You took over the page");
    case "hand-back": return t("You handed the page back");
  }
}

const KEYS: ReadonlySet<string> = new Set(NAMED_KEYS);

export function OpenAsTab({ panelId, compact = false }: { panelId: string; compact?: boolean }) {
  const t = useT();
  const open = useContext(BrowserTabContext);
  const [state, setState] = useState<"ready" | "opening" | "failed">("ready");
  if (!open) return null;
  return <>
    <button type="button" className={compact ? "icon-button" : "btn self-start gap-[var(--space-2)]"} disabled={state === "opening"}
      title={compact ? t("View in separate tab") : undefined} aria-label={t("View in separate tab")} onClick={() => {
      setState("opening");
      void open(panelId).then(() => setState("ready"), () => setState("failed"));
    }}><PanelsTopLeft aria-hidden="true" size={compact ? 15 : 14} />{!compact && t("View in separate tab")}</button>
    {state === "failed" && <span role="alert">{t("The page could not be opened.")}</span>}
  </>;
}

const TOOL = "icon-button inline-flex flex-none items-center justify-center w-[var(--bar-control-h)] h-[var(--bar-control-h)] rounded-sm pointer-coarse:w-[var(--touch-target)] pointer-coarse:h-[var(--touch-target)]";

/** One indicator for the agent behind the page and one action for the person. */
export function BrowserControlBar({ state, onInput, onHandBack, disabled, agent, facts, modal = false, canOpenTab }: BrowserControlViewProps & {
  onHandBack: () => void; agent?: string | null | undefined; facts?: PanelFacts; modal?: boolean;
  canOpenTab?: boolean;
}) {
  const t = useT();
  const { control, frame } = state;
  if (!control) return null;
  const person = control.holder === "person";
  const status = person ? t("You have control") : agent ? t("{agent} is using this page", { agent: agentDisplayName(agent) }) : t("An agent is using this page");
  const action = person ? t("Let the agent continue") : t("Take control");
  const icon = <span className={cn("inline-flex items-center", person && "opacity-60")} aria-hidden="true">
    {agent ? <AgentMark agent={agent} size={16} /> : <Bot size={16} />}
  </span>;
  const done = control.last_action === null ? null : said(t, control.last_action);
  const toggle = () => {
    if (person) onHandBack();
    else onInput({ kind: "take-over", target_id: control.target_id, started_at: control.started_at });
  };
  return (
    <div className="browser-control-status inline-flex flex-none items-center gap-[var(--space-half)] leading-normal" data-holder={control.holder}>
      <span role="status" className="sr-only">{person ? t("You have this page. The agent waits.") : status}</span>
      {facts ? <BrowserPanelDetails facts={facts} className={cn(TOOL, "browser-control-holder")} modal={modal} badge={{ icon, label: status }}>
        <div className="flex flex-col gap-[var(--space-half)]">
          <span className="text-text-strong">{status}</span>
          {done && <span className="browser-control-action truncate text-text-dim" title={done}>{done}</span>}
        </div>
        {canOpenTab && !disabled && <OpenAsTab key={control.panel_id} panelId={control.panel_id} />}
      </BrowserPanelDetails> : <span className="browser-control-holder inline-flex items-center" title={status}>{icon}</span>}
      <button type="button" className={cn(TOOL, "browser-control-toggle", person && "browser-control-back bg-accent-tint text-accent")}
        disabled={disabled || !control.target_id || (!person && !frame)} aria-label={action} title={action} onClick={toggle}>
        {person ? <Undo2 size={16} aria-hidden="true" /> : <MousePointer2 size={16} aria-hidden="true" />}
      </button>
    </div>
  );
}

export function BrowserControlView({ state, onInput, onHandBack, disabled = false, resizeDisplay }: BrowserControlViewProps) {
  const t = useT();
  const typing = useRef<HTMLTextAreaElement>(null);
  const { control, frame } = state;
  const slot = useBrowserViewport(control?.panel_id, control?.target_id, frame,
    !disabled && control?.holder === "agent" ? resizeDisplay : undefined);
  if (control === null) return null;
  const inactive = disabled || !frame || !control.target_id;
  const { width, height } = frame?.viewport_id ? frame : CONTROL_VIEWPORT;
  const at = (event: { clientX: number; clientY: number; currentTarget: Element }): { x: number; y: number } => {
    const box = event.currentTarget.getBoundingClientRect();
    const clamp = (value: number, size: number): number => Math.min(Math.max(Math.round(value), 0), size - 1);
    return {
      x: clamp((event.clientX - box.left) / box.width * width, width),
      y: clamp((event.clientY - box.top) / box.height * height, height),
    };
  };
  // what the field holds is sent and cleared, so it goes once: after compositionend the send waits a task, since WebKit
  // updates the field with an input event after compositionend (as components/TerminalInput.tsx does)
  const sendTyped = (): void => {
    const field = typing.current;
    if (inactive || field === null || field.value === "") return;
    const text = field.value;
    field.value = "";
    for (let from = 0; from < text.length; from += MAX_TYPED_TEXT) onInput({ kind: "text", text: text.slice(from, from + MAX_TYPED_TEXT) });
  };
  const onPointerDown = (event: PointerEvent<HTMLDivElement>): void => {
    if (inactive || event.button !== 0 || !event.currentTarget.querySelector("img")?.naturalWidth) return;
    // a pointer with a keyboard types into the page next; a tap on a phone only clicks, and opens no keyboard
    if (event.pointerType !== "touch") {
      event.preventDefault();
      typing.current?.focus({ preventScroll: true });
    }
    onInput({ kind: "click", ...at(event), ...(frame?.viewport_id && { viewport_id: frame.viewport_id }) });
  };
  const onWheel = (event: WheelEvent<HTMLDivElement>): void => { if (!inactive) onInput({ kind: "scroll", dx: event.deltaX, dy: event.deltaY }); };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (inactive || event.nativeEvent.isComposing || event.keyCode === 229 || event.ctrlKey || event.metaKey || event.altKey || !KEYS.has(event.key)) return;
    event.preventDefault();
    sendTyped();
    onInput({ kind: "press", key: event.key });
  };
  return (
    <div ref={slot} className="browser-control flex w-full min-h-0 flex-col self-stretch" data-holder={control.holder}>
      {onHandBack && <BrowserControlBar state={state} onInput={onInput} onHandBack={onHandBack} disabled={disabled} />}
      <div className="browser-control-page relative w-full flex-none cursor-default overflow-hidden bg-[var(--pdf-page)] focus-within:[outline:var(--ring)]" data-remote-keys=""
        style={{ aspectRatio: `${width} / ${height}`, "--browser-ratio": width / height } as CSSProperties}
        onPointerDown={onPointerDown} onWheel={onWheel}>
        <textarea ref={typing} className="absolute top-0 left-0 h-px w-px resize-none overflow-hidden border-0 p-0 opacity-0" aria-label={t("The agent's page. Click, scroll or type here to take it over.")}
          disabled={inactive} autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck={false}
          onKeyDown={onKeyDown} onInput={(event) => { if (!(event.nativeEvent as InputEvent).isComposing) sendTyped(); }} onCompositionEnd={() => setTimeout(sendTyped)} />
        {frame === null
          ? <p className="m-0 p-[var(--space-4)] text-sm text-text-dim">{t("Starting the agent's browser…")}</p>
          : <img key={frame.viewport_id ?? "fixed"} className="block h-full w-full select-none object-contain" src={frame.data} alt="" draggable={false} />}
      </div>
    </div>
  );
}
