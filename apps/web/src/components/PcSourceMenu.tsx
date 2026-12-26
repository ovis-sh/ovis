import { Check, ChevronDown, Layers, Monitor, Server } from "lucide-react";
import { useState } from "react";

import { cn } from "./ui/cn.ts";
import { UiMenu, UiMenuContent, UiMenuRadioGroup, UiMenuRadioItem, UiMenuTrigger } from "./ui/Menu.tsx";

const SOURCE_ICONS = { all: Layers, local: Monitor, remote: Server };

export function PcSourceMenu({
  label,
  value,
  sources,
  onValueChange,
  disabled,
  className,
  menuId,
}: {
  readonly label: string;
  readonly value: string;
  readonly sources: readonly { id: string; label: string; kind: "local" | "remote" | "all"; disabled?: boolean }[];
  readonly onValueChange: (id: string) => void;
  readonly disabled?: boolean | undefined;
  readonly className?: string | undefined;
  readonly menuId?: string | undefined;
}) {
  const [open, setOpen] = useState(false);
  const selected = sources.find((source) => source.id === value);
  const selectedLabel = selected?.label ?? value;
  const SourceIcon = SOURCE_ICONS[selected?.kind ?? "local"];

  return (
    <UiMenu open={open} onOpenChange={setOpen}>
      <UiMenuTrigger
        disabled={disabled}
        aria-label={`${label} · ${selectedLabel}`}
        title={selectedLabel}
        className={cn(
          className,
          "relative inline-flex items-center gap-1 min-w-0 max-w-[136px] h-[var(--pointer-target)] px-2 rounded-sm border [border-width:var(--hairline)] border-border-hairline bg-control-bg shadow-highlight text-xs font-medium text-text cursor-pointer hover-fine:hover:bg-hover data-[popup-open]:bg-hover transition-colors focus-visible:[outline:var(--ring)] focus-visible:outline-offset-[var(--ring-offset)] disabled:opacity-60",
          "pointer-coarse:after:content-[''] pointer-coarse:after:absolute pointer-coarse:after:top-1/2 pointer-coarse:after:left-1/2 pointer-coarse:after:-translate-x-1/2 pointer-coarse:after:-translate-y-1/2 pointer-coarse:after:min-w-[var(--touch-target)] pointer-coarse:after:min-h-[var(--touch-target)] pointer-coarse:after:w-full pointer-coarse:after:h-full",
        )}
      >
        <SourceIcon size={11} aria-hidden="true" className="shrink-0 text-text-dim" />
        <span className="truncate flex-1 text-left">{selectedLabel}</span>
        <ChevronDown size={10} aria-hidden="true" className="shrink-0 text-text-dim" />
      </UiMenuTrigger>
      <UiMenuContent
        id={menuId}
        overModal
        side="bottom"
        align="end"
        sideOffset={4}
        aria-label={label}
        onBack={open ? () => setOpen(false) : undefined}
        className="w-[max(180px,var(--anchor-width))] max-w-[calc(100vw-24px)] [scrollbar-width:thin]"
      >
        <UiMenuRadioGroup value={value} onValueChange={onValueChange}>
          {sources.map((source) => {
            const Icon = SOURCE_ICONS[source.kind];
            return (
              <UiMenuRadioItem
                closeOnClick
                key={source.id || "__local__"}
                value={source.id}
                disabled={source.disabled ?? false}
                className="w-full aria-checked:bg-hover [@media(pointer:coarse)]:min-h-11"
              >
                <Icon aria-hidden="true" />
                <span className="flex-1 truncate" title={source.label}>{source.label}</span>
                {value === source.id && <Check aria-hidden="true" />}
              </UiMenuRadioItem>
            );
          })}
        </UiMenuRadioGroup>
      </UiMenuContent>
    </UiMenu>
  );
}
