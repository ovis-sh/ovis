import { mkdtempSync, readFileSync, rmSync, statSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { assetsRoot } from "../apps/host/platform/entries.ts";
import { refuseHeavyHere } from "./no-heavy-here.ts";

const repo = resolve(import.meta.dir, "..");

const isFile = (path: string): boolean => { try { return statSync(path).isFile(); } catch { return false; } };

/**
 * A client a server can serve, as a build always leaves it: a shell that loads an entry bundle, every bundle it names,
 * and the service worker and manifest the app registers and links.
 */
export function completeClient(dist: string): boolean {
  let shell: string;
  try { shell = readFileSync(join(dist, "index.html"), "utf8"); } catch { return false; }
  const named = [...shell.matchAll(/(?:src|href)="\.?\/(assets\/[^"?#]+)/g)].map((match) => match[1]!);
  return /<script\b[^>]*\btype="module"[^>]*\bsrc="\.?\/assets\//.test(shell)
    && [...named, "sw.js", "manifest.webmanifest"].every((file) => isFile(join(dist, file)));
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

const owned = new Set<string>();
const removeOwned = (): void => {
  for (const folder of owned) rmSync(folder, { recursive: true, force: true });
  owned.clear();
};
const disown = (folder: string): void => {
  owned.delete(folder);
  rmSync(folder, { recursive: true, force: true });
};

/**
 * A folder this process made goes when the process ends: at its exit, and on SIGINT or SIGTERM, which then still end
 * it as the signal does (128 + its number) unless the script handles that signal itself.
 */
function own(folder: string): void {
  if (!process.listeners("exit").includes(removeOwned)) {
    process.on("exit", removeOwned);
    for (const signal of ["SIGINT", "SIGTERM"] as const) {
      process.once(signal, () => {
        removeOwned();
        if (process.listenerCount(signal) === 0) process.kill(process.pid, signal);
      });
    }
  }
  owned.add(folder);
}

/**
 * An OVIS_ASSETS root whose dist/ is exactly `dist`, for a host started as a process of its own, which serves
 * <OVIS_ASSETS>/dist: the folder that holds it when it is called dist, else a folder of this run's linking dist to it.
 */
export function assetsFor(dist: string, tmp: string = tmpdir()): string {
  if (basename(dist) === "dist") return dirname(resolve(dist));
  const root = mkdtempSync(join(tmp, "ovis-client-root-"));
  own(root);
  symlinkSync(resolve(dist), join(root, "dist"), "junction");
  return root;
}

async function buildForRun(what: string, root: string, env: Record<string, string | undefined>, tmp: string): Promise<string> {
  const folder = mkdtempSync(join(tmp, "ovis-client-"));
  own(folder);
  const dist = join(folder, "dist");
  // any way the build fails, from a process that will not start to an output that will not read, removes the folder
  try {
    console.log(`${what}: building the web client for this run into ${dist}; the checkout's dist/ is left as it is`);
    // Vite locks a build per command, root, config and mode, not per output: a run building its own folder passes the
    // lock another run's build in this checkout holds (https://vite.dev/guide/cli#process-locks)
    const child = Bun.spawn([process.execPath, join(repo, "scripts", "build-cache.ts"), "--outDir", dist, "--emptyOutDir", "--bypass-lock"], { cwd: root, env, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
    const [out, err, code] = await Promise.all([tee(child.stdout, process.stdout), tee(child.stderr, process.stderr), child.exited]);
    if (code !== 0) throw new Error(`${what}: the web client did not build (exit ${code}):\n${out}${err}`);
    if (!completeClient(dist)) throw new Error(`${what}: the web client's build exited 0 but left no complete client in ${dist}`);
    return dist;
  } catch (error) {
    disown(folder);
    throw error;
  }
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
 * refusing on a PC marked no-heavy-here. A client named to the run is served as it is when it is complete, and refused,
 * never written, when it is not: OVIS_TEST_CLIENT_DIR, the dist/ a run built for its browser scripts (check.ts, `bun run
 * test:ui`, ci-browser-parallel.ts for its workers), read by this alone, then OVIS_ASSETS, where the server is told its
 * install is. Otherwise no dist/ is taken on trust, whatever it holds: the client is built once per process into a
 * folder of the run's, removed when the process ends, and the checkout's dist/ is never written. Throws the build's own
 * output when it fails.
 */
export function ensureBuiltClient(what: string, options: EnsureClientOptions = {}): Promise<string> {
  // the refusal every Ovis test script gives (scripts/test-herdr.ts), whichever of the two a script meets first
  refuseHeavyHere("this Ovis test script");
  const root = resolve(options.root ?? repo);
  const env = options.env ?? process.env;
  const given = env["OVIS_TEST_CLIENT_DIR"] ? ["OVIS_TEST_CLIENT_DIR", resolve(env["OVIS_TEST_CLIENT_DIR"])] as const
    : env["OVIS_ASSETS"] ? ["OVIS_ASSETS", resolve(assetsRoot(env, root), "dist")] as const : null;
  if (given !== null) {
    const [variable, named] = given;
    if (!completeClient(named)) return Promise.reject(new Error(`${what}: ${variable} names ${named}, which holds no complete web client; this run never writes a folder it is named. Build that one, or unset ${variable}.`));
    built.set(root, named);
    return Promise.resolve(named);
  }
  let run = runs.get(root);
  if (!run) {
    run = buildForRun(what, root, env, options.tmp ?? tmpdir());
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
