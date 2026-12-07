import { expect, test } from "bun:test";
import { TELEMETRY_COUNTERS } from "./telemetry.ts";

test("allows each PC open way as a daily counter", () => {
  expect(TELEMETRY_COUNTERS).toEqual(expect.arrayContaining([
    "open_by_account_key",
    "open_by_saved_pairing",
    "open_by_saved_fallback",
    "open_by_join",
  ]));
});
