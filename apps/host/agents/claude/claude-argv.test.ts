import { expect, it } from "bun:test";
import { claudeFedByProgram, claudePrints } from "./claude-argv.ts";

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

it.each<[string[], boolean]>([
  [["claude", "-p", "hi"], true], [["claude", "--model", "opus", "--print"], true], [["node", "/x/cli.js", "-p"], true],
  [["claude"], false], [["claude", "--", "-p"], false], [["claude", "--append-system-prompt", "-p"], false], [[], false],
])("reads whether %j prints and exits", (argv, expected) => {
  expect(claudePrints(argv)).toBe(expected);
});
