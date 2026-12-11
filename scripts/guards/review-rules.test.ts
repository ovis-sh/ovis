import { describe, expect, it } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript-api";
import { read, repo } from "../source-scan.ts";

/**
 * .coderabbit.yaml gives reviewers prose rules per path. Each sentence of them is either held by a named test or marked
 * review-only with the reason no check can hold it, in .github/review-rules.json, so a prose rule never stands in for a
 * check unannounced.
 */
const CONFIG = ".coderabbit.yaml";
const MAP = ".github/review-rules.json";

type Rule = { path: string; rule: string };
type Entry = Rule & { check?: unknown; "review-only"?: unknown };

function ruleSentences(yaml: string): Rule[] {
  const config = Bun.YAML.parse(yaml) as { reviews?: { path_instructions?: { path: string; instructions: string }[] } };
  return (config.reviews?.path_instructions ?? []).flatMap(({ path, instructions }) =>
    instructions.replace(/\s+/g, " ").trim().split(/(?<=[.!?])\s+(?=[A-Z])/).map((rule) => ({ path, rule })));
}

/** The calls of `it`, `test` and `describe` (`it.skipIf(c)(...)` and `it.each(rows)(...)` included) by the name they are under. */
function testKind(callee: ts.Expression): string | undefined {
  let node: ts.Expression = callee;
  while (ts.isPropertyAccessExpression(node) || ts.isCallExpression(node)) node = node.expression;
  return ts.isIdentifier(node) && ["it", "test", "describe"].includes(node.text) ? node.text : undefined;
}

/**
 * Every test of `source` by its full name, its describe names then its own joined by " > ", and by its own name alone.
 * A name built at run time (a template with a substitution) is none: no check can name it exactly.
 */
function testNames(source: string, fileName: string): Set<string> {
  const names = new Set<string>();
  const visit = (node: ts.Node, under: string[]): void => {
    if (ts.isCallExpression(node)) {
      const kind = testKind(node.expression);
      const first = node.arguments[0];
      const name = first && (ts.isStringLiteral(first) || ts.isNoSubstitutionTemplateLiteral(first)) ? first.text : undefined;
      if (kind !== undefined && name !== undefined) {
        if (kind !== "describe") {
          names.add([...under, name].join(" > "));
          names.add(name);
          return;
        }
        for (const argument of node.arguments.slice(1)) visit(argument, [...under, name]);
        return;
      }
    }
    ts.forEachChild(node, (child) => visit(child, under));
  };
  visit(ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true), []);
  return names;
}

function mapProblems(rules: Rule[], entries: Entry[], tests: (file: string) => Set<string> | undefined): string[] {
  const key = ({ path, rule }: Rule): string => JSON.stringify([path, rule]);
  const said = new Set(rules.map(key));
  const mapped = new Map<string, number>();
  const problems: string[] = [];
  for (const rule of rules) {
    if (!entries.some((entry) => key(entry) === key(rule))) {
      problems.push(`${rule.path}: "${rule.rule}" is in ${CONFIG} but not in ${MAP}: add an entry for it with a check or a review-only reason (a reworded rule needs its entry's rule reworded the same way).`);
    }
  }
  for (const entry of entries) {
    const where = `${entry.path}: "${entry.rule}"`;
    mapped.set(key(entry), (mapped.get(key(entry)) ?? 0) + 1);
    if (mapped.get(key(entry)) === 2) problems.push(`${where} has two entries in ${MAP}: keep one.`);
    if (!said.has(key(entry))) problems.push(`${where} is in ${MAP} but no longer in ${CONFIG}: remove the entry, or reword its rule to the sentence as ${CONFIG} writes it.`);
    const extra = Object.keys(entry).filter((name) => !["path", "rule", "check", "review-only"].includes(name));
    if (extra.length) problems.push(`${where} has ${extra.join(", ")}, which ${MAP} does not read: an entry holds path, rule, and a check or a review-only reason.`);
    const check = entry.check;
    const reason = entry["review-only"];
    const filled = (value: unknown): boolean => typeof value === "string" && value.trim() !== "";
    if (check !== undefined && reason !== undefined) {
      problems.push(`${where} has both a check and a review-only reason: keep the check if it holds the rule, else the reason.`);
      continue;
    }
    if (reason !== undefined) {
      if (!filled(reason)) problems.push(`${where} is review-only with no reason: say in one line why no check can hold it.`);
      continue;
    }
    if (!filled(check)) {
      problems.push(`${where} needs a check ("<test file> > <test name>") that fails when the rule is broken, or a review-only reason.`);
      continue;
    }
    const [file, ...name] = (check as string).split(" > ");
    if (name.length === 0) {
      problems.push(`${where}: its check "${check as string}" names no test: write "<test file> > <test name>", with any describe names before the test's own.`);
      continue;
    }
    const names = tests(file!);
    if (names === undefined) problems.push(`${where}: its check names ${file}, which does not exist: name the test file that holds the rule, from the repository root.`);
    else if (!names.has(name.join(" > "))) problems.push(`${where}: its check names "${name.join(" > ")}", which ${file} has no test called: name a test as its it or test call writes it, after any describe names, joined by " > ".`);
  }
  return problems;
}

