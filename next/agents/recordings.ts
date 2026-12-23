import { readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { Agent } from "./agent.ts";
import { AGENTS } from "./index.ts";

/**
 * Real screens of an agent's program lie in `<id>/recordings/`, each with what the folder makes of it beside it. A dialog
 * that was read wrong is recorded there. `bun next/agents/recordings.ts` writes the results anew; read what git shows.
 */
export interface Recording { file: string; result: string; agent: Agent }

export const recordings = (): Recording[] => AGENTS.flatMap((agent) =>
  [...new Bun.Glob(`${agent.id}/recordings/*.{txt,ansi}`).scanSync({ cwd: import.meta.dir })].sort().map((name) => {
    const file = join(import.meta.dir, name);
    return { file, agent, result: join(dirname(file), `${basename(file).replace(/\.\w+$/, "")}.json`) };
  }));

export function resultOf({ file, agent }: Recording): unknown {
  const screen = readFileSync(file, "utf8");
  return { question: agent.question?.(screen) ?? null, input: agent.input?.(screen) ?? null, suggestion: agent.suggestion?.(screen) ?? null };
}

if (import.meta.main) for (const recording of recordings()) writeFileSync(recording.result, `${JSON.stringify(resultOf(recording), null, 1)}\n`);
