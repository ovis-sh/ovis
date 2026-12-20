import type { ServerContext } from "../../routes/dispatch.ts";
import { BrowserControls } from "./browser-control.ts";
import { fakeWire } from "./page-wire.test-helpers.ts";

/** Real panel, control and permission handling. Only the browser process is simulated. */
export async function withRecordingBrowser(context: ServerContext, run: (browser: {
  controls: BrowserControls; visits: string[]; inputs: string[];
}) => Promise<void>) {
  const { browserPanels, core, browserControls } = context.services;
  const visits: string[] = [];
  const inputs: string[] = [];
  const controls = new BrowserControls({
    panels: browserPanels!, machines: () => core.machines!.list(), localSnapshot: core.passiveSnapshot,
    openPage: async ({ onFrame }) => {
      let url = "";
      return {
        targetId: "preview", wire: fakeWire("preview").wire, url: () => url, title: () => "Example",
        navigate: async target => {
          visits.push(target);
          url = target;
          onFrame({ data: "data:image/jpeg;base64,AA==", width: 1280, height: 800 });
        },
        evaluate: async () => null, click: async () => { inputs.push("click"); }, type: async () => { inputs.push("type"); },
        press: async () => { inputs.push("press"); }, scroll: async () => { inputs.push("scroll"); },
        resize: async (width, height) => { onFrame({ data: "data:image/jpeg;base64,AA==", width, height }); },
        screenshot: async () => "", close() {},
      };
    },
  });
  Object.assign(context.services, { browserControls: controls });
  try { await run({ controls, visits, inputs }); }
  finally { controls.stop(); Object.assign(context.services, { browserControls }); }
}
