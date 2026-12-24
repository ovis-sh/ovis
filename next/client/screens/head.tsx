import { Ellipsis, Maximize2, Minimize2, Pencil, X } from "lucide-react";
import type { MouseEvent, ReactNode } from "react";
import type { Pane, Tab, Workspace } from "../../protocol/v1.ts";
import { nameOf } from "../box/files.ts";
import { type Choice, More } from "../more.tsx";
import { HEAD, Mark, SMALL, StatusSign } from "../parts.tsx";
import type { PcView } from "../pc.ts";
import { linkTo } from "../pcs.ts";
import { t } from "../words.ts";
import { type Layout, Naming, splits } from "./tabs.tsx";

/** Where a pane is: its folder, unless it is called after that, and the branch of the workspace while it is in there. */
function placeOf({ folder, title }: Pane, { branch, folder: opened }: Workspace): string {
  const name = nameOf(folder);
  return [name !== title && name, (opened === undefined || `${folder}/`.startsWith(`${opened}/`)) && branch].filter(Boolean).join(" · ");
}

/** The head of a pane that shares its tab: what it is, where, how it stands, and what is done with it. */
export function Head({ pc, workspace, tab, pane, on, status, faces, layout }: { pc: PcView; workspace: Workspace; tab: Tab; pane: Pane; on: boolean; /** How it stands for who looks at it; null where nobody can say. */ status: Pane["status"] | null; faces: ReactNode; layout: Layout }) {
  const key = `pane:${pane.id}`, whole = tab.alone !== null, place = placeOf(pane, workspace);
  const shapes: Choice[] = tab.fixed ? [] : [...splits(pane.id, layout), { icon: whole ? Minimize2 : Maximize2, label: whole ? t.unzoomPane : t.zoomPane, act: () => void layout.change({ do: "alone", pane: pane.id, on: !whole }) }];
  const menu = (event: MouseEvent<HTMLElement>): void => {
    const button = event.currentTarget.querySelector<HTMLElement>("[aria-haspopup]");
    if (!button || (event.target as Element).closest("input")) return;
    event.preventDefault();
    button.click();
  };
  return (
    // a press on it takes the focus from nobody who types
    <header className={`${HEAD} ${on ? "bg-tab text-strong" : "bg-chrome text-dim"}`} onContextMenu={menu} onMouseDown={(event) => { if (!(event.target as Element).closest("input")) event.preventDefault(); }}>
      <Mark agent={pane.agent} size={14} />
      {layout.naming === key ? <Naming label={t.renamePane} name={pane.title} onName={(name) => { layout.name(null); if (name !== null) void layout.change({ do: "name", pane: pane.id, name }); }} />
        : <a href={linkTo(pc, pane.id)} data-replace className="flex h-full min-w-0 flex-1 items-center gap-2" onDoubleClick={layout.may ? () => layout.name(key) : undefined}>
          <b className="truncate font-semibold tracking-tight">{pane.title}</b>{place && <small className="min-w-0 shrink-[99] truncate text-xs text-dim" title={pane.folder}>{place}</small>}</a>}
      {status && <span className="mx-1 flex-none empty:hidden"><StatusSign status={status} failed={pane.failed} background={pane.background} /></span>}
      {faces}
      {layout.may && <span className="flex flex-none">
        {/* with room for all of its buttons it adds the name alone, which a double click and a right click change too */}
        <span className="touch:w-auto @min-[26rem]:w-0 @min-[26rem]:overflow-hidden @min-[26rem]:focus-within:w-auto @min-[26rem]:has-aria-expanded:w-auto"><More label={t.paneActions(pane.title)} look={SMALL} trigger={<Ellipsis size={14} />} choices={[
          { icon: Pencil, label: t.renamePane, act: () => layout.name(key) }, ...shapes, { icon: X, label: t.closePane, act: () => layout.close(tab, pane.id) },
        ]} /></span>
        {shapes.map(({ icon: Icon, label, act }, i) => <button key={i} type="button" className={`${SMALL} ${i < 2 ? "@max-[26rem]:hidden" : ""}`} aria-label={label} title={label} onClick={act}><Icon size={14} /></button>)}
        <button type="button" className={SMALL} aria-label={t.closePane} title={t.closePane} onClick={(event) => { if (event.detail < 2) layout.close(tab, pane.id); }}><X size={14} /></button>
      </span>}
    </header>
  );
}
