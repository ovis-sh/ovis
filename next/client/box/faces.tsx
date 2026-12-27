import { linkTo } from "../pcs.ts";
import { linkToFile } from "./files.ts";
import { type BoxProps, PART_OF_SWITCH, Switch } from "./frame.tsx";
import { t } from "./words.ts";

export type Face = "files" | "changes" | "documents";
/** Which list of files is to be shown by the box that comes next: its address is the same for both. */
export const next: { face: Face | null } = { face: null };

/** The faces of what a pane has in its folder, as the tabs of today's screens. `turn`: from one to the other within this box. */
export const Faces = ({ pc, pane, on, turn }: Pick<BoxProps, "pc" | "pane"> & { on: Face; turn?: (face: Face) => void }) => <Switch label={t.show}>{([["files", t.files], ["changes", t.changesTab], ["documents", t.documents]] as const).map(([face, label]) =>
  face === on || (turn && face !== "changes") ? <button key={face} type="button" className={PART_OF_SWITCH} aria-pressed={face === on} onClick={() => turn?.(face)}>{label}</button>
    : <a key={face} data-replace className={PART_OF_SWITCH} href={face === "changes" ? linkTo(pc, pane.id, "changes") : linkToFile(pc, pane.id, pane.folder)} onClick={() => { next.face = face; }}>{label}</a>)}</Switch>;
