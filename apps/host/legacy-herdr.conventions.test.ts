import { describe, expect, it } from "bun:test";
import { existsSync } from "node:fs";
import { join, posix } from "node:path";
import ts from "typescript-api";
import { HOME, SOURCE_EXTENSIONS, fail, folders, isTestCode, read, repo, resolveSource, within } from "../../scripts/source-scan.ts";
import { workspaceImports } from "../../scripts/workspace-imports.ts";

/**
 * Legacy herdr, the runtime herdr-core replaces, is one module: herdr's socket client in LEGACY, reached only through
 * the runtime selector (SELECTOR). Everything else talks to the runtime through client.ts's wrappers, whichever
 * runtime answers, so the folder can be deleted with one edit to the selector. This holds over every file of the
 * repository Bun may load (apps, packages, scripts, .claude/skills, server/), and over the text of what runs it
 * (workflows, shell and PowerShell scripts, package.json). Test code (scripts/source-scan.ts isTestCode) is the one
 * exception: a test of the herdr runtime stands in for herdr's socket at the address the client dials.
 */
const { host, web, tui, shared, scripts, hc } = HOME;
const LEGACY = `${host}/herdr/legacy/`;
const SELECTOR = `${host}/herdr/runtime-select.ts`;
const CLIENT = `${host}/herdr/client.ts`;
const SOCKET_CLIENT = `${LEGACY}socket.ts`;

/** Every file of the repository, tracked or new and not ignored, as git lists it. */
function repositoryFiles(): string[] {
  const listed = Bun.spawnSync(["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard"], { cwd: repo, stdout: "pipe", stderr: "pipe" });
  if (listed.exitCode !== 0) throw new Error(`git ls-files failed: ${listed.stderr.toString()}`);
  return listed.stdout.toString().split("\0").filter((file) => file !== "" && existsSync(join(repo, file))).sort();
}

const isCode = (file: string): boolean => SOURCE_EXTENSIONS.some((extension) => file.endsWith(extension));
/** What runs code without importing it: a workflow, a shell or PowerShell script, a package's scripts. */
const isRunner = (file: string): boolean => /\.(?:ya?ml|sh|ps1|bash|zsh)$|(?:^|\/)package\.json$/.test(file);
const mayImportLegacy = (file: string): boolean => file.startsWith(LEGACY) || file === SELECTOR;

/** Each workspace package's folder, by its name (`@ovis/host` -> apps/host), from the manifests among `files`. */
function packageFolders(files: readonly string[]): Map<string, string> {
  return new Map(files.filter((file) => file.endsWith("/package.json")).flatMap((file) => {
    const name: unknown = (JSON.parse(read(file)) as { name?: unknown }).name;
    return typeof name === "string" && name.startsWith("@ovis/") ? [[name, posix.dirname(file)] as const] : [];
  }));
}

/**
 * Each import of a file under `folder` (LEGACY unless named) in `code`, written relative or as a workspace package's subpath (`@ovis/host/…`):
 * static, dynamic, `require`, `import.meta.resolve`, type-only, `import("…")` types and re-exports alike, as `file:line: text`.
 */
function legacyImports(file: string, code: string, known: ReadonlySet<string>, packages: ReadonlyMap<string, string>, folder: string = LEGACY): string[] {
  return workspaceImports(file, ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true), packages)
    .filter((use) => use.target !== undefined && (resolveSource(use.target, known) ?? use.target).startsWith(folder))
    .map((use) => `${file}:${use.line}: ${code.split("\n")[use.line - 1]!.trim().slice(0, 160)}`);
}

/** Each line of a runner's text that names a path under LEGACY, by its folder or its package subpath, as `file:line: text`. */
function legacyMentions(file: string, text: string, spellings: readonly string[]): string[] {
  return text.split("\n").flatMap((line, at) => spellings.some((spelling) => line.includes(spelling)) ? [`${file}:${at + 1}: ${line.trim().slice(0, 160)}`] : []);
}

