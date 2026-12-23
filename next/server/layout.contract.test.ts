import { expect, it } from "bun:test";
import { panesIn } from "../protocol/shape.ts";
import type { Change, Shape } from "../protocol/v1.ts";
import { ask } from "./ask.ts";
import { LIVE, until } from "./live.fixture.ts";

// herdr-core is there with OVIS_TEST_HC_BIN
for (const { name, here, start } of LIVE) it.skipIf(!here)(`${name}: opens tabs, splits, names, shares out and closes them, and the list shows each`, async () => {
  await using live = await start();
  const { runtime, root, socket } = live;
  const first = await live.open(root, ["sh"]);
  // hc has no workspaces of its own: a client makes one by labels, and a terminal without them is in no tab that takes another
  expect((await runtime.read()).tabs.map(({ fixed }) => fixed)).toEqual([runtime.kind === "herdr-core" ? true : undefined]);
  if (runtime.kind === "herdr-core") await ask(socket, "terminal.label", { terminal: first, labels: { "herdr.space": "1", "herdr.tab": "1", "ovis.workspace": "Shop" } });
  /** Its panes by the order they were made in: `a|(b/c)`, with the one that has all of the tab in capitals. */
  const made = [first];
  const draw = (shape: Shape, alone: string | null): string => {
    if ("pane" in shape) return "abcdefg"[made.indexOf(shape.pane)]![shape.pane === alone ? "toUpperCase" : "toLowerCase"]();
    const share = Math.round(shape.share * 100);
    return `(${draw(shape.first, alone)}${shape.split === "right" ? "|" : "/"}${share === 50 ? "" : share}${draw(shape.second, alone)})`;
  };
  const shown = async () => {
    const { workspaces: [workspace], tabs, panes } = await runtime.read();
    const own = workspace!.tabs.map((id) => tabs.find((tab) => tab.id === id)!);
    expect(own.flatMap(({ shape }) => panesIn(shape)).sort()).toEqual([...workspace!.panes].sort());
    expect(workspace!.panes.every((id) => panes.some((pane) => pane.id === id))).toBe(true);
    return { workspace: workspace!.id, tabs: own, drawn: own.map((tab) => `${tab.name ?? ""}${draw(tab.shape, tab.alone)}`).join(" ") };
  };
  const change = async (wanted: Change): Promise<string> => {
    const pane = await runtime.change(wanted);
    if (pane) made.push(pane);
    return (await shown()).drawn;
  };

  expect(await change({ do: "split", pane: first, to: "right" })).toBe("(a|b)");
  expect((await runtime.read()).tabs.map(({ fixed }) => fixed)).toEqual([undefined]);
  expect(await change({ do: "split", pane: made[1]!, to: "down" })).toBe("(a|(b/c))");
  const { workspace, tabs: [tab] } = await shown();
  expect(await change({ do: "share", tab: tab!.id, path: [true], share: 0.3 })).toBe("(a|(b/30c))");
  expect(await change({ do: "share", tab: tab!.id, path: [], share: 0.6 })).toBe("(a|60(b/30c))");
  // the way to a split that is not there changes nothing, and says so
  expect(await runtime.change({ do: "share", tab: tab!.id, path: [false], share: 0.2 }).then(() => null, (error: Error) => error.message)).not.toBeNull();
  expect(await change({ do: "alone", pane: first, on: true })).toBe("(A|60(b/30c))");
  expect(await change({ do: "alone", pane: first, on: false })).toBe("(a|60(b/30c))");
  // its worktree is known by one of its terminals, which may be closed
  if (runtime.kind === "herdr-core") await ask(socket, "terminal.label", { terminal: made[2], labels: { "ovis.worktree": "tree" } });
  expect(await change({ do: "new_tab", workspace })).toBe("(a|60(b/30c)) d");
  if (runtime.kind === "herdr-core") expect(await ask(socket, "terminal.get", { terminal: made[3] })).toMatchObject({ labels: { "ovis.worktree": "tree", "ovis.workspace": "Shop" } });
  expect(await change({ do: "name_tab", tab: (await shown()).tabs[1]!.id, name: "Logs" })).toBe("(a|60(b/30c)) Logsd");
  expect((await runtime.read()).panes.map(({ folder }) => folder)).toEqual([root, root, root, root]);

  const title = async () => (await runtime.read()).panes.find(({ id }) => id === first)!.title;
  await change({ do: "name", pane: first, name: "Main" });
  expect(await title()).toBe("Main");
  await change({ do: "name", pane: first, name: "" });
  expect(await title()).not.toBe("Main");

  expect(await change({ do: "close", pane: made[1]! })).toBe("(a|60c) Logsd");
  await change({ do: "close_tab", tab: tab!.id });
  expect(await until(async () => (await shown()).drawn, (drawn) => !drawn.includes("a"))).toBe("Logsd");
  expect(await runtime.change({ do: "split", pane: first, to: "down" }).catch((error: Error) => error.message)).toMatch(/pane not found|There is no pane/);
}, 60_000);
