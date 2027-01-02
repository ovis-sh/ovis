import { useEffect, useLayoutEffect } from "react";
import { panesIn } from "../../../packages/wire/shape.ts";
import type { Change, Pane, Workspace } from "../../../packages/wire/v1.ts";
import { enter, go, lead } from "./go.ts";
import { toTab as numbered, useKey } from "./keys.ts";
import { withListNow } from "./list-live.ts";
import type { PcView } from "./pc.ts";
import { isOn, linkTo, listedOf, paneOf, panesOf, placeAt, shownOf, tabsOf, workspacesOf } from "./pcs.ts";
import { asks, isBeside, usePicks } from "./screens/picks.ts";
import type { Layout } from "./screens/tabs.tsx";
import { togetherNow } from "./screens/together.ts";
import { paneIn, type Row, stopsTogether } from "./steps-together.ts";
import { pinnedOn } from "./strip-groups.ts";
import { rowOf } from "./tab-pins.ts";
import { type Branch, lastOf, pinnedFirst, treeOf, workspaceAt } from "./workspaces.ts";

/** The one before or after `at`, round at the ends; from none of them the first or the last. */
function stepIn<T>(all: readonly T[], at: number, by: -1 | 1): T | undefined {
  const to = at < 0 ? by > 0 ? 0 : all.length - 1 : (at + by + all.length) % all.length;
  return to === at ? undefined : all[to];
}

/** The agents as they stood when somebody began to step through them: one that is looked at may go to another part of the list, and is not to be passed twice. */
let walk: { rows: readonly string[]; at: string } | undefined;
/** The links of the agents, as the list has them now; where it shows none, as the PCs tell of them. */
function agentsNow(pcs: readonly PcView[]): string[] {
  const drawn = withListNow(() => [...document.querySelectorAll(".agents a[href*='/pane/']")].map((link) => link.getAttribute("href")!));
  return drawn.length > 0 ? [...new Set(drawn)]
    : shownOf(pcs).filter(isOn).flatMap((pc) => workspacesOf(pc).flatMap((workspace) => panesOf(pc, workspace).filter(({ agent }) => agent).map(({ id }) => linkTo(pc, id))));
}
const placeOf = (link: string): string => link.replace(/(\/pane\/[^/]+).*$/, "$1");

