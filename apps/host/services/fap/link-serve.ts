import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, isAbsolute, join } from "node:path";
import { WINDOW_SECRET_ENV } from "../../../../shared/machines.ts";
import type { LinePipe } from "./pipe-link.ts";

/** Why this PC has no agent link to offer right now: a closed list the UI words itself. */
export type Unavailable = "bad_command" | "not_installed" | "runtime_missing" | "start_failed" | "link_serve_missing" | "hello_failed" | "link_version";

export type Command = { readonly argv: readonly string[] } | { readonly reason: Unavailable; readonly detail?: string };

type Env = Readonly<Record<string, string | undefined>>;

/**
 * The command that starts omo-harness's `link serve`, resolved before anything is spawned: `OVIS_FAP_LINK_COMMAND` (a
 * JSON list of words, run with no shell) when set, else the `bun` on PATH (then `~/.bun/bin`, `~/.local/bin`) running
 * the skill where omo-harness installs it. Never this process's own executable, which is the compiled server in a
 * release. Ovis ships none of omo-harness: it only starts it.
 */
export function linkServeCommand(env: Env = process.env, home = homedir(), exists: (path: string) => boolean = existsSync): Command {
  const configured = env["OVIS_FAP_LINK_COMMAND"];
  if (configured !== undefined && configured !== "") {
    let words: unknown;
    try {
      words = JSON.parse(configured);
    } catch {
      words = undefined;
    }
    if (!Array.isArray(words) || words.length === 0 || !words.every((word) => typeof word === "string" && word !== "")) {
      return { reason: "bad_command", detail: "OVIS_FAP_LINK_COMMAND must be a JSON list of words, such as [\"bun\", \"cli.ts\", \"link\", \"serve\"]" };
    }
    return { argv: words as string[] };
  }
  const script = join(home, ".agents", "skills", "omo-harness", "scripts", "cli.ts");
  if (!exists(script)) return { reason: "not_installed", detail: script };
  const folders = [...(env["PATH"] ?? "").split(delimiter).filter((folder) => isAbsolute(folder)), join(home, ".bun", "bin"), join(home, ".local", "bin")];
  const bun = folders.map((folder) => join(folder, process.platform === "win32" ? "bun.exe" : "bun")).find((path) => exists(path));
  if (bun === undefined) return { reason: "runtime_missing" };
  return { argv: [bun, script, "link", "serve"] };
}

/** The child's environment: this host's, without its bridge token and the window's secret. */
export function childEnv(env: Env = process.env): Record<string, string | undefined> {
  const clean: Record<string, string | undefined> = { ...env };
  delete clean["OVIS_TOKEN"];
  delete clean[WINDOW_SECRET_ENV];
  return clean;
}

/** The longest line the child may send; a longer one ends the pipe. */
export const MAX_LINE_BYTES = 8 * 1024 * 1024;

export interface ChildPipe extends LinePipe {
  readonly exited: Promise<number>;
  kill(): void;
}

/** Starts `argv` with its stdin and stdout as the pipe and its stderr into the server's log, or says why it could not. */
export function spawnLinkServe(argv: readonly string[], { env = childEnv(), cwd = homedir() }: { env?: Record<string, string | undefined>; cwd?: string } = {}): ChildPipe | { readonly reason: "start_failed"; readonly detail: string } {
  let child: Bun.Subprocess<"pipe", "pipe", "inherit">;
  try {
    child = Bun.spawn([...argv], { stdin: "pipe", stdout: "pipe", stderr: "inherit", env, cwd });
  } catch (error) {
    return { reason: "start_failed", detail: error instanceof Error ? error.message : String(error) };
  }
  child.unref();
  const kill = () => child.kill();
  return {
    exited: child.exited,
    kill,
    async write(line) {
      child.stdin.write(`${line}\n`);
      await child.stdin.flush();
    },
    lines: readLines(child.stdout, kill),
    async close() {
      try {
        await child.stdin.end();
      } catch {
        // the child had already ended its side
      }
    },
  };
}

async function* readLines(stream: ReadableStream<Uint8Array>, kill: () => void): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  let rest = "";
  for await (const chunk of stream) {
    rest += decoder.decode(chunk, { stream: true });
    let newline: number;
    while ((newline = rest.indexOf("\n")) !== -1) {
      yield rest.slice(0, newline);
      rest = rest.slice(newline + 1);
    }
    if (rest.length > MAX_LINE_BYTES) {
      kill();
      return;
    }
  }
}
