import { appendFileSync, closeSync, constants, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Reading, Runtime } from "./runtime.ts";

/** Collie's folder with a program in it that is the test itself: it reads the pipe when it wants to, and writes what the program says. */
export function collieFolder() {
  const all = realpathSync(mkdtempSync(join(tmpdir(), "collie-"))), folder = join(all, "ovis/collie"), home = join(all, "ovis-collie"), out = join(folder, "out"), place = { folder, home, closed: [join(all, "ovis")] };
  mkdirSync(folder, { recursive: true });
  if (Bun.spawnSync(["mkfifo", join(folder, "in")]).exitCode !== 0) throw new Error("No pipe was made");
  const pipe = openSync(join(folder, "in"), constants.O_RDWR | constants.O_NONBLOCK), some = Buffer.alloc(65_536);
  let rest = Buffer.alloc(0), isOpen = true;
  const ends = (): void => { if (isOpen) closeSync(pipe); isOpen = false; };
  return {
    place, folder, home, out,
    says: (...lines: object[]): void => appendFileSync(out, lines.map((line) => `${JSON.stringify(line)}\n`).join("")),
    asks: (id: string, tool_name: string, input: object, description?: string): object => ({ type: "control_request", request_id: id, request: { subtype: "can_use_tool", tool_name, input, description, tool_use_id: `use-${id}` } }),
    said: (): string => readFileSync(out, "utf8"),
    /** The next `count` whole lines that came through the pipe. */
    async hears(count: number): Promise<any[]> {
      const lines: any[] = [];
      for (const end = performance.now() + 5_000; lines.length < count;) {
        const at = rest.indexOf(10);
        if (at >= 0) { lines.push(JSON.parse(rest.subarray(0, at).toString())); rest = rest.subarray(at + 1); continue; }
        if (performance.now() > end) throw new Error(`Only ${lines.length} of ${count} lines came`);
        let got = 0;
        try { got = readSync(pipe, some); } catch { /* it is empty now */ }
        rest = Buffer.concat([rest, some.subarray(0, got)]);
        if (got === 0) await Bun.sleep(5);
      }
      return lines;
    },
    /** The program ends. */
    ends,
    clear: (): void => { ends(); rmSync(all, { recursive: true, force: true }); },
  };
}

/** A runtime that has these workspaces, each of a name and the folders of its terminals, and in which nothing may be done. */
export function runtimeOf(...workspaces: [name: string, ...folders: string[]][]): Runtime {
  const none = (): never => { throw new Error("Nothing is done there"); };
  const read = async (): Promise<Reading> => ({
    version: "1", marks: new Map(), tabs: [],
    workspaces: workspaces.map(([name, ...folders], at) => ({ id: `w${at}`, name, tabs: [], panes: folders.map((_, i) => `w${at}:${i}`) }) as unknown as Reading["workspaces"][number]),
    panes: workspaces.flatMap(([, ...folders], at) => folders.map((folder, i) => ({ kind: "pane" as const, id: `w${at}:${i}`, agent: null, status: "idle" as const, folder, given: null, titled: null, terminal: "" }))),
  });
  return { kind: "herdr", read, type: none, open: none, change: none, watched: none, seen: none, screen: none, history: none, running: none, state: async () => null };
}

/** Until `is` says so, by the clock of the computer: a test may have set the other one. */
export async function until(is: () => boolean | Promise<boolean>): Promise<void> {
  for (const end = performance.now() + 5_000; !await is(); await Bun.sleep(5)) if (performance.now() > end) throw new Error(`Never came: ${is.toString()}`);
}
