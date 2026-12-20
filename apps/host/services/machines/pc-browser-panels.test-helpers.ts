/**
 * A paired PC's own panels seen from the server it is paired with (pc-browser-panels.ts), for two real servers in one
 * test: the PC added by its address (pc-browser-panels.test.ts) or through the relay (relay-pc.contract.test.ts).
 */
import { expect } from "bun:test";
import { join } from "node:path";
import { HcConnection } from "../../../../packages/hc/connection.ts";
import { FakeHcCore } from "../../../../packages/hc/core.fake.ts";
import { pcPanels, type BrowserPanel } from "../../../../packages/protocol/browser-panel.ts";
import { withEnv, withTempDir } from "../../../../packages/protocol/fs-test-helpers.ts";
import type { MachineEvent } from "../../../../packages/protocol/machines.ts";
import { createHttpTransport, createNativeClient } from "../../../../packages/sdk/core.ts";
import { startCoreWire } from "../../herdr-core/core-wire.ts";
import { bounded } from "../../relay/test-helpers.ts";
import type { BrowserPanels } from "../browser/browser-panels.ts";
import { withRecordingBrowser } from "../browser/recording-browser.test-helpers.ts";
import type { ServerContext } from "../../routes/dispatch.ts";

/** Runs `run` with every server it starts on one herdr-core of one workspace `w`, one tab `original` and one pane `t1`. */
export function withFakeRoster(prefix: string, run: () => Promise<void>): Promise<void> {
  return withTempDir(prefix, (dir) => withEnv({ HERDR_SOCKET: join(dir, "herdr.sock"), HOME: dir }, async () => {
    const core = new FakeHcCore();
    core.spawn({ cwd: dir, labels: { "herdr.space": "w", "herdr.tab": "original" } });
    const hc = new HcConnection(() => core.transport());
    const wire = startCoreWire(hc, join(dir, "herdr.sock"));
    try { await run(); } finally {
      await wire.stop();
      hc.close();
    }
  }));
}

/** The first event of the hub's stream `found` names; resolves once the stream is open (`opened`). */
export function hubEvent(hub: string, found: (event: MachineEvent) => boolean): { opened: Promise<void>; event: Promise<MachineEvent> } {
  const opened = Promise.withResolvers<void>();
  const event = (async () => {
    const abort = new AbortController();
    const response = await fetch(`${hub}/api/machines/events`, { headers: { origin: hub }, signal: abort.signal });
    const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = "";
    try {
      return await bounded((async () => {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) throw new Error("machine events ended");
          buffer += value;
          for (let end = buffer.indexOf("\n\n"); end >= 0; end = buffer.indexOf("\n\n")) {
            const frame = buffer.slice(0, end);
            buffer = buffer.slice(end + 2);
            if (!frame.startsWith("data: ")) continue;
            const told = JSON.parse(frame.slice(6)) as MachineEvent;
            // the stream's first document (the roster) says it is open
            opened.resolve();
            if (found(told)) return told;
          }
        }
      })(), 30_000);
    } finally { abort.abort(); }
  })();
  event.catch(() => undefined);
  return { opened: opened.promise, event };
}

/**
 * An agent on the PC opens a site beside its pane there, through that PC's own Ovis (`pc`, with `token`): the hub's
 * stream tells it as that PC's message, the hub reads that PC's own list, frames, the person's input and closes it,
 * and keeps none of it itself (`hubPanels`).
 */
interface PairedPanels {
  hub: string; pc: string; token?: string; machineId: string; hubPanels: BrowserPanels;
  /** a device paired with the hub that drives it, whose credential alone the hub takes for no person */
  hubDevice?: string;
}

export function expectPcPanelsThroughHub(context: ServerContext, options: PairedPanels) {
  return withRecordingBrowser(context, ({ inputs }) => checkPanels(options, inputs));
}

