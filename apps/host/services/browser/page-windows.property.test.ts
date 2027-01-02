import { expect, it } from "bun:test";
import { withTempDir } from "../../../../packages/protocol/fs-test-helpers.ts";
import { fc } from "../../../../packages/protocol/property.test-helpers.ts";
import { BrowserControls } from "./browser-control.ts";
import { BrowserPanels } from "./browser-panels.ts";
import type { ControlledPage } from "./controlled-page.ts";
import { nextPages } from "./next-pages.ts";
import { fakePage } from "./page-wire.test-helpers.ts";
import { pane, pc } from "./roster.test-helpers.ts";

const SITE = "https://example.com/", steps = fc.array(fc.constantFrom("opens", "closes", "press", "hands over", "gives back"), { minLength: 1, maxLength: 16 });
type Step = "opens" | "closes" | "press" | "hands over" | "gives back";

it("has whatever a person does go to the window in front, and tells the agent that handed it over of the one that stood there then, until the page is its again (#9037)", async () => {
  await fc.assert(fc.asyncProperty(steps, async (all: readonly Step[]) => withTempDir("ovis-windows-", async (dir) => {
    const machines = [pc([{ ...pane("w1:p1", "w1:t1", "term-a"), agent: "claude", agent_status: "working" }])], panels = new BrowserPanels({ stateDir: dir, machines: () => machines });
    const got: string[] = [], windows: ControlledPage[] = [];
    let opened = 0;
    const one = (targetId: string, more: Partial<ControlledPage> = {}): ControlledPage => fakePage(SITE, () => undefined, { targetId, input: async () => { got.push(targetId); }, ...more });
    const page: ControlledPage = one("page", { windows: () => windows, front: () => windows.at(-1) ?? page, tabs: () => [page, ...windows] });
    const controls = new BrowserControls({ panels, machines: () => machines, openPage: async () => page, comesMs: 0 }), pages = nextPages(controls);
    try {
      const { id } = await panels.open({ machineId: "local", paneId: "w1:p1", url: SITE }), { key } = await controls.start(id, "w1:p1");
      /** what stood in front as it was handed over, for as long as it is theirs */
      let stood: string | undefined;
      for (const step of all) {
        const front = page.front().targetId;
        if (step === "opens") windows.push(one(`window ${opened += 1}`));
        else if (step === "closes") windows.pop();
        else if (step === "gives back") { controls.handBack(id); stood = undefined; } else if (step === "hands over") {
          if (stood === undefined) expect([step, (await controls.handOver(id, key, "Sign in, please")).target_id]).toEqual([step, stood = front]);
        } else if (stood !== undefined) {
          await pages.does("w1:p1", { type: "pointer", x: 0.5, y: 0.5, button: 0, buttons: 1, clicks: 1, do: "down" }, pages);
          await controls.input(id, { kind: "press", key: "Tab" }, front);
          expect([step, got.splice(0)]).toEqual([step, [front, front]]);
        }
        const { control } = await controls.state(id, undefined, undefined, true);
        expect([step, control?.target_id, control?.window]).toEqual([step, stood ?? page.front().targetId, stood === undefined ? windows.length > 0 : undefined]);
      }
    } finally { controls.stop(); }
  })), { numRuns: 100, examples: [[["opens", "hands over", "press"]], [["opens", "hands over", "closes", "press", "opens", "press", "gives back"]]] });
}, 60_000);
