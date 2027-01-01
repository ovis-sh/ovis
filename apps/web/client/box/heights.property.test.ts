import { expect, test } from "bun:test";
import { fc } from "../../../../packages/protocol/property.test-helpers.ts";
import type { Open } from "./open.ts";

// what the settings read of a browser while they load
Object.assign(globalThis, { matchMedia: globalThis.matchMedia ?? (() => ({ matches: false })), window: globalThis.window ?? globalThis, document: globalThis.document ?? Object.assign(new EventTarget(), { activeElement: null, querySelector: () => null }) });
const { partsOf, withShare } = await import("./heights.ts"), { withFront, withOpen } = await import("./with-open.ts");

const FILE = { pane: "p", at: "file/a" }, WEB = { pane: "p", at: "web/-" };
const sum = (of: readonly number[]): number => of.reduce((sum, one) => sum + one, 0);
/** What stands in sight from the top down, and how high. */
const seen = (all: readonly Open[]): (readonly [string, number])[] => partsOf(all).map(({ box, part }) => [box.at, Number(part.toFixed(6))]);

type Step = { open: string } | { close: number } | { pin: number } | { front: number } | { draw: number; share: number };
const nth = fc.nat({ max: 9 }), step: fc.Arbitrary<Step> = fc.oneof(
  fc.record({ open: fc.constantFrom("file/a", "file/b", "file/c", "changes", "web/-", "helper/x") }), fc.record({ close: nth }), fc.record({ pin: nth }), fc.record({ front: nth }),
  fc.record({ draw: nth, share: fc.double({ min: 0.05, max: 0.95, noNaN: true }) }),
);
/** As boxes.tsx does it; what nobody drew is the same list as before. */
function after(all: readonly Open[], step: Step): readonly Open[] {
  if ("open" in step) return withOpen(all, { pane: "p", at: step.open });
  const one = <T>(of: readonly T[], at: number): T | undefined => of[at % (of.length || 1)];
  if ("draw" in step) { const above = one(partsOf(all), step.draw); return above ? withShare(all, above.box.id, step.share) : all; }
  const box = one(all, "close" in step ? step.close : "pin" in step ? step.pin : step.front);
  if (!box) return all;
  return "close" in step ? all.filter((one) => one !== box) : "front" in step ? withFront(all, box.id) : all.map((one) => one === box ? { ...one, pinned: !one.pinned, tall: undefined } : one);
}

test("whatever was opened, closed, pinned and drawn: the boxes in sight have all of the height, and a line that is drawn moves for its two alone", () => {
  fc.assert(fc.property(fc.array(step, { maxLength: 25 }), (steps) => {
    let all: readonly Open[] = [];
    for (const step of steps) {
      const before = partsOf(all);
      all = after(all, step);
      const now = partsOf(all), parts = now.map(({ part }) => part);
      if (now.length > 0) expect(sum(parts)).toBeCloseTo(now.length, 6);
      for (const part of parts) expect(part).toBeGreaterThan(0);
      if ("front" in step) expect(parts).toEqual(before.map(({ part }) => part));
      if (!("draw" in step) || now.length === 0) continue;
      const at = step.draw % now.length;
      expect(now.map(({ box }) => box.id)).toEqual(before.map(({ box }) => box.id));
      for (const [i, { part }] of before.entries()) if (at === before.length - 1 || (i !== at && i !== at + 1)) expect(parts[i]!).toBeCloseTo(part, 6);
      if (at < now.length - 1) expect(parts[at]! / (parts[at]! + parts[at + 1]!)).toBeCloseTo(step.share, 6);
    }
  }));
});

test("one that is closed and opened again is as high as it was, and so is the place of the tabs whichever file is in sight", () => {
  const two = withOpen(withOpen([], FILE), WEB);
  expect(seen(two)).toEqual([["file/a", 1], ["web/-", 1]]);
  const drawn = withShare(two, two[0]!.id, 0.25);
  expect(seen(drawn)).toEqual([["file/a", 0.5], ["web/-", 1.5]]);
  const alone = drawn.filter(({ at }) => at !== WEB.at);
  expect(seen(alone)).toEqual([["file/a", 1]]);
  expect(seen(withOpen(alone, WEB))).toEqual([["file/a", 0.5], ["web/-", 1.5]]);
  expect(seen(withOpen(drawn, { pane: "p", at: "file/b" }))).toEqual([["file/b", 0.5], ["web/-", 1.5]]);
});
