import { afterEach, expect, it } from "bun:test";
import { ApiError } from "@ovis/sdk/host";
import { act, createElement, useState } from "react";
import type { BrowserControl, ControlState, PersonInput } from "../../../../packages/protocol/browser-control.ts";
import { openPage, type Page } from "./page.fixture.ts";
import { useBrowserControl, type BrowserControlView } from "./useBrowserControl.ts";

let page: Page | undefined;
afterEach(async () => { await page?.close(); page = undefined; });

const driven = (seq: number, more: Partial<BrowserControl> = {}, frame: ControlState["frame"] = { data: "data:image/jpeg;base64,AA", width: 1280, height: 800 }): ControlState => ({
  seq, frame,
  control: { panel_id: "p1", machine_id: "local", runs_in: "pc", profile: "agent", agent: { tab_id: "t1", pane_id: "t1:p1" }, target_id: "x", holder: "agent", url: "https://example.com/", title: "", last_action: null, started_at: 1, ...more },
});

/** a panel's control reads as the server gets them: each waits until the test answers it */
function server() {
  const reads: { after: number | undefined; signal: AbortSignal | undefined; answer: PromiseWithResolvers<ControlState> }[] = [];
  const requests = {
    controlState: (_id: string, after?: number, signal?: AbortSignal) => {
      const answer = Promise.withResolvers<ControlState>();
      reads.push({ after, signal, answer });
      return answer.promise;
    },
    input: async (_id: string, _input: PersonInput, _meant?: string): Promise<BrowserControl> => { throw new Error("not asked"); },
    handBack: async () => { throw new Error("not asked"); },
  };
  return { reads, requests };
}

async function mount(requests: ReturnType<typeof server>["requests"], pauseHidden = false) {
  page = openPage();
  let hidden = false;
  Object.defineProperty(page.window.document, "visibilityState", { configurable: true, get: () => hidden ? "hidden" : "visible" });
  let view: BrowserControlView | null = null;
  let show: (panelId: string | null) => void = () => {};
  function Probe() {
    const [panelId, setPanelId] = useState<string | null>("p1");
    show = setPanelId;
    view = useBrowserControl(panelId, requests, pauseHidden);
    return null;
  }
  await page.render(createElement(Probe));
  return {
    get state() { return view?.state ?? null; },
    input(given: PersonInput) { view!.input(given); },
    async show(panelId: string | null) { await act(async () => { show(panelId); }); },
    async hide(now: boolean) { hidden = now; await act(async () => { page!.window.document.dispatchEvent(new page!.window.Event("visibilitychange")); }); },
  };
}

it("forgets the page once it stops reading: back in view, nothing is shown, and nothing taken over, until a new read answers", async () => {
  const { reads, requests } = server();
  const mounted = await mount(requests);
  await act(async () => { reads[0]!.answer.resolve(driven(1)); });
  expect(mounted.state?.seq).toBe(1);
  await mounted.show(null);
  await mounted.show("p1");
  expect(mounted.state).toBeNull();
  await act(async () => { reads.at(-1)!.answer.resolve(driven(2)); });
  expect(mounted.state?.seq).toBe(2);
});

it("forgets the page once the panel is closed", async () => {
  const { reads, requests } = server();
  const mounted = await mount(requests);
  await act(async () => { reads[0]!.answer.resolve(driven(1)); });
  await act(async () => { reads[1]!.answer.reject(new ApiError("/api/browser-panels/p1/control", 404, "closed", "browser_panel_closed")); });
  expect(mounted.state).toBeNull();
});

it("reads nothing while the window is hidden, where asked to, and reads again once it shows", async () => {
  const { reads, requests } = server();
  const mounted = await mount(requests, true);
  await act(async () => { reads[0]!.answer.resolve(driven(1)); });
  expect(reads).toHaveLength(2);
  await mounted.hide(true);
  expect(reads[1]!.signal?.aborted).toBe(true);
  expect(reads).toHaveLength(2);
  await mounted.hide(false);
  expect(reads).toHaveLength(3);
  expect(reads[2]!.after).toBeUndefined();
});

it("keeps reading while the window is hidden where not asked to pause", async () => {
  const { reads, requests } = server();
  const mounted = await mount(requests);
  await act(async () => { reads[0]!.answer.resolve(driven(1)); });
  await mounted.hide(true);
  expect(reads[1]!.signal?.aborted).toBe(false);
});

it("says with each input which page or window it is for, and does nothing in a window that shows nothing yet but close it", async () => {
  const { reads, requests } = server(), seen: [string, string | undefined][] = [], window = { target_id: "window", window: true };
  requests.input = async (_id, given, meant) => { seen.push([given.kind, meant]); return driven(1).control!; };
  const mounted = await mount(requests);
  mounted.input({ kind: "press", key: "a" });
  // an Ovis that says nothing of windows is asked for none
  await act(async () => { reads[0]!.answer.resolve(driven(1, { target_id: "page" })); });
  mounted.input({ kind: "press", key: "a" });
  await act(async () => { reads[1]!.answer.resolve(driven(2, { target_id: "page", window: false })); });
  mounted.input({ kind: "click", x: 1, y: 2 });
  await act(async () => { reads[2]!.answer.resolve(driven(3, window, null)); });
  for (const input of [{ kind: "click", x: 1, y: 2 }, { kind: "text", text: "secret" }, { kind: "scroll", dx: 0, dy: 1 }, { kind: "close-window" }, { kind: "answer-dialog", dialog: "7", accept: true }] as const) mounted.input(input);
  await act(async () => { reads[3]!.answer.resolve(driven(4, window)); });
  mounted.input({ kind: "press", key: "b" });
  // an answer names its dialog: that may be the window's, of which there is no picture yet
  expect(seen).toEqual([["press", undefined], ["click", "page"], ["close-window", "window"], ["answer-dialog", undefined], ["press", "window"]]);
});

it("turns the wheel in the page or the window that it was turned over, and in no other", async () => {
  const { reads, requests } = server(), seen: [unknown, string | undefined][] = [], waiting: (() => void)[] = [];
  requests.input = async (_id, given, meant) => { seen.push([given.kind === "scroll" && given.dy, meant]); await new Promise<void>((done) => { waiting.push(done); }); return driven(1).control!; };
  const mounted = await mount(requests), turns = (dy: number): void => mounted.input({ kind: "scroll", dx: 0, dy }), taken = async (): Promise<void> => { await act(async () => { waiting.shift()!(); }); };
  await act(async () => { reads[0]!.answer.resolve(driven(1, { target_id: "page", window: false })); });
  for (const far of [1, 2, 3]) turns(far);
  await taken();
  turns(4);
  await act(async () => { reads[1]!.answer.resolve(driven(2, { target_id: "window", window: true })); });
  turns(10);
  turns(20);
  await taken();
  await taken();
  expect(seen).toEqual([[1, "page"], [5, "page"], [30, "window"]]);
});
