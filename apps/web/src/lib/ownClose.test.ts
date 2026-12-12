import { describe, expect, it } from "bun:test";
import { closedHere, closingPaneHere, keyboardAfterClose, OWN_CLOSE_HOLD_MS } from "./ownClose.ts";

describe("a pane close this device asked for", () => {
  it("is remembered from the request, for that pane of that PC alone", async () => {
    let answer = (): void => {};
    const request = closingPaneHere("local", "own:p1", new Promise<void>((resolve) => { answer = resolve; }));
    expect(closedHere("local", "own:p1")).toBe(true);
    expect(closedHere("local", "own:p2")).toBe(false);
    expect(closedHere("remote", "own:p1")).toBe(false);
    expect(closedHere("local", null)).toBe(false);
    answer();
    await request;
    expect(closedHere("local", "own:p1")).toBe(true);
  });

  it("leaves no mark when the close is refused", async () => {
    const refused = new Error("refused");
    await expect(closingPaneHere("local", "own:p3", Promise.reject(refused))).rejects.toBe(refused);
    expect(closedHere("local", "own:p3")).toBe(false);
  });

  it("is forgotten once the hold is over, counted again from the answer", async () => {
    let clock = 1_000;
    let answer = (): void => {};
    const request = closingPaneHere("local", "own:p4", new Promise<void>((resolve) => { answer = resolve; }), () => clock);
    expect(closedHere("local", "own:p4", clock + OWN_CLOSE_HOLD_MS - 1)).toBe(true);
    expect(closedHere("local", "own:p4", clock + OWN_CLOSE_HOLD_MS)).toBe(false);
    clock += OWN_CLOSE_HOLD_MS;
    answer();
    await request;
    expect(closedHere("local", "own:p4", clock + OWN_CLOSE_HOLD_MS - 1)).toBe(true);
    expect(closedHere("local", "own:p4", clock + OWN_CLOSE_HOLD_MS)).toBe(false);
  });
});

describe("the keyboard after a pane closed", () => {
  const body = { tagName: "BODY" } as Element as HTMLElement;
  const elsewhere = { tagName: "BUTTON" } as Element;

  it("goes to the next pane when this device closed the pane and the focus went with it", () => {
    expect(keyboardAfterClose(true, { activeElement: body, body })).toBe(true);
    expect(keyboardAfterClose(true, { activeElement: null, body })).toBe(true);
  });

  it("stays where it is when the focus is somewhere else", () => {
    expect(keyboardAfterClose(true, { activeElement: elsewhere, body })).toBe(false);
  });

  it("is not given to a pane picked after a close nobody here asked for", () => {
    expect(keyboardAfterClose(false, { activeElement: body, body })).toBe(false);
    expect(keyboardAfterClose(false, { activeElement: null, body })).toBe(false);
  });
});
