import { afterEach, expect, it, mock } from "bun:test";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { stopTabCapture } from "../lib/tabCapture.ts";
import { localTabForward, publishChosenTab } from "./ShareBrowserTab.tsx";

const target = { bootId: "boot", lifetime: "run", workspaceId: "w", paneId: "p", tabId: "a", terminalId: "t" };
let page: Page | undefined;
afterEach(async () => {
  if (!page) return;
  stopTabCapture();
  await page.close();
  page = undefined;
});

it("offers a loopback-only forward for a named tailnet host with valid ports", () => {
  expect(localTabForward("work.example.ts.net", 17423, 7423)).toEqual({
    command: "ssh -N -o ExitOnForwardFailure=yes -L 127.0.0.1:17423:127.0.0.1:7423 work.example.ts.net",
    url: "http://127.0.0.1:17423/",
  });
  for (const host of ["work.local", "127.0.0.1", "-local.example.ts.net", "host.example.ts.net/extra", "work.example.ts.net extra"]) {
    expect(localTabForward(host, 17423, 7423)).toBeUndefined();
  }
  expect(localTabForward("work.example.ts.net", 443, 7423)).toBeUndefined();
  expect(localTabForward("work.example.ts.net", 17423, undefined)).toBeUndefined();
  expect(localTabForward("work.example.ts.net", 17423, 65536)).toBeUndefined();
});

function picker(surface?: string, audio = false) {
  const stopped = mock(() => {});
  const video = { getSettings: () => ({ displaySurface: surface }), stop: stopped };
  const stream = { getVideoTracks: () => [video], getTracks: () => audio ? [video, { stop: stopped }] : [video] };
  const choose = mock(async () => stream);
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getDisplayMedia: choose } });
  return { choose, stopped };
}

it("never publishes a window, monitor, audio track or unidentified surface as a browser tab", async () => {
  page = openPage();
  const call = mock(async (): Promise<never> => { throw new Error("unexpected publication"); });
  for (const [surface, audio] of [["window", false], ["monitor", false], [undefined, false], ["browser", true]] as const) {
    const { choose, stopped } = picker(surface, audio);
    const tell = mock(() => {});
    await publishChosenTab(call, target, tell);
    expect(choose).toHaveBeenCalledWith(expect.objectContaining({ audio: false, video: { displaySurface: "browser" } }));
    expect(stopped).toHaveBeenCalledTimes(audio ? 2 : 1);
    expect(tell).toHaveBeenCalledWith("tab");
  }
  expect(call).not.toHaveBeenCalled();
});

it("stops the selected track when the workspace closes before the picker returns", async () => {
  page = openPage();
  const call = mock(async (): Promise<never> => { throw new Error("unexpected publication"); });
  const { stopped } = picker("browser");
  const pending = publishChosenTab(call, target, () => {});
  stopTabCapture();
  await pending;
  expect(stopped).toHaveBeenCalledTimes(1);
  expect(call).not.toHaveBeenCalled();
});
