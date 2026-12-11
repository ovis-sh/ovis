/**
 * Deterministic evals of a skill, with no model: skills/<name>/evals/evals.json says how each command the skill tells
 * an agent to run answers --help here, which system tools it relies on, which files it sends the agent to, and facts
 * of the code it quotes. Besides running those, this reads the skill itself: every `ovis <command>` and install.sh
 * call in its code spans and fenced blocks needs a command eval whose help names each flag the skill passes, and every
 * relative link needs a file eval, so a step added to the skill fails here until it is covered.
 *
 *   bun scripts/skill-evals.ts [skills/<name>/evals/evals.json ...]   (default: every skill's; run from the checkout)
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, normalize, relative } from "node:path";

export interface Evals {
  skill: string;
  commands: { name: string; help: string[]; expect?: string[] }[];
  system?: string[];
  files?: string[];
  facts?: { file: string; contains: string }[];
}

export interface Result {
  name: string;
  problem: string | null;
}

const FLAG = /(?<![\w-])--[a-z][\w-]*/g;

/** The commands a skill names, by eval name, with the flags it passes them. */
export function namedCommands(skill: string): Map<string, Set<string>> {
  const fenced = [...skill.matchAll(/^ {0,3}(`{3,}|~{3,})[^\n]*\n([\s\S]*?)^ {0,3}\1\s*$/gm)];
  const prose = fenced.reduce((text, match) => text.replace(match[0], ""), skill);
  const snippets = [
    // a line ending in a backslash goes on in the next one
    ...fenced.flatMap((match) => match[2]!.replace(/\\\n\s*/g, " ").split("\n")),
    ...[...prose.matchAll(/`([^`]+)`/g)].map((match) => match[1]!.replace(/\s+/g, " ")),
  ];
  const named = new Map<string, Set<string>>();
  const add = (name: string, args: string) => {
    const flags = named.get(name) ?? new Set<string>();
    for (const flag of args.matchAll(FLAG)) flags.add(flag[0]);
    named.set(name, flags);
  };
  for (const snippet of snippets) {
    // a flag goes with the command until the shell starts another one
    for (const match of snippet.matchAll(/(?:^|[\s/\\"])ovis(?:\.cmd)?"?\s+([a-z][\w-]*)(.*)$/g)) add(`ovis ${match[1]}`, match[2]!.split(/[;|&]/)[0]!);
    // the installer is piped into `sh -s --`, which hands it the words after `--`
    for (const match of snippet.matchAll(/install\.sh\b(.*)$/g)) {
      const pipeline = match[1]!.split(/;|&|\|\|/)[0]!;
      add("install.sh", pipeline.includes(" -- ") ? pipeline.slice(pipeline.indexOf(" -- ") + 4) : pipeline);
    }
  }
  return named;
}

async function help(command: string[], cwd: string): Promise<{ code: number; text: string }> {
  try {
    const child = Bun.spawn(command, { cwd, stdin: "ignore", stdout: "pipe", stderr: "pipe", timeout: 60_000 });
    const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    return { code, text: out + err };
  } catch (error) {
    return { code: -1, text: String(error) };
  }
}

export async function evaluate(evalsFile: string, root: string): Promise<Result[]> {
  const evals = JSON.parse(readFileSync(join(root, evalsFile), "utf8")) as Evals;
  const skill = readFileSync(join(root, evals.skill), "utf8");
  const results: Result[] = [];
  const check = (name: string, problem: string | null) => results.push({ name, problem });

  const named = namedCommands(skill);
  if (named.size === 0) check("names commands", `${evals.skill} names no ovis or install.sh command, so nothing of it is checked`);
  if (evals.commands.length === 0) check("has command evals", `${evalsFile} lists no command eval`);
  for (const [name, flags] of named) {
    const entry = evals.commands.find((command) => command.name === name);
    if (!entry) {
      check(`covers ${name}`, `${evals.skill} names ${name}, which ${evalsFile} has no command eval for`);
      continue;
    }
    const { code, text } = await help(entry.help, root);
    if (code !== 0) {
      check(`${name} --help`, `\`${entry.help.join(" ")}\` exited ${code}: ${text.trim().split("\n").slice(-3).join(" / ")}`);
      continue;
    }
    // a flag counts only as a whole word of the help: --accounts or --account-id is not --account
    const offered = new Set([...text.matchAll(FLAG)].map((match) => match[0]));
    const missing = [...(entry.expect ?? []).filter((words) => !text.includes(words)), ...[...flags].filter((flag) => !offered.has(flag))];
    check(`${name} --help`, missing.length ? `\`${entry.help.join(" ")}\` does not say ${missing.join(", ")}` : null);
  }
  for (const entry of evals.commands.filter((command) => !named.has(command.name))) {
    check(`covers ${entry.name}`, `${evalsFile} has a command eval for ${entry.name}, which ${evals.skill} no longer names`);
  }

  for (const tool of evals.system ?? []) check(`${tool} on PATH`, Bun.which(tool) ? null : `${tool} is not on PATH`);

  const files = new Set((evals.files ?? []).map((file) => normalize(file)));
  for (const link of skill.matchAll(/\]\(([^)#\s]+)(?:#[^)]*)?\)/g)) {
    if (/^[a-z]+:/i.test(link[1]!)) continue;
    const file = normalize(relative(root, join(root, dirname(evals.skill), link[1]!)));
    if (!files.has(file)) check(`covers ${file}`, `${evals.skill} links ${link[1]}, which ${evalsFile} has no file eval for`);
  }
  for (const file of files) check(`${file} exists`, existsSync(join(root, file)) ? null : `${file} does not exist`);

  for (const fact of evals.facts ?? []) {
    const path = join(root, fact.file);
    const holds = existsSync(path) && readFileSync(path, "utf8").includes(fact.contains);
    check(`${fact.file} says ${JSON.stringify(fact.contains)}`, holds ? null : `${fact.file} no longer says ${JSON.stringify(fact.contains)}`);
  }
  return results;
}

if (import.meta.main) {
  const root = process.cwd();
  const given = process.argv.slice(2);
  const all = given.length ? given : readdirSync(join(root, "skills")).map((name) => `skills/${name}/evals/evals.json`).filter((file) => existsSync(join(root, file)));
  if (all.length === 0) throw new Error("No skills/*/evals/evals.json to run");
  let failed = 0;
  for (const file of all) {
    console.log(file);
    for (const { name, problem } of await evaluate(file, root)) {
      console.log(problem === null ? `  ok    ${name}` : `  FAIL  ${name}: ${problem}`);
      if (problem !== null) failed++;
    }
  }
  console.log(failed ? `\n${failed} skill evals failed` : "\nskill evals passed");
  process.exit(failed ? 1 : 0);
}
