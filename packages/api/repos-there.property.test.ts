import { afterAll, expect, it, setSystemTime } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fc } from "../protocol/property.test-helpers.ts";
import type { Workspace } from "../wire/v1.ts";
import { List } from "./list.ts";
import type { Reading, Runtime } from "./runtime.ts";

const base = realpathSync(mkdtempSync(join(tmpdir(), "repos-there-")));
afterAll(() => { rmSync(base, { recursive: true, force: true }); setSystemTime(); });

/** What stands in a folder: a repository's main checkout, a worktree or a submodule of the one before it, a file that names a place that is not there, a link to the folder before it, or nothing of git. */
type Kind = "main" | "worktree" | "submodule" | "broken" | "link" | "plain";
interface Folder { name: string; kind: Kind; /** It lies in the one before it. */ inside: boolean; head: string; /** How the lines of its files end: Windows has an end of its own. */ end?: string }
const folder: fc.Arbitrary<Folder> = fc.record({
  name: fc.oneof(fc.constantFrom("shop", "a b", "it's", 'say "hi"', "$HOME", "`x`", "-n", "결제", "*", "back\\slash", "two\nlines", ".hidden"), fc.string({ minLength: 1, maxLength: 8, unit: "grapheme" }).filter((name) => !/[/\0]|^\.{1,2}$/.test(name) && !name.endsWith("\n"))),
  kind: fc.constantFrom<Kind>("main", "worktree", "worktree", "submodule", "broken", "link", "plain"), inside: fc.boolean(),
  head: fc.constantFrom("ref: refs/heads/main\n", "ref: refs/heads/fix/결제\n", "ref: refs/heads/no-end", "ref: refs/heads/.invalid\n", `${"0123456789".repeat(4)}\n`, "ref: refs/heads/main\r\n"),
  end: fc.constantFrom("\n", "\n", "\r\n"),
});

/** Makes them as git does, and answers each with a folder below it, of which every other one is not there, and the files that say what is checked out. */
function made(folders: readonly Folder[]): { all: string[]; heads: string[] } {
  const root = mkdtempSync(join(base, "run-")), all: string[] = [], heads: string[] = [], write = (path: string, text: string): void => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); };
  let main = "";
  for (const [n, { name, kind, inside, head, end = "\n" }] of folders.entries()) {
    const before = all.at(-1), path = join(inside && before ? before : root, `${name}${n}`), own = join(main, ".git", kind === "submodule" ? "modules" : "worktrees", `n${n}`);
    if (kind === "link" && before) symlinkSync(before, path); else mkdirSync(path, { recursive: true });
    if (kind === "main") main = path;
    if (kind === "broken") write(join(path, ".git"), `gitdir: ../nowhere${end}`);
    if (!main || !["main", "worktree", "submodule"].includes(kind)) { all.push(path); continue; }
    heads.push(join(kind === "main" ? join(path, ".git") : own, "HEAD"));
    write(heads.at(-1)!, head);
    if (kind === "worktree") write(join(own, "commondir"), `../..${end}`);
    if (kind !== "main") write(join(path, ".git"), `gitdir: ${kind === "worktree" ? own : relative(realpathSync(path), own)}${end}`);
    all.push(path);
  }
  return { heads, all: all.flatMap((path, n) => { const below = join(path, "src"); if (n % 2 === 0) mkdirSync(below, { recursive: true }); return [path, below]; }) };
}

type Failure = "throws" | "ends" | "is cut";
/** The list of a PC with a workspace in each of these folders. `there`: they are on another machine, which this one can only have run a program. */
function listOf(folders: readonly string[], there: boolean) {
  const reading: Reading = { version: "1", tabs: [], panes: [], marks: new Map(), workspaces: folders.map((folder, n) => ({ kind: "workspace", id: `w${n}`, name: `w${n}`, panes: [], tabs: [], folder })) }, machine = { runs: 0, fails: null as Failure | null };
  const runtime = { kind: "herdr-core", read: async () => reading, ...there && { elsewhere: "lab", exec: async ([program = "", ...args]: readonly string[]) => {
    machine.runs++;
    if (machine.fails === "throws") throw new Error("machine.exec: unavailable");
    if (machine.fails === "ends") return { code: 127, out: Buffer.alloc(0), cut: false };
    const { exitCode: code, stdout: out } = Bun.spawnSync([program, ...args], { env: { PATH: process.env["PATH"], LC_ALL: "C" } });
    return machine.fails === "is cut" ? { code, out: out.subarray(0, 40), cut: true } : { code, out, cut: false };
  } } } as unknown as Runtime, list = new List(runtime, "pc", 1_000, undefined, undefined, undefined, null, undefined, undefined, () => false);
  return Object.assign(machine, { async looks(): Promise<unknown[]> {
    await list.refresh();
    return list.all().entities.filter((one): one is Workspace => one.kind === "workspace").map(({ folder, repo, branch, detached }) => ({ folder, repo, branch, detached }));
  } });
}

it.skipIf(process.platform === "win32")("tells of the workspaces on another machine the same repositories and branches as that machine itself (#4438)", async () => {
  let now = Date.UTC(2026, 11, 30);
  const later = (): void => { setSystemTime(now += 31_000); };
  await fc.assert(fc.asyncProperty(fc.array(folder, { minLength: 1, maxLength: 5 }), fc.array(fc.record({ of: fc.nat({ max: 4 }), head: fc.option(folder.map(({ head }) => head), { nil: null }) }), { maxLength: 3 }), fc.constantFrom<Failure>("throws", "ends", "is cut"), async (folders, changes, failure) => {
    const { all, heads } = made(folders), there = listOf(all, true), here = listOf(all, false);
    later();
    const first = await there.looks();
    expect(first).toEqual(await here.looks());
    // another branch is checked out, or a checkout is gone: it is asked again now and then, for all at once
    for (const { of, head } of changes) { const path = heads[of % heads.length]; if (path) if (head === null) rmSync(path, { force: true }); else writeFileSync(path, head); }
    expect([await there.looks(), there.runs]).toEqual([first, 1]);
    later();
    const second = await there.looks();
    expect(second).toEqual(await here.looks());
    // what was known stays while the machine cannot be reached, or says nothing whole
    there.fails = failure;
    later();
    expect(await there.looks()).toEqual(second);
  }), { numRuns: 40, examples: [
    [[{ name: "raiden", kind: "main", inside: false, head: "ref: refs/heads/main\n" }, { name: "fix-toast", kind: "worktree", inside: false, head: "ref: refs/heads/fix/toast\n" }], [{ of: 1, head: "ref: refs/heads/other\n" }], "throws"],
  ] });
});
