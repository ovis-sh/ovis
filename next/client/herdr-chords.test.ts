import { expect, it } from "bun:test";
import { resolveHerdrKeys } from "../../packages/protocol/herdr-keys.ts";
import { isChord, mapOf } from "./herdr-chords.ts";

const key = (key: string, code: string, held: object = {}): KeyboardEvent => ({ key, code, ctrlKey: false, altKey: false, metaKey: false, shiftKey: false, ...held }) as KeyboardEvent;
const acts = (keys: object, event: KeyboardEvent): (string | number | null)[] => mapOf(resolveHerdrKeys(keys))!.bindings.filter(({ chord }) => isChord(chord, event)).flatMap(({ action, index }) => [action, index]);

it("knows a letter and a digit by their place where the keyboard types Hangul or a sign there, and a sign by what is typed", () => {
  expect(acts({}, key("ㅊ", "KeyC"))).toEqual(["new_tab", null]);
  expect(acts({}, key("ㅆ", "KeyT", { shiftKey: true }))).toEqual(["rename_tab", null]);
  expect(acts({}, key("&", "Digit1"))).toEqual(["switch_tab", 1]);
  expect(acts({}, key("?", "Slash", { shiftKey: true }))).toEqual(["help", null]);
  expect(acts({}, key("?", "KeyM", { shiftKey: true }))).toEqual(["help", null]);
  expect(acts({}, key("c", "KeyC", { ctrlKey: true }))).toEqual([]);
});

it("takes every prefix of the config, and a key of it only where it was moved to", () => {
  const { prefixes, bindings } = mapOf(resolveHerdrKeys({ prefix: "ctrl+a", extra_prefixes: ["ctrl+space"], new_tab: "prefix+t", split_vertical: "" }))!;
  expect([["a", "KeyA"], [" ", "Space"], ["b", "KeyB"]].map(([typed, code]) => prefixes.some((prefix) => isChord(prefix, key(typed!, code!, { ctrlKey: true }))))).toEqual([true, true, false]);
  expect(["new_tab", "split_vertical", "zoom"].map((action) => bindings.filter((one) => one.action === action).map(({ chord }) => chord.key))).toEqual([["t"], [], ["z"]]);
});
