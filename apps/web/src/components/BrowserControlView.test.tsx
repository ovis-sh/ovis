import { afterEach, beforeEach, expect, it } from "bun:test";
import { act } from "react";
import type { ControlFrame, ControlState, PageDialog, PersonInput } from "../../../../packages/protocol/browser-control.ts";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { BrowserControlView } from "./BrowserControlView.tsx";

let page: Page;
beforeEach(() => { page = openPage("http://127.0.0.1:7317/"); });
afterEach(() => page.close());

const control: ControlState["control"] = {
  panel_id: "bp_1", machine_id: "local", runs_in: "pc", profile: "agent", agent: { tab_id: "w1:t1", pane_id: "w1:p1" }, target_id: "page-1", holder: "agent",
  url: "https://example.com/", title: "Example", last_action: null, started_at: 1,
};

it("says what the agent asks where it handed the page over, and gives it back with the same button as ever", async () => {
  let back = 0;
  const held: ControlState["control"] = { ...control!, holder: "person", last_action: { by: "agent", kind: "hand-over", reason: "Check it, then press Apply", at: 1 } };
  await page.render(<SettingsProvider><BrowserControlView state={{ seq: 1, control: held, frame: null }} onInput={() => undefined} onHandBack={() => { back += 1; }} /></SettingsProvider>);
  expect(page.one(".browser-control-action").textContent).toBe("The agent handed you the page: “Check it, then press Apply”");
  await act(async () => { page.one(".browser-control-back").click(); });
  expect(back).toBe(1);
});

it("draws the page in its own proportions, as a window of the new screens may have given it others, and presses where it is pressed", async () => {
  const inputs: PersonInput[] = [];
  const shown = async (frame: ControlFrame | null): Promise<HTMLElement> => {
    await page.render(<SettingsProvider><BrowserControlView state={{ seq: 1, control, frame }} onInput={(input) => inputs.push(input)} onHandBack={() => undefined} /></SettingsProvider>);
    return page.one(".browser-control-page");
  };
  expect((await shown(null)).style.aspectRatio.replaceAll(" ", "")).toBe("1280/800");
  const box = await shown({ data: "data:image/jpeg;base64,", width: 700, height: 500 });
  expect(box.style.aspectRatio.replaceAll(" ", "")).toBe("700/500");
  box.getBoundingClientRect = () => new DOMRect(0, 0, 350, 250);
  await act(async () => { box.dispatchEvent(new page.window.PointerEvent("pointerdown", { bubbles: true, button: 0, clientX: 175, clientY: 125, pointerType: "touch" }) as unknown as Event); });
  // the middle of it, on a page that has 1280 by 800 for this panel
  expect(inputs).toEqual([{ kind: "click", x: 640, y: 400 }]);
});

it("lets the window in front of the page be closed while there is one, and waits for its picture", async () => {
  const inputs: PersonInput[] = [], shown = (window: boolean) => page.render(<SettingsProvider><BrowserControlView state={{ seq: 1, control: { ...control!, window }, frame: null }} onInput={(input) => inputs.push(input)} onHandBack={() => undefined} /></SettingsProvider>);
  await shown(false);
  expect([page.container.querySelectorAll(".browser-control-window").length, page.one(".browser-control-page").textContent]).toEqual([0, "Starting the agent's browser…"]);
  await shown(true);
  expect(page.one(".browser-control-page").textContent).toBe("Loading…");
  await act(async () => { page.one(".browser-control-window").click(); });
  expect(inputs).toEqual([{ kind: "close-window" }]);
});

it("has whoever types into the page answer its dialog with the keyboard, and type there again after it, and nobody else", async () => {
  const inputs: PersonInput[] = [], shown = (dialog?: PageDialog) => page.render(<SettingsProvider><input id="elsewhere" /><BrowserControlView state={{ seq: 1, control: { ...control!, ...(dialog && { dialog }) }, frame: null }} onInput={(input) => inputs.push(input)} onHandBack={() => undefined} /></SettingsProvider>);
  const focused = (): string => { const { activeElement: at } = page.window.document; return at?.id || at?.textContent || at?.localName || ""; }, asks = { from: "shop.example", says: "Your name?" };
  await shown();
  const field = page.one<HTMLTextAreaElement>(".browser-control-page textarea");
  field.focus();
  await shown({ ...asks, id: "1", kind: "prompt", value: "Kim" });
  expect(focused()).toBe("input");
  await shown({ ...asks, id: "2", kind: "confirm" });
  expect(focused()).toBe("OK");
  // a key that is down since before it came
  const again = new page.window.KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: "Enter", repeat: true });
  await act(async () => { page.window.document.activeElement!.dispatchEvent(again); });
  expect(again.defaultPrevented).toBe(true);
  await shown();
  expect([page.window.document.activeElement === (field as unknown), inputs]).toEqual([true, []]);
  // an input method that writes there still is not cut short, and whoever is somewhere else stays there
  field.value = "ㅎ";
  await shown({ ...asks, id: "3", kind: "confirm" });
  expect(focused()).toBe("textarea");
  page.one("#elsewhere").focus();
  await shown({ ...asks, id: "4", kind: "confirm" });
  await shown();
  expect(focused()).toBe("elsewhere");
});

it("shows the dialog of the page as the page's words, whoever has it, and answers that one by a press of a person", async () => {
  const inputs: PersonInput[] = [], shown = async (dialog: PageDialog | undefined): Promise<(string | null)[]> => {
    await page.render(<SettingsProvider><BrowserControlView state={{ seq: 1, control: { ...control!, ...(dialog && { dialog }) }, frame: null }} onInput={(input) => inputs.push(input)} onHandBack={() => undefined} /></SettingsProvider>);
    return [...page.container.querySelectorAll(".browser-control-dialog :is(p, button)")].map((part) => part.textContent);
  };
  const press = (name: string): Promise<void> => act(async () => { [...page.container.querySelectorAll<HTMLButtonElement>(".browser-control-dialog button")].find((button) => button.textContent === name)!.click(); });
  const asks = { id: "1", from: "shop.example", says: "Pay 30?" };
  expect(await shown(undefined)).toEqual([]);
  expect(await shown({ ...asks, kind: "confirm" })).toEqual(["shop.example says", "Pay 30?", "Cancel", "OK"]);
  await press("Cancel");
  await press("OK");
  expect(await shown({ ...asks, id: "2", kind: "alert", from: "" })).toEqual(["This page says", "Pay 30?", "OK"]);
  expect(await shown({ ...asks, id: "3", kind: "leave", says: "" })).toEqual(["shop.example says", "Leave this page? What you wrote there may be lost.", "Stay on the page", "Leave the page"]);
  await press("Leave the page");
  await shown({ ...asks, id: "4", kind: "prompt", value: "Kim" });
  expect(page.one<HTMLInputElement>(".browser-control-dialog input").value).toBe("Kim");
  await press("OK");
  expect(inputs).toEqual([
    { kind: "answer-dialog", dialog: "1", accept: false }, { kind: "answer-dialog", dialog: "1", accept: true }, { kind: "answer-dialog", dialog: "3", accept: true }, { kind: "answer-dialog", dialog: "4", accept: true, text: "Kim" },
  ]);
});
