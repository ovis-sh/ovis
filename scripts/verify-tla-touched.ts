/**
 * Which TypeScript models (`formal/*.tla.ts`) a pull request needs: those that read a file it changed. The merge queue
 * runs all of them, so a miss here is found before the merge, only later. What cannot be told counts as changed.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { repo, stripComments } from "./source-scan.ts";

/** A change of one of these may change what any model does. A folder ends in a slash. */
const SHARED = [
  "scripts/verify-tla.ts", "scripts/verify-tla-touched.ts", "scripts/verify-tla-ts-worker.mjs", "scripts/source-scan.ts", "scripts/check.ts",
  ".claude/tla-tools/", "patches/", ".github/actions/setup-ci/", ".github/workflows/ci.yml",
] as const;
/** In any folder: what decides which tools and modules an install brings, and how an import resolves. */
const RESOLUTION = /^(package\.json|bun\.lock|bunfig\.toml|tsconfig\b.*\.json)$/;

const isShared = (file: string, models: ReadonlySet<string>): boolean =>
  SHARED.some((shared) => (shared.endsWith("/") ? file.startsWith(shared) : file === shared)) || RESOLUTION.test(posix.basename(file)) || (file.startsWith("formal/") && !models.has(file));

const transpilers = { ts: new Bun.Transpiler({ loader: "ts" }), tsx: new Bun.Transpiler({ loader: "tsx" }) };

/**
 * The files `model` runs, and those it names types from: an action takes every value of its parameter's type. Types that
 * production files take from each other change no step. Null where an import leads to a package or to no file.
 */
export function modelReads(model: string, root: string = repo): ReadonlySet<string> | null {
  const text = (file: string): string => readFileSync(join(root, file), "utf8");
  const runs = new Set([model]);
  for (const file of runs) {
    for (const { path } of transpilers[file.endsWith("x") ? "tsx" : "ts"].scanImports(text(file))) {
      if (path.startsWith("node:") || path === "bun" || path.startsWith("bun:")) continue;
      const target = posix.join(posix.dirname(file), path);
      if (!path.startsWith(".") || !/\.tsx?$/.test(target) || !existsSync(join(root, target))) return null;
      runs.add(target);
    }
  }
  const types = [...stripComments(text(model)).matchAll(/\bfrom\s*"(\.[^"]+)"/g)].map(([, path]) => posix.join(posix.dirname(model), path!));
  return new Set([...runs, ...types]);
}

/** The files that differ from the commit `base`, uncommitted ones too, or null where git cannot tell. */
export function changedSince(base: string, root: string = repo): string[] | null {
  const git = (...args: string[]): string[] | null => {
    const result = spawnSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
    return result.status === 0 ? result.stdout.split("\0").filter(Boolean) : null;
  };
  const commit = git("rev-parse", "--verify", "--quiet", "--end-of-options", `${base}^{commit}`)?.[0]?.trim();
  if (!commit) return null;
  const tracked = git("diff", "--no-renames", "--name-only", "-z", commit, "--");
  const added = git("ls-files", "--others", "--exclude-standard", "-z");
  return tracked && added && [...tracked, ...added];
}

/** The models of `models` to run for the files `changed`, and why in words. */
export function touchedModels<Model extends { readonly name: string; readonly file: string }>(
  models: readonly Model[], changed: readonly string[] | null, root: string = repo,
): { readonly models: readonly Model[]; readonly why: string } {
  if (changed === null || changed.length === 0) return { models, why: "what changed is not known, so every model runs" };
  const files = new Set(models.map(({ file }) => file));
  const shared = changed.find((file) => isShared(file, files));
  if (shared !== undefined) return { models, why: `${shared} changed, so every model runs` };
  const touched = models.filter(({ file }) => {
    const reads = modelReads(file, root);
    return reads === null || changed.some((path) => reads.has(path));
  });
  if (touched.length === 0) return { models: touched, why: `no model reads a changed file, so none of the ${models.length} ran` };
  return { models: touched, why: `${touched.length} of ${models.length} models read a changed file: ${touched.map(({ name }) => name).join(", ")}` };
}