describe("legacy herdr", () => {
  const all = repositoryFiles();
  const known = new Set(all.filter(isCode));
  const code = all.filter((file) => isCode(file) && !isTestCode(file));
  const packages = packageFolders(all);
  const hostPackage = [...packages].find(([, folder]) => folder === host)?.[0];
  const spellings = [LEGACY, `${hostPackage}/${LEGACY.slice(host.length + 1)}`];

  it("reads every root", () => {
    for (const root of [...[host, web, tui, shared, ...folders(scripts), ...folders(hc)].map((folder) => `${folder}/`), ".claude/skills/"]) {
      expect(code.some((file) => file.startsWith(root)), `no code file under ${root}: the check would not read it`).toBe(true);
    }
    expect(all.some((file) => file.startsWith(".github/") && isRunner(file))).toBe(true);
    expect(hostPackage, `${host}/package.json names the host's package`).toBeDefined();
  });

  it(`keeps herdr's socket client in ${LEGACY}, reached through ${SELECTOR}`, () => {
    expect(known.has(SOCKET_CLIENT), `${SOCKET_CLIENT} holds herdr's socket client`).toBe(true);
    expect(legacyImports(SELECTOR, read(SELECTOR), known, packages).length, `${SELECTOR} is the one way to ${LEGACY}`).toBeGreaterThan(0);
  });

  it(`imports ${LEGACY} only from ${LEGACY} and ${SELECTOR}`, () => {
    const imports = code.filter((file) => !mayImportLegacy(file)).flatMap((file) => legacyImports(file, read(file), known, packages));
    const mentions = all.filter((file) => isRunner(file)).flatMap((file) => legacyMentions(file, read(file), spellings));
    fail([...imports, ...mentions],
      `Legacy herdr is reached only through the runtime selector, ${SELECTOR}, so ${LEGACY} can go with one edit there. Call the runtime through the wrappers in ${CLIENT}, which reach herdr's socket or a runtime served in this process alike; what only herdr's socket can do belongs in ${LEGACY}, exported to the selector.`);
  });

  // The PTY host runs herdr's live terminals (legacy herdr's attach), and two things of Ovis's own: the private sign-in,
  // and the test tooling that drives a TUI on a real PTY. herdr-core streams its terminals itself.
  const PTY = `${host}/pty/`;
  const PTY_USERS: Record<string, string> = {
    [`${host}/services/usage/usage-login.ts`]: "the private sign-in runs the agent's login on a PTY, on every runtime",
    [within(hc, "pty/host.ts")]: "the pre-move path a tool of an older checkout reaches the PTY host by (ovis-remote-vm-setup)",
  };
  const mayRunPty = (file: string): boolean =>
    file.startsWith(PTY) || file.startsWith(LEGACY) || file in PTY_USERS || file.startsWith(`${folders(scripts)[0]}/`);

  it(`runs the PTY host (${PTY}) only for legacy herdr, the private sign-in and test tooling`, () => {
    expect(code.filter((file) => file.startsWith(LEGACY)).flatMap((file) => legacyImports(file, read(file), known, packages, PTY)).length).toBeGreaterThan(0);
    for (const file of Object.keys(PTY_USERS)) expect(known.has(file), `${file} is gone: drop its entry`).toBe(true);
    fail(code.filter((file) => !mayRunPty(file)).flatMap((file) => legacyImports(file, read(file), known, packages, PTY)),
      `Only legacy herdr's terminal attach (${LEGACY}, through ${SELECTOR}), the private sign-in and test tooling (${folders(scripts)[0]}/, test code) run on the PTY host: herdr-core streams its own terminals. A helper any child process needs goes in ${host}/platform/; a new use of a PTY of Ovis's own gets an entry in PTY_USERS with its reason.`);
  });

  it("finds an import of the folder however it is written", () => {
    const from = `${host}/core/x.ts`;
    const known = new Set([SOCKET_CLIENT, CLIENT, from]);
    const to = posix.relative(posix.dirname(from), SOCKET_CLIENT);
    const packages = new Map([["@ovis/host", host]]);
    const subpath = `@ovis/host/${SOCKET_CLIENT.slice(host.length + 1)}`;
    const found = (text: string) => legacyImports(from, text, known, packages).length;
    expect(found(`import { socketCall } from "${to}";`)).toBe(1);
    expect(found(`import type { Reply } from "${to}";`)).toBe(1);
    expect(found(`export { socketCall } from "${to}";`)).toBe(1);
    expect(found(`const legacy = await import("${to}");`)).toBe(1);
    expect(found(`const legacy = require("${to.replace(/\.ts$/, ".js")}");`)).toBe(1);
    expect(found(`type Reply = import("${subpath}").Reply;`)).toBe(1);
    expect(found(`export { socketCall } from "${subpath}";`)).toBe(1);
    expect(found(`import { herdrRpc } from "../herdr/client.ts";\n// "${to}" was the dial`)).toBe(0);
    expect(legacyMentions(".github/workflows/x.yml", `run: bun ${SOCKET_CLIENT}`, [LEGACY])).toHaveLength(1);
    expect(legacyMentions("package.json", `"x": "bun -e 'import(\\"${subpath}\\")'"`, [LEGACY, `@ovis/host/${LEGACY.slice(host.length + 1)}`])).toHaveLength(1);
  });
});
