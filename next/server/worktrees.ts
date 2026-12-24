import { mkdir, realpath, rename, rm, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import type { Change, Workspace, Worktree } from "../protocol/v1.ts";
import { Refusal } from "./ask.ts";
import { checkoutOf } from "./repos.ts";
import { folderName, type Reading } from "./runtime.ts";

/** herdr-core knows no worktrees: git makes, lists and deletes them here, as herdr does it itself, at the same places and with the same names. */

/** What git printed; where it refused, its own words. `most`: as long as it may take, where nothing is half done by its end. */
async function git(folder: string, args: readonly string[], most?: number): Promise<string> {
  const env = { ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_"))), GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" };
  const run = Bun.spawn(["git", "-C", folder, ...args], { env, stdin: "ignore", stdout: "pipe", stderr: "pipe", ...most && { timeout: most, killSignal: "SIGKILL" } });
  const [out, fault] = await Promise.all([new Response(run.stdout).text(), new Response(run.stderr).text(), run.exited]);
  if (run.exitCode !== 0) throw new Refusal(fault.trim() || "Git did not answer in time");
  return out;
}

type Checkout = Omit<Worktree, "open">;
/** `id`: git's own folder, which all checkouts of one repository share. The first of `all` is its own. */
interface Repository { id: string; root: string; all: Checkout[] }

const LISTS_MS = 10_000;
async function repositoryOf(folder: string): Promise<Repository> {
  const own = await checkoutOf(folder);
  if (!own) throw new Error(`${folder} is in no Git repository`);
  const list = (...how: string[]): Promise<string> => git(folder, ["worktree", "list", "--porcelain", ...how], LISTS_MS);
  // git before 2.36 knows no -z, and then no path has a line break
  const [text, end] = await list("-z").then((text) => [text, "\0"] as const, async (error: unknown) => {
    if (!/unknown switch/.test(String(error))) throw error;
    return [await list(), "\n"] as const;
  });
  const all = (await Promise.all(text.split(end + end).map(async (block): Promise<Checkout[]> => {
    const lines = block.split(end), of = (name: string): string | undefined => lines.find((line) => line === name || line.startsWith(`${name} `))?.slice(name.length + 1), path = of("worktree");
    // where a folder was moved and a link left in its place, git still tells the old one
    return path ? [{ path: await real(path), branch: of("branch")?.replace(/^refs\/heads\//, "") ?? null, ...of("detached") !== undefined && { detached: true as const }, ...of("prunable") !== undefined && { gone: true as const } }] : [];
  }))).flat();
  return { id: own.repo.id, root: all[0]!.path, all };
}

const real = async (path: string): Promise<string> => realpath(path).catch(() => path);
const isIn = (folder: string, path: string): boolean => { const below = relative(folder, path); return below !== ".." && !below.startsWith(`..${sep}`) && !isAbsolute(below); };

/** By the path of a checkout, the workspace that is in it, the first of several. A repository of its own that lies inside is none of it. */
async function shownIn({ id, all }: Repository, workspaces: readonly Workspace[]): Promise<Map<string, Workspace>> {
  const found = await Promise.all(workspaces.map(async (workspace): Promise<[string, Workspace][]> => {
    if (!workspace.folder || (await checkoutOf(workspace.folder))?.repo.id !== id) return [];
    const folder = await real(workspace.folder), [path] = all.map(({ path }) => path).filter((path) => isIn(path, folder)).sort((a, b) => b.length - a.length);
    return path ? [[path, workspace]] : [];
  }));
  return new Map(found.flat().reverse());
}

const folderOf = ({ folder, name }: Workspace): string => {
  if (!folder) throw new Error(`${name} has no folder`);
  return folder;
};

export async function worktreesOf(workspace: Workspace, workspaces: readonly Workspace[]): Promise<Worktree[]> {
  const repository = await repositoryOf(folderOf(workspace)), shown = await shownIn(repository, workspaces);
  return repository.all.map((one) => { const open = shown.get(one.path)?.id; return { ...one, ...open !== undefined && { open } }; });
}

/** A branch as a folder and a workspace are called after it. */
const calledAfter = (branch: string): string => branch.replaceAll("/", "-");
/** What a new workspace on a checkout is called, and the word its terminals carry, which today's Ovis reads too. */
export interface Opens { folder: string; name: string; label: string }
async function opens({ id, root }: Repository, folder: string, name: string): Promise<Opens> {
  const own = await checkoutOf(folder), found = own && await stat(own.git).catch(() => null);
  return { folder, name, label: JSON.stringify({ repo_key: id, repo_name: folderName(root), repo_root: root, checkout_path: folder, is_linked_worktree: folder !== root, git_id: found && `${found.dev}:${found.ino}:${found.birthtimeMs}` }) };
}

/** Makes a checkout of a new branch, or of one that is there. */
export async function add(workspace: Workspace, { branch, base, name }: Extract<Change, { do: "new_worktree" }>): Promise<Opens> {
  const repository = await repositoryOf(folderOf(workspace)), { root } = repository, path = join(process.env["HOME"] || homedir(), ".herdr", "worktrees", folderName(root), calledAfter(branch));
  const there = await git(root, ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`], LISTS_MS).then(() => true, () => false);
  // newer git would begin a branch without a commit
  if (!there && !base) await git(root, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"], LISTS_MS).catch(() => { throw new Refusal("fatal: invalid reference: HEAD"); });
  await mkdir(dirname(path), { recursive: true });
  await git(root, ["worktree", "add", ...there ? ["--", path, branch] : ["-b", branch, "--", path, ...base ? [base] : []]]);
  return await opens(repository, await real(path), name ?? calledAfter(branch));
}

/** The checkout at `path` as a workspace is opened on it, or the one that is on it by now. */
export async function open(workspace: Workspace, path: string, workspaces: readonly Workspace[]): Promise<Opens | Workspace> {
  const repository = await repositoryOf(folderOf(workspace)), found = repository.all.find((one) => one.path === path);
  if (!found || found.gone) throw new Error(`There is no worktree at ${path}`);
  return (await shownIn(repository, workspaces)).get(path) ?? await opens(repository, path, found.branch === null ? folderName(path) : calledAfter(found.branch));
}

/**
 * Deletes the checkout of a workspace, but for `force` none with changes that are saved nowhere else. It is moved aside in
 * one step and is deleted there, as by today's Ovis: git would stop halfway where a program still writes into it. `close`
 * comes before that.
 */
export async function remove(workspace: Workspace, { folder, force }: Extract<Change, { do: "delete_worktree" }>, { workspaces, panes }: Pick<Reading, "workspaces" | "panes">, close: () => Promise<void>): Promise<void> {
  const { root, all } = await repositoryOf(folderOf(workspace)), at = all.findIndex(({ path }) => path === folder);
  if (at < 1 || !isIn(folder, await real(folderOf(workspace)))) throw new Error(`${workspace.name} is not on a worktree at ${folder} any more`);
  const inside = new Set((await Promise.all(panes.map(async (pane) => isIn(folder, await real(pane.folder)) ? [pane.id] : []))).flat());
  const others = await Promise.all(workspaces.filter(({ id }) => id !== workspace.id).map(async (one) => one.panes.some((pane) => inside.has(pane)) || (one.folder && isIn(folder, await real(one.folder))) ? [one.name] : []));
  // they would be left in a folder that is gone
  if (others.flat().length > 0) throw new Error(`${folder} is also open in ${others.flat().join(", ")}. Close that first`);
  const within = all.find(({ path, gone }) => path !== folder && !gone && isIn(folder, path));
  if (within) throw new Error(`Another worktree is inside it, at ${within.path}. Delete that first`);
  if (!force && await git(folder, ["status", "--porcelain", "--ignore-submodules=none"])) throw new Refusal(`'${folder}' contains modified or untracked files`);
  // what a submodule has committed is kept only there: git refuses that itself
  if (!force && await stat(join((await checkoutOf(folder))!.git, "modules")).catch(() => null)) return void await git(root, ["worktree", "remove", "--", folder]);
  await close();
  const aside = join(dirname(folder), `.ovis-trash-${process.pid}-${crypto.randomUUID()}`);
  await rename(folder, aside);
  // git forgets one whose folder is gone, but none that somebody locked
  try { await git(root, ["worktree", "remove", "--", folder]); } catch (error) { await rename(aside, folder); throw error; }
  void rm(aside, { recursive: true, force: true }).catch(() => {});
}
