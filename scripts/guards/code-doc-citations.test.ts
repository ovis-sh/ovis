import { describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, relative } from "node:path";

/**
 * Code comments send a reader to a doc section by name: `docs/account.md, "Adding a PC"` (the comma may be left out,
 * the quotes may be escaped inside a string, and a comment may break the line between the path and the quote). A
 * section that was renamed or cut leaves the comment pointing at nothing, so every such citation in a git-tracked
 * source file must name a doc git tracks and a section it has. scripts/docs.test.ts checks `doc.md#anchor` links; this
 * checks the citations by name, which have no anchor.
 *
 * A section is a heading, or the bold words that open a paragraph or a list item (`**Resume.** A session can ...`):
 * the docs name as many parts that way as with headings, and the citations point at both. The words must match as
 * written, case included; inline-code backticks and an opener's closing `.` or `:` are dropped on both sides. Text
 * inside a fenced code block is no section. Only `docs/<path>.md` at the start of a path counts: a doc of another
 * project is written with that project in front (`senpi/docs/rpc.md`, `fap/docs/protocol/link.mdx`) and not checked.
 */
const repo = join(import.meta.dir, "../..");
const SELF = relative(repo, import.meta.path);
const SOURCE = /\.(?:[cm]?[jt]sx?|rs|swift|java|kt|go|py|sh|ps1|ya?ml|toml)$/;
const CITATION = /(?<![\w/.\-"'`\\])(docs\/[\w./-]+\.md)(?:,[ \t]*|[ \t]+|(?=\n))(?:\n[ \t]*(?:\*|\/\/+|#)[ \t]*)?\\?"([A-Za-z`][^"\\\n]*)\\?"/g;

function git(...args: string[]): string[] {
  const listed = spawnSync("git", args, { cwd: repo, encoding: "utf8" });
  if (listed.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${listed.stderr}`);
  return listed.stdout.split("\0").filter((entry) => entry !== "");
}

function sectionsOf(text: string): ReadonlySet<string> {
  const found = new Set<string>();
  let fenced = false;
  for (const line of text.split("\n")) {
    if (/^\s*(?:```|~~~)/.test(line)) { fenced = !fenced; continue; }
    if (fenced) continue;
    const heading = /^#{1,6}\s+(.*?)(?:\s+#+)?\s*$/.exec(line)?.[1];
    const words = heading ?? /^\s*(?:[-*+]\s+|\d+\.\s+)?\*\*([^*]+?)\*\*/.exec(line)?.[1]?.replace(/[.:]$/, "");
    if (words !== undefined) found.add(words.replaceAll("`", ""));
  }
  return found;
}

/** `sections`: a tracked doc's sections, null for a doc git does not track. */
type Tree = { sections: (doc: string) => ReadonlySet<string> | null };

function citationProblems(file: string, text: string, tree: Tree): string[] {
  const problems: string[] = [];
  for (const match of text.matchAll(CITATION)) {
    const [, doc, section] = match as unknown as [string, string, string];
    const where = `${file}:${text.slice(0, match.index).split("\n").length} cites ${doc}, "${section}"`;
    const sections = tree.sections(doc);
    if (sections === null) problems.push(`${where}, but git tracks no ${doc}. Fix: cite the doc that holds it now`);
    else if (!sections.has(section.replaceAll("`", ""))) problems.push(`${where}, but ${doc} has no heading or bold paragraph opener with those words. Fix: name the section that holds it now, or drop the citation`);
  }
  return problems;
}

const tracked = git("ls-files", "-z");
const trackedSet = new Set(tracked);
const read = new Map<string, ReadonlySet<string>>();
const tree: Tree = {
  sections: (doc) => {
    if (!trackedSet.has(doc)) return null;
    const known = read.get(doc) ?? sectionsOf(readFileSync(join(repo, doc), "utf8"));
    read.set(doc, known);
    return known;
  },
};
const sources = tracked.filter((file) => SOURCE.test(file) && file !== SELF);

describe("doc sections cited by name from code", () => {
  it("are in a tracked doc, under a heading or a paragraph opener with those words", () => {
    expect(sources.length).toBeGreaterThan(0);
    expect(sources.flatMap((file) => citationProblems(file, readFileSync(join(repo, file), "utf8"), tree))).toEqual([]);
  });

  it("fail a doc git does not track and words no section has, and leave paths and other text alone", () => {
    const doc = "# A\n\n## How it works\n### The `ovis` command ##\n- **Local controls.** text\n**Resume:** text\n```\n## Fenced\n```\nplain **Mid line** bold\n";
    const fake: Tree = { sections: (path) => path === "docs/a.md" ? sectionsOf(doc) : null };
    expect(citationProblems("x.ts", '// (docs/a.md, "How it works"), docs/a.md "The `ovis` command" (docs/a.md,\n// "Local controls") docs/a.md, \\"Resume\\" docs/a.md "A"', fake)).toEqual([]);
    const problems = citationProblems("x.ts", 'a\n(docs/gone.md, "How it works") docs/a.md, "Fenced"\n * docs/a.md, "Mid line" docs/a.md "how it works" (docs/a.md,\n * "Gone")', fake);
    expect(problems.map((problem) => problem.split(", but")[0])).toEqual([
      'x.ts:2 cites docs/gone.md, "How it works"',
      'x.ts:2 cites docs/a.md, "Fenced"',
      'x.ts:3 cites docs/a.md, "Mid line"',
      'x.ts:3 cites docs/a.md, "how it works"',
      'x.ts:3 cites docs/a.md, "Gone"',
    ]);
    expect(problems.every((problem) => problem.includes("Fix: "))).toBe(true);
    expect(citationProblems("x.ts", 'join("docs/gone.md", "x") fap/docs/gone.md, "Gone" docs/gone.md#gone docs/gone.mdx, "Gone" docs/gone.md, ", "', fake)).toEqual([]);
  });
});
