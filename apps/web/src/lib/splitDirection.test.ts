import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { openPage, type Page } from "./page.fixture.ts";
import { paneSplitDirection, splitDirectionFor } from "./splitDirection.ts";

describe("splitDirectionFor", () => {
  it("splits right when both halves keep 80 columns", () => {
    expect(splitDirectionFor(1600, 8)).toBe("right");
    expect(splitDirectionFor(1280, 8)).toBe("right");
  });

  it("splits down when a half would fall under 80 columns", () => {
    expect(splitDirectionFor(1279, 8)).toBe("down");
    expect(splitDirectionFor(900, 7.8)).toBe("down");
  });

  it("splits right, as before, when the pane cannot be measured", () => {
    expect(splitDirectionFor(0, 8)).toBe("right");
    expect(splitDirectionFor(1000, 0)).toBe("right");
  });
});

describe("paneSplitDirection", () => {
  let page: Page;
  beforeEach(() => { page = openPage(); });
  afterEach(() => page.close());

  const frame = (paneId: string, width: number, font?: { family: string; size: number }, into: HTMLElement = page.container): void => {
    const section = document.createElement("section");
    section.dataset["layoutPane"] = paneId;
    section.getBoundingClientRect = () => ({ width, height: 600 }) as DOMRect;
    if (font) {
      const layer = document.createElement("div");
      layer.className = "ghostty-layer";
      Object.assign(layer.style, { fontFamily: font.family, fontSize: `${font.size}px` });
      section.append(layer);
    }
    into.append(section);
  };

  it("reads the pane's frame and the font its terminal draws in", () => {
    frame("w1:p1", 2000, { family: "Mono", size: 20 });
    frame("w1:p2", 1200, { family: "Mono", size: 20 });
    const measure = (_family: string, size: number) => ({ width: size / 2, height: size });
    expect(paneSplitDirection("w1:p1", document, measure)).toBe("right");
    expect(paneSplitDirection("w1:p2", document, measure)).toBe("down");
  });

  it("measures a pane with no terminal yet at the default font size", () => {
    frame("w1:p3", 1100);
    const sizes: number[] = [];
    expect(paneSplitDirection("w1:p3", document, (_family, size) => { sizes.push(size); return { width: 8, height: 16 }; })).toBe("down");
    expect(sizes).toEqual([13]);
  });

  it("reads the frame in the given half when another PC's half shows a pane with the same id", () => {
    const narrow = document.createElement("div");
    const wide = document.createElement("div");
    page.container.append(narrow, wide);
    frame("w1:p1", 600, undefined, narrow);
    frame("w1:p1", 1600, undefined, wide);
    const measure = () => ({ width: 8, height: 16 });
    expect(paneSplitDirection("w1:p1", wide, measure)).toBe("right");
    expect(paneSplitDirection("w1:p1", narrow, measure)).toBe("down");
  });

  it("splits right for a pane that is not on screen", () => {
    expect(paneSplitDirection("w9:p9", document, () => ({ width: 8, height: 16 }))).toBe("right");
  });
});