/** What the keys do that lead from the pane somebody looks at to another one, and those that change its tab. In what is only shown around that (`place`) the next pane, workspace or agent comes to where it is. */
export function Steps({ pcs, pc, workspace, pane, layout, place }: { pcs: readonly PcView[]; pc: PcView; workspace: Workspace; pane: Pane; layout: Layout; place: string }): null {
  const from = placeAt(pcs, place) ?? { pc, workspace, pane }, leads = (id: string | undefined): void => { if (id !== undefined) lead(linkTo(from.pc, id), true); };
  const tabs = rowOf(pc, workspace), tab = tabs.find(({ shape }) => panesIn(shape).includes(pane.id)), to = (id: string | undefined): void => { if (id !== undefined) go(linkTo(pc, id), true); };
  const toTab = (by: -1 | 1) => (): void => { const next = stepIn(tabs, tabs.indexOf(tab!), by); if (next) to(lastOf(pc.address, panesIn(next.shape))); };
  const toPane = (by: -1 | 1) => (): void => {
    const all = workspacesOf(from.pc).flatMap((one) => tabsOf(from.pc, one).flatMap(({ shape }) => panesIn(shape))).filter((id) => paneOf(from.pc, id));
    leads(stepIn(all, all.indexOf(from.pane.id), by));
  };
  const toWorkspace = (by: -1 | 1) => (): void => {
    const { pc, workspace } = from;
    const rows = withListNow(() => document.querySelector(".list") && [...document.querySelectorAll<HTMLElement>(".workspace")].map((row): Row => ({
      several: row.dataset["several"] === undefined ? undefined : JSON.parse(row.dataset["several"]) as string[], shows: [...row.querySelectorAll<HTMLElement>("[data-workspace], [data-row]")].map(({ dataset }) => dataset["workspace"] ?? paneIn(dataset["row"]!)),
    })));
    const branchesOf = (one: PcView): Branch[] => pinnedFirst(treeOf(listedOf(one)), pinnedOn(pcs, one));
    const listed = shownOf(pcs);
    if (togetherNow() && listed.length > 1) {
      const isHere = (one: { pc: PcView; workspace: Workspace }): boolean => one.pc === pc && one.workspace.id === workspace.id;
      const stops = stopsTogether(listed.flatMap((on) => branchesOf(on).map((branch) => ({ pc: on, branch }))), rows, (one) => pinnedOn(pcs, one.pc).includes(one.branch.workspace.id), isHere);
      const next = stepIn(stops, stops.findIndex(isHere), by), id = next && lastOf(next.pc.address, next.workspace.panes);
      if (next && id !== undefined) lead(linkTo(next.pc, id), true);
      return;
    }
    const isDrawn = (one: Workspace): boolean => !!rows?.some(({ shows }) => shows.includes(workspaceAt(pc, one)));
    const all = branchesOf(pc).flatMap(({ workspace, under }) => [workspace, ...under])
      // one that is folded away is passed over, where there is a list
      .filter((one, _, all) => one === workspace || !all.some((other) => isDrawn(other)) || isDrawn(one));
    const next = stepIn(all, all.findIndex(({ id }) => id === workspace.id), by);
    if (next) leads(lastOf(pc.address, next.panes));
  };
  const at = placeOf(linkTo(from.pc, from.pane.id));
  // whoever goes to another one by themselves begins anew from there
  useEffect(() => { if (walk?.at !== at) walk = undefined; }, [at]);
  const toAgent = (by: -1 | 1) => (): void => {
    const now = agentsNow(pcs), rows = walk?.at === at ? [...walk.rows.filter((row) => now.some((one) => placeOf(one) === placeOf(row))), ...now.filter((one) => !walk!.rows.some((row) => placeOf(row) === placeOf(one)))] : now;
    const next = stepIn(rows, rows.findIndex((row) => placeOf(row) === at), by);
    if (!next) return;
    walk = { rows, at: placeOf(next) };
    lead(next, true);
  };
  useLayoutEffect(() => {
    const lead = numbered.now = (number: number): void => { const next = tabs[number - 1]; if (next && next !== tab) to(lastOf(pc.address, panesIn(next.shape))); else if (next) /* from what is only shown around it */ enter(""); };
    return () => { if (numbered.now === lead) numbered.now = undefined; };
  });
  useKey("tabBefore", toTab(-1));
  useKey("tabAfter", toTab(1));
  useKey("paneBefore", toPane(-1));
  useKey("paneAfter", toPane(1));
  useKey("workspaceBefore", toWorkspace(-1));
  useKey("workspaceAfter", toWorkspace(1));
  useKey("agentBefore", toAgent(-1));
  useKey("agentAfter", toAgent(1));

  const may = layout.may && tab !== undefined, shapes = may && !tab.fixed;
  useKey("newTab", may ? () => void layout.change({ do: "new_tab", workspace: workspace.id }) : undefined);
  useKey("renameTab", may ? () => layout.name(`tab:${tab.id}`) : undefined);
  /** The pane is meant only by who is in it. */
  const here = (what: Change) => (): void => { if (!isBeside()) void layout.change(what); };
  useKey("splitRight", shapes ? here({ do: "split", pane: pane.id, to: "right" }) : undefined);
  useKey("splitDown", shapes ? here({ do: "split", pane: pane.id, to: "down" }) : undefined);
  useKey("zoom", shapes && !("pane" in tab.shape) ? here({ do: "alone", pane: pane.id, on: tab.alone === null }) : undefined);
  // what is picked in the list is closed in its place, also where nothing here may be
  const picks = usePicks().size > 0;
  useKey("closePane", may || picks ? () => { if (!isBeside() && !asks.now?.() && may && !picks) layout.close(tab, pane.id); } : undefined);
  useKey("closeTab", may ? () => { if (!isBeside()) layout.close(tab); } : undefined);
  return null;
}