const repositoryTests = (file: string): Set<string> | undefined => (existsSync(join(repo, file)) ? testNames(read(file), file) : undefined);

it(`maps every rule sentence of ${CONFIG} to a test that exists, or marks it review-only with a reason`, () => {
  const rules = ruleSentences(read(CONFIG));
  // one sentence at least for each block: a parse that found none would map nothing and pass
  expect(rules.length).toBeGreaterThanOrEqual((Bun.YAML.parse(read(CONFIG)) as { reviews: { path_instructions: unknown[] } }).reviews.path_instructions.length);
  expect(mapProblems(rules, JSON.parse(read(MAP)) as Entry[], repositoryTests)).toEqual([]);
});

describe("planted", () => {
  const yaml = (blocks: Record<string, string>): string =>
    `reviews:\n  path_instructions:\n${Object.entries(blocks).map(([path, text]) => `    - path: '${path}'\n      instructions: >-\n        ${text}\n`).join("")}`;
  const WEB = "apps/web/src/**";
  const FILE = "apps/web/src/lib/x.test.ts";
  const SOURCE = [
    `it("refuses typing while closed", () => {});`,
    `describe("the pane", () => { describe.skipIf(false)("read-only", () => { it.each([1])("takes no keys", () => {}); }); });`,
    "const n = 2;",
    "test(`runs ${n} times`, () => {});",
  ].join("\n");
  const tests = (file: string): Set<string> | undefined => (file === FILE ? testNames(SOURCE, file) : undefined);
  const config = yaml({ [WEB]: "Never queue input. Render with term.write. Keep panes read-only; ended ones too." });
  const held = (rule: string, check = `${FILE} > refuses typing while closed`): Entry => ({ path: WEB, rule, check });
  const good: Entry[] = [
    held("Never queue input."),
    { path: WEB, rule: "Render with term.write.", "review-only": "Only a browser shows how output was drawn." },
    held("Keep panes read-only; ended ones too.", `${FILE} > the pane > read-only > takes no keys`),
  ];

  it("splits a block into its sentences, past a dotted name and a semicolon", () => {
    expect(ruleSentences(config).map(({ rule }) => rule)).toEqual(["Never queue input.", "Render with term.write.", "Keep panes read-only; ended ones too."]);
    expect(mapProblems(ruleSentences(config), good, tests)).toEqual([]);
  });

  it("fails a rule reworded in the YAML, with both halves of the fix", () => {
    const reworded = yaml({ [WEB]: "Never buffer input. Render with term.write. Keep panes read-only; ended ones too." });
    expect(mapProblems(ruleSentences(reworded), good, tests)).toEqual([
      `${WEB}: "Never buffer input." is in ${CONFIG} but not in ${MAP}: add an entry for it with a check or a review-only reason (a reworded rule needs its entry's rule reworded the same way).`,
      `${WEB}: "Never queue input." is in ${MAP} but no longer in ${CONFIG}: remove the entry, or reword its rule to the sentence as ${CONFIG} writes it.`,
    ]);
  });

  it("fails a rule added to the YAML, or removed from it, until the map follows", () => {
    const added = yaml({ [WEB]: "Never queue input. Render with term.write. Keep panes read-only; ended ones too. Preserve IME input." });
    expect(mapProblems(ruleSentences(added), good, tests)).toEqual([`${WEB}: "Preserve IME input." is in ${CONFIG} but not in ${MAP}: add an entry for it with a check or a review-only reason (a reworded rule needs its entry's rule reworded the same way).`]);
    const removed = yaml({ [WEB]: "Never queue input. Render with term.write." });
    expect(mapProblems(ruleSentences(removed), good, tests)).toEqual([`${WEB}: "Keep panes read-only; ended ones too." is in ${MAP} but no longer in ${CONFIG}: remove the entry, or reword its rule to the sentence as ${CONFIG} writes it.`]);
  });

  it("reads a sentence under another path as another rule", () => {
    const moved = good.map((entry) => (entry.rule === "Never queue input." ? { ...entry, path: "apps/host/**" } : entry));
    expect(mapProblems(ruleSentences(config), moved, tests)).toHaveLength(2);
  });

  it("fails a check whose file is not there, or whose test that file does not have", () => {
    const at = (check: string): Entry[] => [held("Never queue input.", check), ...good.slice(1)];
    expect(mapProblems(ruleSentences(config), at("apps/web/src/lib/gone.test.ts > refuses typing while closed"), tests)).toEqual([
      `${WEB}: "Never queue input.": its check names apps/web/src/lib/gone.test.ts, which does not exist: name the test file that holds the rule, from the repository root.`,
    ]);
    const missing = (name: string) => `${WEB}: "Never queue input.": its check names "${name}", which ${FILE} has no test called: name a test as its it or test call writes it, after any describe names, joined by " > ".`;
    for (const name of ["refuses typing while open", "the pane", "the pane > takes no keys", "other > refuses typing while closed", "runs 2 times", "runs ${n} times"]) {
      expect(mapProblems(ruleSentences(config), at(`${FILE} > ${name}`), tests)).toEqual([missing(name)]);
    }
    expect(mapProblems(ruleSentences(config), at(FILE), tests)).toEqual([
      `${WEB}: "Never queue input.": its check "${FILE}" names no test: write "<test file> > <test name>", with any describe names before the test's own.`,
    ]);
  });

  it("takes a nested test by its whole describe path or by its own name", () => {
    for (const check of [`${FILE} > the pane > read-only > takes no keys`, `${FILE} > takes no keys`]) {
      expect(mapProblems(ruleSentences(config), [held("Never queue input.", check), ...good.slice(1)], tests)).toEqual([]);
    }
  });

  it("fails an entry with both a check and a reason, with neither, with an empty one, or with a key it does not read", () => {
    const one = (entry: Entry): string[] => mapProblems(ruleSentences(config), [entry, ...good.slice(1)], tests);
    const where = `${WEB}: "Never queue input."`;
    expect(one({ ...held("Never queue input."), "review-only": "both" })).toEqual([`${where} has both a check and a review-only reason: keep the check if it holds the rule, else the reason.`]);
    expect(one({ path: WEB, rule: "Never queue input." })).toEqual([`${where} needs a check ("<test file> > <test name>") that fails when the rule is broken, or a review-only reason.`]);
    expect(one({ path: WEB, rule: "Never queue input.", check: " " })).toEqual([`${where} needs a check ("<test file> > <test name>") that fails when the rule is broken, or a review-only reason.`]);
    expect(one({ path: WEB, rule: "Never queue input.", "review-only": "" })).toEqual([`${where} is review-only with no reason: say in one line why no check can hold it.`]);
    expect(one({ ...held("Never queue input."), note: "x" } as Entry)).toEqual([`${where} has note, which ${MAP} does not read: an entry holds path, rule, and a check or a review-only reason.`]);
  });

  it("fails a rule mapped twice", () => {
    expect(mapProblems(ruleSentences(config), [...good, good[0]!], tests)).toEqual([`${WEB}: "Never queue input." has two entries in ${MAP}: keep one.`]);
  });
});
