import { describe, expect, it } from "bun:test";
import { resizedGrid } from "./gridResize.ts";

describe("resizedGrid", () => {
  it("is no resize when attaching announces the grid and none was known", () => {
    expect(resizedGrid(null, { cols: 120, rows: 40 })).toBe(false);
  });

  it("is no resize when the grid stays", () => {
    expect(resizedGrid({ cols: 120, rows: 40 }, { cols: 120, rows: 40 })).toBe(false);
  });

  it("is a resize when the columns or the rows change", () => {
    expect(resizedGrid({ cols: 120, rows: 40 }, { cols: 40, rows: 40 })).toBe(true);
    expect(resizedGrid({ cols: 120, rows: 40 }, { cols: 120, rows: 44 })).toBe(true);
  });
});
