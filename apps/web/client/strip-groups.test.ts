import { expect, it } from "bun:test";
import type { Entity, Pane, Pin } from "../../../packages/wire/v1.ts";
import type { PcView } from "./pc.ts";
import type { StripPc } from "./strip-groups.ts";

// it belongs to a browser: what it reads of one while it loads
Object.assign(globalThis, { matchMedia: globalThis.matchMedia ?? (() => ({ matches: false })), localStorage: globalThis.localStorage ?? { getItem: () => null, setItem: () => {}, removeItem: () => {} }, location: globalThis.location ?? new URL("http://localhost/next/") });
Object.defineProperty(navigator, "language", { value: "en", configurable: true });
const { stripPcs } = await import("./strip-groups.ts"), { stripTogether } = await import("./strip-together.ts");

function pc(address: string, id: string | null, specs: readonly { id: string; name?: string; panes: readonly (string | { id: string; agent?: boolean })[]; repo?: string; linked?: boolean; told?: true; loose?: true }[], pins?: Pin[]): PcView {
  const entities: Entity[] = [{ kind: "pc", workspaces: specs.map((one) => one.id), ...pins && { pins } } as Entity];
  for (const spec of specs) {
    const paneIds = spec.panes.map((one) => typeof one === "string" ? one : one.id);
    entities.push({ kind: "workspace", id: spec.id, name: spec.name ?? spec.id, panes: paneIds, tabs: paneIds.map((pane) => `${pane}-tab`), ...spec.repo && { repo: { id: spec.repo, linked: spec.linked ?? false, ...spec.told && { told: true } } }, ...spec.loose && { loose: true } } as Entity);
    for (const one of spec.panes) {
      const paneId = typeof one === "string" ? one : one.id, hasAgent = typeof one === "string" ? true : one.agent !== false;
      entities.push({ kind: "pane", id: paneId, title: paneId, agent: hasAgent ? { id: "claude", name: "Claude" } : null, status: "idle", folder: `/work/${spec.id}` } as Entity);
    }
  }
  return { id, address, name: id ?? "local", connection: "live", brief: false, seen: 1, watch: false, entities: new Map(entities.map((one) => [one.kind === "pc" ? "pc" : `${one.kind}:${(one as { id: string }).id}`, one])) };
}

it("groups worktrees under their project, keeps plain terminals, puts pinned projects first, and skips empty ones", () => {
  const own = pc("", null, [
    { id: "ovis", panes: ["p1"], repo: "r1", told: true },
    { id: "notes", panes: [{ id: "shell", agent: false }] },
    { id: "empty", panes: [] },
    { id: "w1", name: "worktree-lucky-cloud-13e1", panes: ["p2", { id: "p3", agent: false }], repo: "r1", linked: true, told: true },
    { id: "w2", name: "worktree-brave-valley-7fc6", panes: ["p4"], repo: "r1", linked: true, told: true },
    { id: "alone", name: "worktree-solo-river-abcd", panes: ["p5"], repo: "r2", linked: true },
  ], [{ kind: "workspace", id: "notes" }, { kind: "workspace", id: "w2" }]);
  const emptyPc = pc("/pc/empty", "empty", [{ id: "gone", panes: [] }]);
  const remote = pc("/pc/mini", "mini", [{ id: "cli", panes: ["c1"] }]);

  const result = stripPcs([own, emptyPc, remote]);
  expect(result.map(({ pc: one, projects }) => [one.id, projects.map(({ workspace, items }) => [workspace.id, items.map(({ workspace: ownWs, pane }) => `${ownWs.id}:${pane.id}`)])])).toEqual([
    [null, [
      ["notes", ["notes:shell"]],
      ["w2", ["w2:p4"]],
      ["ovis", ["ovis:p1", "w1:p2", "w1:p3"]],
      ["alone", ["alone:p5"]],
    ]],
    ["mini", [
      ["cli", ["cli:c1"]],
    ]],
  ]);
});

it("has one project for workspaces of one name on several PCs once they stand together, in the order of the open list", () => {
  const own = pc("", null, [{ id: "a", name: "Shop", panes: ["a1"] }, { id: "b", name: "Homelab", panes: ["b1"], repo: "r1", told: true }, { id: "b2", name: "retry", panes: ["b3"], repo: "r1", linked: true, told: true }], [{ kind: "workspace", id: "a" }]);
  const mini = pc("/pc/mini", "mini", [{ id: "c", name: "homelab ", panes: ["c1"] }, { id: "d", name: "Notes", panes: ["d1"] }]);
  const said = (groups: readonly StripPc[]): unknown => groups.map(({ pc: one, projects }) => [one?.name, projects.map(({ tag, pc: only, items }) => [tag, only?.name, items.map(({ key }) => key)])]);
  expect(said(stripTogether([own, mini]))).toEqual([[undefined, [["a", "local", ["|a1"]], ["homelab", undefined, ["|b1", "|b3", "/pc/mini|c1"]], ["d", "mini", ["/pc/mini|d1"]]]]]);
  expect(said(stripPcs([own, mini]))).toEqual([["local", [["a", "local", ["|a1"]], ["b", "local", ["|b1", "|b3"]]]], ["mini", [["c", "mini", ["/pc/mini|c1"]], ["d", "mini", ["/pc/mini|d1"]]]]]);
});

it("leaves out the graph of an OmO on each PC of one row, but for who is in it", () => {
  const graph = (at: PcView, id: string): PcView => ({ ...at, entities: new Map(at.entities).set(`pane:${id}`, { ...at.entities.get(`pane:${id}`) as Pane, title: "DAG · 01a10998" }) });
  const own = graph(pc("", null, [{ id: "a", name: "Shop", panes: ["a1", { id: "a2", agent: false }] }]), "a2"), mini = graph(pc("/pc/mini", "mini", [{ id: "c", name: "shop", panes: ["c1", { id: "c2", agent: false }] }]), "c2");
  const keys = (chosen?: string): string[] => stripTogether([own, mini], chosen).flatMap(({ projects }) => projects.flatMap(({ items }) => items.map(({ key }) => key)));
  expect(keys()).toEqual(["|a1", "/pc/mini|c1"]);
  expect(keys("/pc/mini|c2")).toEqual(["|a1", "/pc/mini|c1", "/pc/mini|c2"]);
});
