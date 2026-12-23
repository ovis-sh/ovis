import type { ReactNode } from "react";
import { Radio } from "@base-ui/react/radio";
import { RadioGroup } from "@base-ui/react/radio-group";
import { CornerDownLeft } from "lucide-react";

import type { StatusIndicators } from "../lib/status.ts";
import type { DrawnTheme } from "../lib/themes.ts";
import { pickAnEnd, useSettingsRowSentence } from "./SettingsControls.tsx";
import { StatusMark } from "./StatusMark.tsx";
import { ThemeArt } from "./ThemeCard.tsx";
import { cn } from "./ui/cn.ts";

export interface Picture<T extends string> { value: T; name: string; picture: ReactNode }

/**
 * One of a few, shown as pictures instead of named by words: a phone's own way to choose Light or Dark. `stacked`
 * puts one under the other, for pictures as wide as the screen; without `dots` the chosen one is told by its frame.
 */
export function PictureChoice<T extends string>({ label, value, pictures, onChange, stacked = false, dots = true, className }: { label: string; value: T | null; pictures: readonly Picture<T>[]; onChange: (value: T) => void; stacked?: boolean; dots?: boolean; className?: string }) {
  const sentence = useSettingsRowSentence();
  return (
    <RadioGroup
      aria-label={label}
      aria-describedby={sentence}
      value={value}
      onValueChange={(next) => { if (next !== null) onChange(next); }}
      onKeyDown={pickAnEnd}
      className={cn("settings-pictures grid min-w-0 gap-3", stacked ? "grid-cols-1" : "grid-flow-col auto-cols-fr [@media(min-width:641px)]:auto-cols-[minmax(0,7rem)]", className)}
    >
      {pictures.map(({ value: option, name, picture }) => (
        <Radio.Root
          key={option}
          value={option}
          nativeButton
          render={<button type="button" />}
          data-picture={option}
          className={cn(
            "settings-picture group/picture flex min-w-0 flex-col gap-2 p-0 border-0 rounded-md bg-transparent text-text text-sm font-medium cursor-pointer aria-checked:text-text-strong focus-visible:[outline:var(--ring)] focus-visible:outline-offset-[var(--space-1)]",
            stacked && "flex-row-reverse items-center gap-3 min-h-[var(--touch-target)]",
          )}
        >
          <span aria-hidden="true" className="settings-picture-art relative block min-w-0 flex-auto overflow-hidden rounded-md border border-border-strong bg-bg group-aria-checked/picture:border-accent group-aria-checked/picture:shadow-[0_0_0_var(--hairline)_var(--accent)]">{picture}</span>
          <span className={cn("settings-picture-name flex items-center gap-2", stacked ? "flex-none w-24 text-start" : "justify-center")}>
            {dots && <span aria-hidden="true" className="settings-picture-dot box-border flex-none w-4 h-4 rounded-pill border border-border-strong contrast-more:border-border-contrast bg-input group-aria-checked/picture:border-[5px] group-aria-checked/picture:border-accent" />}
            <span className={cn("min-w-0 leading-[var(--lh-tight)]", !dots && "text-xs text-center [overflow-wrap:anywhere]")}>{name}</span>
          </span>
        </Radio.Root>
      ))}
    </RadioGroup>
  );
}

/** both of a person's themes, for "System": the light one, and the dark one over the half under the diagonal */
export function BothThemes({ light, dark }: { light: DrawnTheme; dark: DrawnTheme }) {
  return (
    <>
      <ThemeArt row={light} />
      <span className="absolute inset-0 [clip-path:polygon(100%_0,100%_100%,0_100%)]"><ThemeArt row={dark} /></span>
    </>
  );
}

const BAR = "block h-[var(--space-px-3)] rounded-pill bg-text-dim";

/** a terminal with the cursor in it, or with the line under it that a command is written in first */
export function TypingPicture({ line }: { line: boolean }) {
  return (
    <span className="flex h-[4.25rem] flex-col gap-1 p-2 font-mono text-2xs leading-[var(--lh-tight)] text-text">
      <span className="flex flex-auto flex-col gap-1.5">
        <span className={cn(BAR, "w-1/2 opacity-45")} />
        <span className={cn(BAR, "w-3/4 opacity-45")} />
        <span className="flex items-center gap-1">$ {!line && <>ls<span className="inline-block w-[0.6em] h-[1.1em] bg-accent" /></>}</span>
      </span>
      {line && (
        <span className="flex items-center justify-between rounded-sm border border-border-strong bg-input py-[3px] ps-1.5 pe-[3px]">
          <span className="flex items-center">ls<span className="ms-px inline-block w-px h-[1.1em] bg-accent" /></span>
          <span className="inline-flex items-center justify-center w-4 h-4 rounded-pill bg-primary text-primary-text"><CornerDownLeft className="w-2.5 h-2.5" /></span>
        </span>
      )}
    </span>
  );
}

/** the sidebar's rows, with one line each or two */
export function SidebarRowsPicture({ two }: { two: boolean }) {
  return (
    <span className="flex h-[4.25rem] flex-col justify-center gap-2.5 px-3">
      {(two ? ["62%", "48%"] : ["62%", "48%", "70%"]).map((width) => (
        <span key={width} className="flex items-center gap-2">
          <span className="flex-none w-2 h-2 rounded-pill bg-status-working" />
          <span className="flex flex-auto flex-col gap-1">
            <span className={BAR} style={{ width }} />
            {two && <span className={cn(BAR, "w-4/5 opacity-45")} />}
          </span>
        </span>
      ))}
    </span>
  );
}

/** an agent that asks, one that works and one that is done, in the marks the sidebar would give them */
export function StatusPicture({ indicators }: { indicators: StatusIndicators }) {
  return (
    <span className="flex h-11 items-center justify-center gap-3">
      <span className="text-status-blocked" data-status="blocked"><StatusMark status="blocked" indicators={indicators} /></span>
      <span className="text-status-working" data-status="working"><StatusMark status="working" indicators={indicators} /></span>
      <span className="text-status-done" data-status="done"><StatusMark status="done" indicators={indicators} /></span>
    </span>
  );
}
