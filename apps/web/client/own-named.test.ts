import { expect, test } from "bun:test";
import { named } from "./own-named.ts";

test("what is said of their Chrome is said of another browser of theirs, but for the button of Chrome's store", () => {
  expect(named("The Chrome on macbook shows its store. Press “Add to Chrome”.", "Aside")).toBe("The Aside on macbook shows its store. Press “Add to Chrome”.");
  expect(named("‘Chrome에 추가’를 누르세요. 내 Chrome", "Aside")).toBe("‘Chrome에 추가’를 누르세요. 내 Aside");
  expect(named("macbook에 있는 내 Chrome이에요. 그 Chrome이 열리면, Chrome은", "Aside")).toBe("macbook에 있는 내 Aside예요. 그 Aside가 열리면, Aside는");
  expect(named("My Chrome", undefined)).toBe("My Chrome");
});
