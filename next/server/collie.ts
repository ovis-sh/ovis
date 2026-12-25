import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** Files belonging to one Collie. Ovis owns only `.collie`; the work and memory files remain visible to the person. */
export interface CollieFiles {
  root: string;
  dot: string;
  agents: string;
  claude: string;
  memory: string;
  input: string;
  output: string;
  pane: string;
}

/**
 * Creates the stable folder for a Collie without starting an agent. Existing files are never replaced.
 * The parent is normally Ovis's state directory. A separate root keeps the channel's FIFO and output
 * away from the normal Work folders and lets a later client expose that folder as the Collie's home.
 */
export function collieFiles(parent: string, id = "collie"): CollieFiles {
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(id)) throw new Error("A Collie id must contain lowercase letters, numbers and hyphens");
  const root = join(parent, "Collie", id), dot = join(root, ".collie"), agents = join(dot, "AGENTS.md"), claude = join(dot, "CLAUDE.md"), memory = join(root, "MEMORY.md");
  mkdirSync(dot, { recursive: true, mode: 0o700 });
  if (!existsSync(agents)) writeFileSync(agents, "# Collie instructions\n\nThis folder belongs to one Ovis Collie.\n", { mode: 0o600 });
  if (!existsSync(claude)) writeFileSync(claude, "@AGENTS.md\n@../MEMORY.md\n", { mode: 0o600 });
  if (!existsSync(memory)) writeFileSync(memory, "# Memory\n\n", { mode: 0o600 });
  return { root, dot, agents, claude, memory, input: join(dot, "in"), output: join(dot, "out"), pane: join(dot, "pane") };
}

export function readColliePane(path: string): string | null {
  try { const pane = readFileSync(path, "utf8").trim(); return pane || null; } catch { return null; }
}

export function writeColliePane(path: string, pane: string): void { writeFileSync(path, `${pane}\n`, { mode: 0o600 }); }
