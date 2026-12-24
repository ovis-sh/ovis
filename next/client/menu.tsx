import { Menu } from "@base-ui/react/menu";
import type { ReactElement, ReactNode } from "react";
import type { Choice } from "./more.tsx";

/** The menu of `More` at its button, for a mouse. */
export function PcMenu({ button, choices, row, inside, tapped }: { tapped: boolean; button: ReactElement; choices: readonly Choice[]; row: string; inside: (choice: Choice) => ReactNode }) {
  return (
    <Menu.Root defaultOpen={tapped}>
      <Menu.Trigger render={button} />
      <Menu.Portal>
        <Menu.Positioner align="end" sideOffset={1}>
          <Menu.Popup className="max-h-(--available-height) max-w-96 min-w-52 overflow-y-auto rounded-lg border border-hair-strong bg-pop p-1 shadow-menu outline-none">
            {choices.map((choice) => <Menu.Item key={choice.label} className={`${row} min-h-8.5 touch:min-h-11 gap-2 text-sm data-highlighted:bg-hover`} {...choice.uses} {...choice.href ? { nativeButton: false, render: <a href={choice.href} /> } : { onClick: choice.act }}>{inside(choice)}</Menu.Item>)}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}