async function checkPanels({ hub, pc, token, machineId, hubPanels, hubDevice }: PairedPanels, inputs: string[]): Promise<void> {
  const told = hubEvent(hub, (event) => event.type === "machine-message" && event.machine_id === machineId && event.message.type === "browser-panels");
  await told.opened;
  const agent = createNativeClient({ transport: createHttpTransport({ url: pc, ...(token === undefined ? {} : { token }) }) });
  const { panel: opened } = await agent.browser.open("t1", "https://example.com/");
  await told.event;

  const ask = async (method: string, path: string, init: { origin?: boolean; body?: unknown; device?: string } = {}) => {
    const response = await fetch(`${hub}/api/machines/${encodeURIComponent(machineId)}/${path}`, {
      method, headers: { ...(init.origin === false ? {} : { origin: hub }), ...(init.device === undefined ? {} : { authorization: `Device ${init.device}` }),
        "x-herdr-machine": "1", "content-type": "application/json" },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    });
    const body = await response.json() as Record<string, unknown>;
    return { status: response.status, code: (body["error"] as { code?: string } | undefined)?.code, body };
  };
  // that PC's own list, in its own words (its pages `local`), which a window of the hub reads as that PC's
  const listed = await ask("GET", "browser-panels");
  expect(listed.status).toBe(200);
  expect(listed.body["panels"]).toEqual([opened]);
  expect(pcPanels(machineId, listed.body["panels"] as BrowserPanel[])).toEqual([{ ...opened, machine_id: machineId }]);
  expect(hubPanels.list()).toEqual([]);
  const at = `browser-panels/${opened.id}/control`;
  const initial = (await agent.browser.controlState(opened.id)).control!;
  const before = await ask("GET", at);
  expect(before).toMatchObject({ status: 200, body: { control: { target_id: "preview" }, frame: { width: 1280 } } });
  const size = { viewport_id: (before.body["frame"] as { viewport_id: string }).viewport_id, width: 360, height: 720 };
  expect(await ask("POST", at + "/viewport", { origin: false, body: size })).toMatchObject({ status: 403, code: "browser_control_person_only" });
  expect(await ask("POST", at + "/viewport", { body: size })).toMatchObject({ status: 200, body: { applied: true } });
  expect(await ask("GET", at)).toMatchObject({ body: { control: { holder: "agent" }, frame: { width: 360, height: 720 } } });
  const input = { kind: "take-over", target_id: initial.target_id, started_at: initial.started_at };
  expect(await ask("POST", at + "/input", { body: { input } })).toMatchObject({ status: 200, body: { control: { holder: "person" } } });
  expect(inputs).toEqual([]);
  expect(await ask("POST", at + "/hand-back")).toMatchObject({ status: 200, body: { control: { holder: "agent" } } });
  const { driver } = await agent.browser.control(opened.id, "t1");
  await driver.end();
  expect(await ask("GET", `browser-panels/${opened.id}/control`)).toMatchObject({ status: 200, body: { control: null, frame: null } });
  // the person's input from the hub's window reaches that PC as the person's: it has no control to take over
  expect(await ask("POST", `browser-panels/${opened.id}/control/input`, { body: { input: { kind: "click", x: 1, y: 1 } } })).toMatchObject({ status: 404, code: "browser_control_ended" });
  // a caller of the hub that may not be the person is refused there, before that PC is asked
  expect(await ask("POST", `browser-panels/${opened.id}/control/hand-back`, { origin: false })).toMatchObject({ status: 403, code: "browser_control_person_only" });
  // so is a script with a device credential of the hub's alone: only that PC takes such a credential, the hub's own
  if (hubDevice !== undefined) {
    expect(await ask("POST", `browser-panels/${opened.id}/control/hand-back`, { origin: false, device: hubDevice })).toMatchObject({ status: 403, code: "browser_control_person_only" });
  }
  // closing it in the hub's window lets go of it on that PC
  const tabId = opened.owners[0]!.tab_id;
  expect(await ask("DELETE", `browser-panels/${opened.id}?tab_id=${encodeURIComponent(tabId)}`)).toMatchObject({ status: 200, body: { panel: null } });
  expect(await agent.browser.list()).toEqual([]);
}
