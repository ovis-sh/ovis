import type { Press, Screen } from "./agent.ts";
import { homedir, locate } from "./homes.ts";
import type { ModelChange, Models, Runs } from "../protocol/v1.ts";

/** The models an agent can change to while it rests, by words its own line takes. */
export interface ModelChoice {
  /** What the program itself offers. Nothing is said to a model for it. null where it did not say. */
  list(): Promise<Models["models"] | null>;
  /** Also keeps what is picked as its default for new sessions. */
  keeps?: true;
  /** The runtime knows nothing of it before its first turn, and calls it `unknown`. */
  late?: true;
  /** All that stands in its line for messages, without the sign before it; null where the line is not on the screen, or takes an answer. */
  written(screen: Screen): string | null;
  /** How the terminal is told to take one of `models`, or one of the efforts of the model it runs. */
  change(to: ModelChange, runs: Runs, models: Models["models"]): Typed;
}
export interface Typed {
  /** Typed into the empty line. */
  words: string;
  /** The next key in what that opened; null where nothing of it is on the screen, or it is about something else. */
  press?: (screen: Screen) => Press | null;
  /** The program's own word that it did it, looked for in the terminal's text with every run of blanks as one. */
  done: RegExp;
}

/** So long a program gets to answer, and so long its list is kept, or that it gave none. */
const ASK_MS = 20_000, ASK_CHARS = 8_000_000, KEPT_MS = 10 * 60_000, MISSED_MS = 30_000;

interface How { folder?: string; env?: Readonly<Record<string, string>>; ms?: number; signal?: AbortSignal; /** Its input ends with what it is asked. */ once?: boolean }
/**
 * Asks a program of an agent that is started for this alone, in the home folder where nothing else is said, and ended with the first line of its
 * output that `read` answers to. null where it did not start, or said nothing of the kind in time.
 */
export async function askProgram<T>([program, ...rest]: readonly string[], input: string, read: (line: string) => T | undefined | void, { folder = homedir(), env, ms = ASK_MS, signal, once = false }: How = {}): Promise<T | null> {
  const found = await locate(program!);
  if (!found || signal?.aborted) return null;
  let child: Bun.Subprocess<"pipe", "pipe", "ignore">;
  // a group of its own, as some start the real program below themselves
  try { child = Bun.spawn([found.path, ...rest], { cwd: folder, env: { ...found.env, ...env }, stdin: "pipe", stdout: "pipe", stderr: "ignore", detached: true, windowsHide: true }); } catch { return null; }
  const end = (): void => {
    try {
      if (process.platform === "win32") Bun.spawn(["taskkill", "/pid", String(child.pid), "/t", "/f"], { stdout: "ignore", stderr: "ignore", windowsHide: true });
      else process.kill(-child.pid, "SIGKILL");
    } catch { /* it has ended */ }
  };
  const lines = child.stdout.pipeThrough(new TextDecoderStream()).getReader();
  // one that it started and that left its group may hold the pipe open
  const stop = (): void => { end(); void lines.cancel().catch(() => {}); }, over = setTimeout(stop, ms);
  signal?.addEventListener("abort", stop);
  try {
    void child.stdin.write(input);
    await child.stdin.flush();
    if (once) await child.stdin.end();
    let text = "";
    for (let part; text.length < ASK_CHARS && !(part = await lines.read()).done;) {
      const whole = (text + part.value).split("\n");
      text = whole.pop()!;
      for (const line of whole) {
        const answer = read(line);
        if (answer !== undefined) return answer as T;
      }
    }
    // the last line may have no end
    return read(text) as T ?? null;
  } catch { return null; } finally { clearTimeout(over); signal?.removeEventListener("abort", stop); stop(); }
}

/** For a program that answers in lines of JSON; what `read` fails on is another line. */
export const jsonOf = <T>(read: (line: any) => T | undefined) => (line: string): T | undefined => { try { return read(JSON.parse(line)); } catch { return undefined; } };
/** Text as a pattern that finds it. */
export const literal = (text: string): string => text.replace(/[\\^$.*+?()[\]{}|/-]/g, "\\$&");

/** `ask`, asked again only after a while. */
export function keptList<T>(ask: () => Promise<T | null>): () => Promise<T | null> {
  let known: { list: Promise<T | null>; until: number } | null = null;
  return () => {
    if (known && Date.now() < known.until) return known.list;
    const now = known = { list: ask(), until: Date.now() + KEPT_MS };
    void now.list.then((list) => { if (!list) now.until = Date.now() + MISSED_MS; });
    return now.list;
  };
}
