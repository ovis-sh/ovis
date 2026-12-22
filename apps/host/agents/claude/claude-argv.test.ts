import { expect, it } from "bun:test";
import { claudeFedByProgram } from "./claude-argv.ts";

it.each<[boolean, string[] | null]>([
  [true, ["claude", "--output-format", "stream-json", "--verbose", "--input-format", "stream-json", "--model=x"]],
  [true, ["claude", "--input-format=stream-json"]],
  [false, ["claude"]],
  [false, ["claude", "-p", "--output-format", "stream-json"]],
  [false, ["claude", "--input-format", "text"]],
  [false, ["claude", "--", "--input-format", "stream-json"]],
  [false, null],
])("answers %p for a Claude fed by another program: %j", (fed, argv) => {
  expect(claudeFedByProgram(argv)).toBe(fed);
});
