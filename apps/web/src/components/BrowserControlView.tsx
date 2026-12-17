/**
 * The page an agent drives, in the browser panel's place (lib/useBrowserControl.ts): the newest frame of the headless
 * browser on the PC, who holds the page and what was last done to it. Clicking, scrolling or typing on it makes the
 * page the person's at once: the agent's actions are refused until the person hands it back or leaves it alone.
 */
import type { KeyboardEvent, PointerEvent, WheelEvent } from "react";

import { CONTROL_VIEWPORT, NAMED_KEYS, ONE_CHARACTER, type ControlAction, type ControlState, type PersonInput } from "../../../../packages/protocol/browser-control.ts";
import { useT, type Translate } from "../lib/i18n.ts";

export interface BrowserControlViewProps {
  state: ControlState;
  onInput: (input: PersonInput) => void;
  onHandBack: () => void;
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

export function BrowserControlView({ state, onInput, onHandBack }: BrowserControlViewProps) {
  const t = useT();
  const { control, frame } = state;
  if (control === null) return null;
  const person = control.holder === "person";
  const at = (event: { clientX: number; clientY: number; currentTarget: Element }): { x: number; y: number } => {
    const box = event.currentTarget.getBoundingClientRect();
    const clamp = (value: number, size: number): number => Math.min(Math.max(Math.round(value), 0), size - 1);
    return {
      x: clamp((event.clientX - box.left) / box.width * CONTROL_VIEWPORT.width, CONTROL_VIEWPORT.width),
      y: clamp((event.clientY - box.top) / box.height * CONTROL_VIEWPORT.height, CONTROL_VIEWPORT.height),
    };
  };
  const onPointerDown = (event: PointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0) return;
    event.currentTarget.focus();
    onInput({ kind: "click", ...at(event) });
  };
  const onWheel = (event: WheelEvent<HTMLDivElement>): void => onInput({ kind: "scroll", dx: event.deltaX, dy: event.deltaY });
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.nativeEvent.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
    const key = event.key === " " ? "Space" : event.key;
    if (KEYS.has(key)) onInput({ kind: "press", key });
    else if (ONE_CHARACTER.test(event.key)) onInput({ kind: "text", text: event.key });
    else return;
    event.preventDefault();
  };
  return (
    <div className="browser-control flex w-full min-h-0 flex-col self-stretch" data-holder={control.holder}>
      <div className="browser-control-status flex flex-none items-center gap-[var(--space-2)] border-b border-border px-[var(--space-3)] py-[var(--space-2)] text-sm" role="status">
        <span className={person ? "text-text-strong font-medium" : "text-accent font-medium"}>
          {person ? t("You have this page. The agent waits.") : t("An agent is using this page")}
        </span>
        {control.last_action !== null && <span className="browser-control-action min-w-0 flex-auto truncate text-text-dim">{said(t, control.last_action)}</span>}
        {person && <button type="button" className="btn flex-none" onClick={onHandBack}>{t("Let the agent continue")}</button>}
      </div>
      <div className="browser-control-page relative w-full flex-none cursor-default overflow-hidden bg-[var(--pdf-page)] focus:not-focus-visible:outline-none focus-visible:[outline:var(--ring)]"
        style={{ aspectRatio: `${CONTROL_VIEWPORT.width} / ${CONTROL_VIEWPORT.height}` }}
        tabIndex={0} aria-label={t("The agent's page. Click, scroll or type here to take it over.")}
        onPointerDown={onPointerDown} onWheel={onWheel} onKeyDown={onKeyDown}>
        {frame === null
          ? <p className="m-0 p-[var(--space-4)] text-sm text-text-dim">{t("Starting the agent's browser…")}</p>
          : <img className="block h-full w-full select-none" src={frame.data} alt="" draggable={false} />}
      </div>
    </div>
  );
}
