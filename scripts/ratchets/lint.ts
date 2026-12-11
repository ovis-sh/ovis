// The lint script: oxlint on the folders package.json names, with each file's diagnostics of a ceiling category (an
// oxlint category .oxlintrc.json turned on with old violations left) held to its count in that category's record. A
// file above its ceiling, a file the record leaves out with any, and every diagnostic of another rule fail the run.
// The records are ceilings: tighten.ts lowers them, nothing raises them.
//
//   bun scripts/ratchets/lint.ts <oxlint flags> <folders>   what package.json's lint script runs
//   bun scripts/ratchets/lint.ts --measure <category>       prints each file's count in that category, as a record is written
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { repo } from "../source-scan.ts";
import { LINT_CORRECTNESS, lintArguments } from "./measure.ts";

export type Diagnostic = { code: string; filename: string; message: string; severity: string; labels?: { span: { line: number; column: number } }[] };
export type Rule = { scope: string; value: string; category: string };
export type Ceiling = { record: string; category: string };

/** The categories held by a record, each with the record that holds it. */
export const CEILINGS: readonly Ceiling[] = [{ record: LINT_CORRECTNESS, category: "correctness" }];

/** A rule as oxlint names it in a diagnostic's code: `eslint(no-unused-vars)`, `typescript(unbound-method)`. */
const codeOf = (scope: string, value: string): string => `${scope}(${value})`;

/** A rule as .oxlintrc.json names it (`typescript/no-floating-promises`, or a bare eslint rule) in a diagnostic's code. */
const configuredCode = (name: string): string => name.includes("/") ? codeOf(name.slice(0, name.indexOf("/")), name.slice(name.indexOf("/") + 1)) : codeOf("eslint", name);

/**
 * The diagnostic codes of the rules in `category`, less those .oxlintrc.json's `rules` names one by one: a rule turned
 * on by name has no old violations, and stays at none like the rest of lint.
 */
export function ceilingCodes(rules: readonly Rule[], category: string, configured: Iterable<string>): Set<string> {
  const named = new Set([...configured].map(configuredCode));
  return new Set(rules.filter((rule) => rule.category === category).map((rule) => codeOf(rule.scope, rule.value)).filter((code) => !named.has(code)));
}

/** How many of `diagnostics` each file makes among `codes`, a file that makes none left out. */
export function countCodes(diagnostics: readonly Diagnostic[], codes: ReadonlySet<string>): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const { filename, code } of diagnostics) if (codes.has(code)) counts[filename] = (counts[filename] ?? 0) + 1;
  return counts;
}

export type Over = { file: string; count: number; ceiling: number; record: string; diagnostics: Diagnostic[] };

/**
 * What fails: the diagnostics no ceiling holds, and each file whose diagnostics of a held category outnumber its entry
 * in that category's record (no entry is a ceiling of none).
 */
export function judge(diagnostics: readonly Diagnostic[], ceilings: readonly { record: string; codes: ReadonlySet<string>; counts: Readonly<Record<string, number>> }[]): { others: Diagnostic[]; over: Over[] } {
  const others = diagnostics.filter(({ code }) => !ceilings.some(({ codes }) => codes.has(code)));
  const over = ceilings.flatMap(({ record, codes, counts }) => Object.entries(countCodes(diagnostics, codes))
    .filter(([file, count]) => count > (counts[file] ?? 0))
    .map(([file, count]) => ({ file, count, ceiling: counts[file] ?? 0, record, diagnostics: diagnostics.filter((found) => found.filename === file && codes.has(found.code)) })));
  return { others, over };
}

/** The oxlint the checkout at `root` installs: lint runs from the repository's own node_modules. */
function oxlint(args: readonly string[], cwd: string): { stdout: string; stderr: string; exitCode: number } {
  const bin = Bun.which("oxlint", { PATH: join(repo, "node_modules", ".bin") });
  if (bin === null) throw new Error("no oxlint in node_modules/.bin: run bun install");
  const run = Bun.spawnSync([bin, ...args], { cwd, stdout: "pipe", stderr: "pipe" });
  return { stdout: run.stdout.toString(), stderr: run.stderr.toString(), exitCode: run.exitCode };
}

