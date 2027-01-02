import type { ReactNode } from "react";
import type { Workspace } from "../../../../packages/wire/v1.ts";
import { joins } from "../moves.ts";
import type { PcView } from "../pc.ts";
import { isOn } from "../pcs.ts";
import { sameNamed } from "../same-named.ts";
import { t } from "../words.ts";
import { nameOf, workspaceAt } from "../workspaces.ts";
import { keyOf, type Place, TREE } from "./rows.tsx";
import type { Held, Member, Twig } from "./tree.tsx";
export { stripTogether } from "../strip-together.ts";

/** Of several in one row, one without an agent stands under it by the name of its PC, so that its terminals are reached. */
export const withPcs = (those: readonly Member[], hasAgent: (pc: PcView, workspace: Workspace) => boolean): Member[] => those.map(({ pc, branch }) => ({ pc, branch: hasAgent(pc, branch.workspace) ? branch : { ...branch, under: [branch.workspace, ...branch.under] } }));

/** A PC with what stands there now, and what is held of it under a pointer. */
interface Stands { pc: PcView; branches: readonly Member["branch"][]; as?: Held | null }
/** The rows where workspaces of one name have one; those with a pinned one come first. */
export const rowsOf = (all: readonly Stands[], isPinned: (one: Member) => boolean) => sameNamed(all.flatMap(({ pc, branches }) => branches.map((branch): Member => ({ pc, branch }))), ({ branch }) => branch.workspace, isPinned);

/** What the list draws its other rows with. */
interface Drawn {
  isRowOpen: (key: string) => boolean; line: (one: Member, as: Held | null) => ReactNode; twigsOf: (those: readonly Member[], as: Held | null, key: string) => { twigs: readonly Twig[]; hidden: readonly Place[] } | null; chosen: string | undefined; allOf: (pc: PcView, workspace: Workspace) => Place[]; lastOf: (places: Place[]) => Place | undefined; isLit: (twigs: readonly Twig[]) => boolean;
  row: (pc: PcView, workspace: Workspace, folded: readonly Workspace[], place: "head" | "under", twig?: { hidden: readonly Place[]; here: boolean; folds: boolean }, says?: { pc?: "beside" | "instead"; all?: string }) => ReactNode;
  foldsAs: (key: string, tag: string, open: boolean, label: string, step: 0 | 1) => ReactNode; twigsUnder: (twigs: readonly Twig[], mains: ReadonlySet<Workspace>) => ReactNode;
}
/** Several workspaces of one name in one row, which opens where one was last in any of them, and under it their agents or each of them. */
function sharedLine(key: string, those: readonly [Member, ...Member[]], as: Held | null, { isRowOpen, twigsOf, chosen, allOf, lastOf, isLit, row, foldsAs, twigsUnder }: Drawn): ReactNode {
  const open = isRowOpen(key), twigs = twigsOf(those, as, key);
  const name = nameOf(those[0].branch.workspace), each = those.flatMap(({ pc, branch }) => [branch.workspace, ...branch.under].map((workspace) => ({ pc, workspace, isMain: workspace === branch.workspace })));
  const isHere = ({ pc, workspace }: { pc: PcView; workspace?: Workspace }): boolean => workspace?.panes.some((pane) => chosen === `${pc.address}|${pane}`) === true, shown = each.filter((one) => open || isHere(one));
  // the first agent of a workspace whose own row still stands is in what is hidden twice
  const opens = lastOf(each.flatMap(({ pc, workspace }) => allOf(pc, workspace)))!, hidden = twigs?.hidden.filter((place, at, all) => all.findIndex((other) => keyOf(other) === keyOf(place)) === at) ?? each.filter((one) => !shown.includes(one)).flatMap(({ pc, workspace }) => allOf(pc, workspace)).filter(({ pane }) => pane.agent);
  const here = twigs ? isLit(twigs.twigs) || twigs.twigs.some(isHere) : shown.some(isHere);
  return <li key={`together|${key}`} ref={joins} data-together={key} /* for the keys (steps.ts) */ data-several={JSON.stringify(each.map(({ pc, workspace }) => workspaceAt(pc, workspace)))} className={`workspace ${those.some(({ pc }) => isOn(pc)) ? "" : "opacity-60"}`}>
    <div className="group/row relative">
      {row(opens.pc, opens.workspace, [], "head", { hidden, here, folds: true }, { all: name })}
      {foldsAs(`together|${key}`, key, open, (twigs ? t.agentsOf : t.pcsOf)(name), 0)}
    </div>
    {twigs ? twigsUnder(twigs.twigs, new Set(those.map(({ branch }) => branch.workspace)))
      : shown.length > 0 && <ul>{shown.map(({ pc, workspace, isMain }) => <li key={`${pc.address}|${workspace.id}`} ref={joins} className={`group/row ${TREE}`}>{row(pc, workspace, [], "under", undefined, { pc: isMain ? "instead" : "beside" })}</li>)}</ul>}
  </li>;
}

/** All rows of the list, over all PCs. */
export const sharedRows = (stood: readonly Stands[], isPinned: (one: Member) => boolean, drawn: Drawn): ReactNode => <ul>{rowsOf(stood, isPinned).map(({ key, those }) => {
  const as = stood.find(({ pc, as }) => as && those.some((one) => one.pc === pc))?.as ?? null;
  return those.length > 1 ? sharedLine(key, those, as, drawn) : drawn.line(those[0], as);
})}</ul>;
