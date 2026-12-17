import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename } from "node:path";
import { agentSessionKey } from "../../../../packages/protocol/live-session.ts";
import { labelledAgent } from "../../../../packages/protocol/supported-agents.ts";
import { isPiProcess, type PiTranscriptOptions, type piTranscriptPath } from "./pi.ts";

type Found = NonNullable<Awaited<ReturnType<typeof piTranscriptPath>>>;
type Agent = NonNullable<PiTranscriptOptions["agent"]>;

/**
 * A stand-in for piTranscriptPath that refuses what the real lookup refuses. herdr's agent record (the caller's
 * `options.agent` when given, else `agent`) must name Pi; a report on it must be herdr's own Pi path report, told to
 * `onAgent` as the real lookup tells it, and for a confirmed lookup name the found file as Pi wrote it; a lookup that needs
 * the branch (requireBranch, confirmExtensionSession) needs the extension's selection, which an unwritten session never has.
 * Pi must still be the one Pi in front (`processesAfter`, the same PID as in `options.processes` when that names one), and
 * a branch the extension could not have named fails it. A written session's file must exist. A confirmed lookup reads
 * herdr's record again (`agentAfter`, else `agent`): another terminal, a lost report or another report fails it, and a
 * report that appears there passes only when it names the found file. The file it returns is the one it authorized,
 * symlinks resolved.
 *
 * Not modeled (the real lookup in apps/host/core/pi-branch.test.ts covers these): the order of its reads (a change between
 * them), a file replaced or emptied in place (callers give a fixed `identity`), and the session store and agent directory
 * each Pi process names.
 */
export async function heldToPiLookup(options: PiTranscriptOptions | undefined, agent: () => Promise<Agent | null>, found: Found | null): Promise<Found | null> {
  const record = options?.agent !== undefined ? options.agent : await agent();
  if (!record || labelledAgent(record.agent) !== "pi" || found === null) return null;
  const session = record.agent_session;
  if (session && (session.agent !== "pi" || session.source !== "herdr:pi" || session.kind !== "path" || typeof session.value !== "string")) return null;
  options?.onAgent?.(record);
  if ((options?.requireBranch || options?.confirmExtensionSession) && !("path" in found && found.selection)) return null;
  const selection = "path" in found ? found.selection : undefined;
  if (selection && (!selection.leaf.trim() || selection.leaf.length > 256 || !/^\S{1,128}$/.test(selection.generation))) return null;
  if (options?.processesAfter) {
    const pis = (await options.processesAfter())?.filter((entry) => isPiProcess(entry.argv ?? [])) ?? [];
    const first = options.processes?.filter((entry) => isPiProcess(entry.argv ?? []));
    if (pis.length !== 1 || (first?.length === 1 && pis[0]!.pid !== first[0]!.pid)) return null;
  }
  const path = "unwritten" in found ? found.unwritten.path : found.path;
  if (options?.confirmExtensionSession && session && session.value !== path) return null;
  if (!("path" in found)) return found;
  if (!existsSync(path)) return null;
  if (options?.confirmExtensionSession) {
    const again = await (options.agentAfter ?? agent)();
    const before = agentSessionKey(session ?? null), after = agentSessionKey(again?.agent_session ?? null);
    const appeared = before === null && again?.agent_session?.source === "herdr:pi" && again.agent_session.kind === "path" && again.agent_session.value === path;
    if (!again || labelledAgent(again.agent) !== "pi" || again.terminal_id !== record.terminal_id || (after !== before && !appeared)) return null;
  }
  return { ...found, path: realpathSync(path) };
}

/** herdr's agent record for a Pi pane whose terminal shares its ID, with no session report unless `extra` gives one. */
export const piRecord = (paneId: string, extra: Partial<Agent> = {}): Agent => ({
  agent: "pi", agent_status: "idle", focused: false, revision: 0, pane_id: paneId, tab_id: "t", workspace_id: "w", terminal_id: paneId,
  agent_session: null, ...extra,
}) as Agent;

/**
 * The file and branch the Ovis extension would prove for a session Pi writes in a line: the last entry is the selected
 * leaf, and there is no selection before the first message (apps/host/integrations/pi-ask.ts branchState).
 */
export function linearPiFound(path: string): Found {
  if (!existsSync(path)) return { unwritten: { id: basename(path, ".jsonl"), path } };
  const entries = readFileSync(path, "utf8").split("\n").flatMap((line) => {
    try { const entry = JSON.parse(line) as { id?: unknown; type?: unknown }; return typeof entry.id === "string" ? [entry] : []; } catch { return []; }
  });
  const written = statSync(path, { bigint: true });
  const leaf = entries.at(-1)?.id as string | undefined;
  return { path, agentDir: null, identity: `${written.dev}:${written.ino}`,
    ...(leaf && entries.some((entry) => entry.type === "message") ? { selection: { generation: "linear", leaf } } : {}) };
}
