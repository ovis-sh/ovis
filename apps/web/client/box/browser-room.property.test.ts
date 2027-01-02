import { expect, test } from "bun:test";
import { fc } from "../../../../packages/protocol/property.test-helpers.ts";
import { into, MOST_PX, roomIn, type Shown, SIZES } from "./browser-room.ts";

const sides = fc.record({ clientWidth: fc.integer({ min: 1, max: 3_000 }), clientHeight: fc.integer({ min: 1, max: 3_000 }) });
const shown = fc.constantFrom<Shown>(...SIZES), dots = fc.constantFrom(1, 1.25, 1.5, 2, 3);

test("a page that is shown smaller has more room, as much as its PC takes, and in the shape of its box", () => {
  fc.assert(fc.property(sides, shown, dots, (box, shown, dots) => {
    const usual = roomIn(box, 1, dots, 2), room = roomIn(box, shown, dots, 2), by = into(box, shown);
    expect(room.width).toBeGreaterThanOrEqual(usual.width);
    expect(room.height).toBeGreaterThanOrEqual(usual.height);
    expect(room.sharpness).toBeLessThanOrEqual(usual.sharpness);
    // thin lines are there as they are usually
    expect(room.sharpness).toBeGreaterThanOrEqual(Math.min(1, usual.sharpness));
    for (const side of [room.width, room.height]) expect(side).toBeLessThanOrEqual(MOST_PX);
    // a narrow and high box has the page smaller as it is, and that may be as much as there can be
    if (Math.max(box.clientWidth, box.clientHeight) * into(box, 1) > MOST_PX) return;
    expect(Math.abs(room.width - box.clientWidth * by)).toBeLessThanOrEqual(1);
    expect(Math.abs(room.height - box.clientHeight * by)).toBeLessThanOrEqual(1);
  }));
  // a sign-in of 720 pixels that a site put 472 from the left
  const box = { clientWidth: 1_056, clientHeight: 1_010 };
  expect(roomIn(box, 1, 1, 2)).toEqual({ width: 1_056, height: 1_010, sharpness: 1 });
  expect(roomIn(box, 0.67, 1, 2)).toEqual({ width: 1_576, height: 1_507, sharpness: 1 });
});
