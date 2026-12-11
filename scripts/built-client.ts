import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { assetsRoot } from "../apps/host/platform/entries.ts";
import { refuseHeavyHere } from "./no-heavy-here.ts";

const repo = resolve(import.meta.dir, "..");

const isFile = (path: string): boolean => { try { return statSync(path).isFile(); } catch { return false; } };

/** A client a server can serve: a shell that loads an entry bundle, with every bundle it names in place. */
export function completeClient(dist: string): boolean {
  let shell: string;
  try { shell = readFileSync(join(dist, "index.html"), "utf8"); } catch { return false; }
  const named = [...shell.matchAll(/(?:src|href)="\.?\/(assets\/[^"?#]+)/g)].map((match) => match[1]!);
  return /<script\b[^>]*\btype="module"[^>]*\bsrc="\.?\/assets\//.test(shell) && named.every((file) => isFile(join(dist, file)));
}

const git = (root: string, args: string[]): string | null => {
  const result = spawnSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  return result.status === 0 ? result.stdout : null;
};

/** dist/ as vite.config.ts stamped it into build.json: built from HEAD on a clean tree, which is still clean. */
function builtFromHead(root: string, dist: string): boolean {
  let build: { revision?: unknown; dirty?: unknown };
  try { build = JSON.parse(readFileSync(join(dist, "build.json"), "utf8")) as typeof build; } catch { return false; }
  return build.dirty === false && build.revision === git(root, ["rev-parse", "HEAD"])?.trim()
    && git(root, ["status", "--porcelain", "--untracked-files=normal"]) === "";
}

async function tee(stream: ReadableStream<Uint8Array>, to: NodeJS.WriteStream): Promise<string> {
  let text = "";
  const decoder = new TextDecoder();
  for await (const chunk of stream) {
    to.write(chunk);
    text += decoder.decode(chunk, { stream: true });
  }
  return text + decoder.decode();
}

async function buildForRun(what: string, root: string, env: Record<string, string | undefined>, tmp: string): Promise<string> {
  const folder = mkdtempSync(join(tmp, "ovis-client-"));
  const remove = (): void => rmSync(folder, { recursive: true, force: true });
  process.once("exit", remove);
  const dist = join(folder, "dist");
  console.log(`${what}: building the web client for this run into ${dist}; the checkout's dist/ is missing or not built from HEAD on a clean tree, and is left as it is`);
  const child = Bun.spawn([process.execPath, join(repo, "scripts", "build-cache.ts"), "--outDir", dist, "--emptyOutDir"], { cwd: root, env, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([tee(child.stdout, process.stdout), tee(child.stderr, process.stderr), child.exited]);
  if (code === 0 && completeClient(dist)) return dist;
  remove();
  process.off("exit", remove);
  throw new Error(code !== 0 ? `${what}: the web client did not build (exit ${code}):\n${out}${err}` : `${what}: the web client's build exited 0 but left no complete client in ${dist}`);
}

const runs = new Map<string, Promise<string>>();
const built = new Map<string, string>();

export interface EnsureClientOptions {
  readonly root?: string;
  readonly env?: Record<string, string | undefined>;
  readonly tmp?: string;
}

/**
 * The web client this run's servers serve, ready before the script starts a test session, a server or a browser, after
 * refusing on a PC marked no-heavy-here. The checkout's dist/ is served as it is when vite built it from HEAD on a clean
 * tree that is still clean (CI's, `check run --build`'s); else, as on a VM (dist/ is gitignored, so a synced checkout has
 * none), the client is built once per process into a folder of the run's, and the shared dist/ is never written. A
 * dist/ OVIS_ASSETS names elsewhere is checked and never written. Throws the build's own output when it fails.
 */
export function ensureBuiltClient(what: string, options: EnsureClientOptions = {}): Promise<string> {
  refuseHeavyHere(what);
  const root = resolve(options.root ?? repo);
  const env = options.env ?? process.env;
  const served = resolve(assetsRoot(env, root), "dist");
  if (served !== join(root, "dist")) {
    if (!completeClient(served)) return Promise.reject(new Error(`${what}: OVIS_ASSETS names ${served}, which holds no complete web client; this run never writes another install's. Build that one, or unset OVIS_ASSETS.`));
    built.set(root, served);
    return Promise.resolve(served);
  }
  let run = runs.get(root);
  if (!run) {
    run = completeClient(served) && builtFromHead(root, served) ? Promise.resolve(served) : buildForRun(what, root, env, options.tmp ?? tmpdir());
    runs.set(root, run);
    run.then((dir) => built.set(root, dir), () => {});
  }
  return run;
}

/** The client ensureBuiltClient made ready for this run, for each server's distDir; an error before it has. */
export function runClientDir(root: string = repo): string {
  const dir = built.get(resolve(root));
  if (dir === undefined) throw new Error("the web client for this run is not ready: await ensureBuiltClient before starting a server that serves it");
  return dir;
}
