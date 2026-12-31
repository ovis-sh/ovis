import { expect, it } from "bun:test";
import { fc } from "../../../packages/protocol/property.test-helpers.ts";
import { Steps } from "./labels-edit.ts";
import { labelOf, NO_PICTURES } from "./labels.ts";

it("undo and redo keep a picture change separate from typing on both sides (#8997)", () => {
  const words = fc.string({ unit: fc.constantFrom("a", " ", "한", "🙂"), minLength: 1, maxLength: 12 });
  fc.assert(fc.property(words, words, fc.integer({ min: 1, max: 99 }), (before, after, n) => {
    const steps = new Steps(), file = new File(["picture"], "a.png"), pictures = new Map([[n, file]]);
    const type = (start: string, letters: string): void => {
      let text = start;
      for (const letter of letters) {
        const from = text.length;
        text += letter;
        steps.add(text, NO_PICTURES, "insertText", { from, to: from, end: text.length });
      }
    };
    steps.begin("", NO_PICTURES);
    type("", before);
    expect(steps.pictureStep(-1)).toBeUndefined();
    const labelled = before + labelOf(n);
    steps.add(labelled, pictures);
    steps.add(before, NO_PICTURES);
    steps.add(before, NO_PICTURES); // a second input event for the same deletion
    type(before, after);
    const turn = (by: -1 | 1, to: string): void => {
      expect(steps.pictureStep(by)).toBe(to);
      expect(steps.go(to, by)).toEqual(to === labelled ? pictures : NO_PICTURES);
    };
    for (const text of [before, labelled, before, ""]) turn(-1, text);
    expect(steps.pictureStep(-1)).toBeNull();
    for (const text of [before, labelled, before, before + after]) turn(1, text);
    turn(-1, before);
    turn(-1, labelled);
    turn(-1, before);
    type(before, "new");
    expect(steps.pictureStep(1)).toBeNull();
    steps.begin("", NO_PICTURES);
    expect(steps.pictureStep(-1)).toBeUndefined();
  }), { examples: [["Make like this ", "more", 1]] });
});