/** Every rule oxlint knows, with its category. */
export function oxlintRules(): Rule[] {
  const run = oxlint(["--rules", "--format", "json"], repo);
  if (run.exitCode !== 0) throw new Error(`oxlint --rules failed: ${run.stderr}`);
  return JSON.parse(run.stdout) as Rule[];
}

/**
 * oxlint's diagnostics for `args` in the checkout at `root`. A run that ends in failure with no diagnostic to show
 * (a bad flag or config, a type-aware run that could not start) throws with what oxlint printed.
 */
export function lintDiagnostics(args: readonly string[], root: string = repo): Diagnostic[] {
  const run = oxlint([...args, "--format", "json"], root);
  let diagnostics: Diagnostic[];
  try {
    diagnostics = (JSON.parse(run.stdout) as { diagnostics: Diagnostic[] }).diagnostics;
  } catch {
    throw new Error(`oxlint printed no report (exit ${run.exitCode}):\n${run.stdout}${run.stderr}`);
  }
  if (run.exitCode !== 0 && diagnostics.length === 0) throw new Error(`oxlint failed with no diagnostic (exit ${run.exitCode}):\n${run.stderr}`);
  return diagnostics;
}

const configuredRules = (root: string): string[] =>
  Object.keys((JSON.parse(readFileSync(join(root, ".oxlintrc.json"), "utf8")) as { rules?: Record<string, unknown> }).rules ?? {});

/** The ceilings of the checkout at `root`, each with the codes it holds and its record's counts. */
export function ceilingsAt(root: string, rules: readonly Rule[] = oxlintRules()): { record: string; codes: Set<string>; counts: Record<string, number> }[] {
  const configured = configuredRules(root);
  return CEILINGS.map(({ record, category }) => ({ record, codes: ceilingCodes(rules, category, configured), counts: JSON.parse(readFileSync(join(root, record), "utf8")) as Record<string, number> }));
}

/** The failure report of a lint run, one line per diagnostic; empty when the run passes. */
export function report({ others, over }: ReturnType<typeof judge>): string[] {
  const line = (found: Diagnostic): string => {
    const at = found.labels?.[0]?.span;
    return `${found.filename}${at ? `:${at.line}:${at.column}` : ""} ${found.code} ${found.message}`;
  };
  return [
    ...others.map(line),
    ...over.flatMap(({ file, count, ceiling, record, diagnostics }) => [
      `${file}: ${count} diagnostics its ceiling in ${record} holds, ceiling ${ceiling}. Fix the one this change added (the file's list follows); never raise ${record}.`,
      ...diagnostics.map((found) => `  ${line(found)}`),
    ]),
  ];
}

/** Lints the checkout at `root` with `args` and gives what fails. */
export function lint(args: readonly string[], root: string = repo): string[] {
  return report(judge(lintDiagnostics(args, root), ceilingsAt(root)));
}

/**
 * Each file's count in `category` as the lint script reads the checkout at `root`, after typecheck: the type-aware rules
 * read the vendor declarations it builds, and give other counts without them.
 */
export function lintCounts(category: string, root: string = repo): Record<string, number> {
  const typecheck = Bun.spawnSync([process.execPath, join(root, "scripts", "typecheck.ts")], { cwd: root, stdout: "pipe", stderr: "pipe" });
  if (typecheck.exitCode !== 0) throw new Error(`typecheck failed, so lint cannot be measured:\n${typecheck.stdout.toString()}${typecheck.stderr.toString()}`);
  const counts = countCodes(lintDiagnostics(lintArguments(readFileSync(join(root, "package.json"), "utf8")), root), ceilingCodes(oxlintRules(), category, configuredRules(root)));
  return Object.fromEntries(Object.entries(counts).sort(([a], [b]) => a.localeCompare(b)));
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (args[0] === "--measure") {
    if (!CEILINGS.some(({ category }) => category === args[1])) throw new Error(`--measure takes a held category: ${CEILINGS.map(({ category }) => category).join(", ")}`);
    console.log(JSON.stringify(lintCounts(args[1]!), null, 2));
  } else {
    const failures = lint(args);
    for (const failure of failures) console.error(failure);
    console.log(failures.length ? `lint: ${failures.length} lines of failures` : "lint: clean (each file at or under its ceiling)");
    process.exit(failures.length ? 1 : 0);
  }
}
