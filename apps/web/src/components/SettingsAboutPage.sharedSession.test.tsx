import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { act } from "react";

import type { HerdrRuntimeFacts } from "../../../../packages/protocol/machines.ts";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { RuntimeFacts } from "./SettingsAboutPage.tsx";

let page: Page;
let fetchSpy: ReturnType<typeof spyOn<typeof globalThis, "fetch">>;
// the confirm dialog's focus trap reads these as globals, as a browser has them
const browserGlobals = ["HTMLElement", "Element", "Node", "Event", "KeyboardEvent", "MouseEvent"] as const;
const saved = new Map(browserGlobals.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
function open(): void {
  page = openPage();
  for (const key of browserGlobals) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: page.window[key] });
}
beforeEach(() => {
  open();
  // no bridge health and no move plan: the rows come from the facts given
  fetchSpy = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async () => new Response(null, { status: 503 }), { preconnect: () => {} }));
});
afterEach(async () => {
  await page.close();
  fetchSpy.mockRestore();
  for (const [key, descriptor] of saved) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
});

const facts: HerdrRuntimeFacts = { serving: "herdr-core", source: "detected", tui: { installed: false, running: false }, app_installed: true, switch_to: null, locked: "desktop" };

/** the desktop app's session bridge (apps/desktop/src/preload.ts ovisSession) answering `state`, and the switches asked of it */
async function shown(state: { session: string; offered: boolean; failed: boolean }, switched = true) {
  const asked: string[] = [];
  const read = Promise.resolve(state);
  Object.defineProperty(page.window, "ovisSession", { configurable: true, value: {
    state: () => read,
    share: async () => { asked.push("share"); return { switched }; },
  } });
  await page.render(
    <SettingsProvider>
      <RuntimeFacts version="0.1.23" runtime="herdr-core" core={{ version: "0.1.23", session: state.session, running: true }} facts={facts} bootId={null} onOpenPane={() => {}} />
    </SettingsProvider>,
  );
  await act(async () => { await read; });
  return asked;
}

const dialog = () => page.container.ownerDocument.querySelector<HTMLElement>('[role="alertdialog"]');
async function click(element: { click(): void } | null): Promise<void> {
  expect(element).not.toBeNull();
  await act(async () => { element!.click(); });
}

test("offers an install on the app's own session the switch to the shared one, and switches only once confirmed", async () => {
  const asked = await shown({ session: "ovis", offered: true, failed: false });
  await click(page.container.querySelector<HTMLElement>("button[data-shared-session]"));
  expect({ dialog: dialog() !== null, asked }).toEqual({ dialog: true, asked: [] });
  await click(dialog()!.querySelector<HTMLElement>(".btn-danger"));
  expect(asked).toEqual(["share"]);
});

test("offers nothing where the app is on the shared session already", async () => {
  await shown({ session: "default", offered: false, failed: false });
  expect(page.container.querySelector("[data-shared-session]")).toBeNull();
});

test("says so where the switch did not happen, now or on the last try", async () => {
  await shown({ session: "ovis", offered: true, failed: false }, false);
  expect(page.container.querySelector("[data-shared-session-failed]")).toBeNull();
  await click(page.container.querySelector<HTMLElement>("button[data-shared-session]"));
  await click(dialog()!.querySelector<HTMLElement>(".btn-danger"));
  expect(page.container.querySelector("[data-shared-session-failed]")).not.toBeNull();
  await page.close();
  open();
  await shown({ session: "ovis", offered: true, failed: true });
  expect(page.container.querySelector("[data-shared-session-failed]")).not.toBeNull();
});
