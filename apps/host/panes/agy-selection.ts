import { createHash } from "node:crypto";
import { lstatSync } from "node:fs";
import { isAbsolute } from "node:path";
import type { HerdrPane } from "../../../packages/protocol/protocol.ts";
import { paneRead } from "../herdr/client.ts";
import { writtenSessions } from "./transcript-state.ts";
import { FileBusyError } from "../platform/file-pool.ts";
import { agyCatalogOffThread, agyDatabasePath, AgyUnavailable } from "../agents/agy/agy.ts";
import { agyFreshSession, agyOpeningVisit, agyShown, agyVisit, resolveAgyStore, sameAgyStore, type AgyStore } from "../agents/agy/agy-store.ts";
import { agyFirstRequest } from "../agents/agy/agy-delivery.ts";

/** Agy may ask about the folder before it creates any conversation. Only its
 * native, parsed trust card can use this process identity. Never use it to send
 * a message, answer a tool prompt or select a worker. */
export async function agyTrustTarget(pane: HerdrPane): Promise<string | null> {
  const cwd = pane.foreground_cwd || pane.cwd;
  if (pane.agent !== "agy" || pane.agent_status !== "blocked" || pane.agent_kind !== "permission"
    || pane.agent_message?.trim() !== "Trust this folder?" || !pane.terminal_id || !cwd
    || !isAbsolute(cwd) || /[\r\n]/.test(cwd) || process.env["OVIS_HC_MACHINE"]) return null;
  const live = await agyShown(pane);
  if (!live || live.session !== null) return null;
  const identity = [pane.workspace_id, pane.tab_id, pane.pane_id, pane.terminal_id, live.pid, live.started, cwd];
  return "trust:agy:" + createHash("sha256").update(JSON.stringify(identity)).digest("hex");
}

/** An opaque send guard. A stale transcript or a runtime's last session report is insufficient. */
export function agyBinding(pane: Pick<HerdrPane, "pane_id" | "agent" | "terminal_id">, selection: string | undefined | null, lifetime?: string): string | null {
  return pane.agent === "agy" && pane.terminal_id && lifetime && selection && !process.env["OVIS_HC_MACHINE"]
    ? JSON.stringify(["agy", lifetime, pane.pane_id, pane.terminal_id, selection]) : null;
}

function fileSelection(visit: string | undefined, store: AgyStore, path: string, file: { dev: bigint; ino: bigint }) {
  return createHash("sha256").update(JSON.stringify([
    visit, store.pid, store.started, store.session, path, String(file.dev), String(file.ino),
  ])).digest("hex");
}

/** A first report must prove both the original empty selection and its exact task in the new ledger. */
export async function agyFirstTask(pane: HerdrPane, lifetime: string, binding: string) {
  const id = pane.pane_id;
  const store = await resolveAgyStore(pane);
  const visit = agyVisit(id);
  if (!store?.ledgerIdentity || !visit) return null;
  const request = await agyFirstRequest(store);
  if (!request || agyBinding(pane, await agySelection(id), lifetime) !== binding || agyVisit(id) !== visit) return null;
  const origins: string[] = [];
  const empty = agyOpeningVisit(id);
  if (empty) origins.push(`unwritten:agy:${id}:${store.pid}:${store.started}:${empty}`);
  const path = agyDatabasePath(store.path);
  const file = lstatSync(path, { throwIfNoEntry: false, bigint: true });
  if (file?.isFile() && file.nlink === 1n) origins.push(fileSelection(visit, store, path, file));
  return { request, bindings: origins.map(selection => agyBinding(pane, selection, lifetime)) };
}

/** Private generation for pane writes and card IDs. Not a session-addressable transport. */
export async function agySelection(paneId: string, pasted?: string): Promise<string | null> {
  const pane = { agent: "agy", pane_id: paneId };
  const store = await resolveAgyStore(pane);
  const visit = agyVisit(paneId);
  if (store) {
    const stat = (path: string) => lstatSync(path, { throwIfNoEntry: false, bigint: true });
    const transcript = stat(store.path);
    const path = transcript ? store.path : agyDatabasePath(store.path);
    const file = transcript ?? stat(path);
    if (!file?.isFile() || file.nlink !== 1n) return null;
    if (!transcript) {
      // Before the first turn only the empty catalog has a file identity. Recheck
      // the owner and both paths after reading the SQLite snapshot off-thread.
      try {
        if ((await agyCatalogOffThread(store.path)).indices.size !== 0) return null;
      } catch (error) {
        if (error instanceof AgyUnavailable || error instanceof FileBusyError) return null;
        throw error;
      }
      if (!sameAgyStore(store, await resolveAgyStore(pane)) || visit !== agyVisit(paneId) || stat(store.path)
        || writtenSessions.has(`agy-transcript\0${store.path}`)) return null;
      const current = stat(path);
      if (current?.dev !== file.dev || current.ino !== file.ino) return null;
    }
    return fileSelection(visit, store, path, file);
  }
  // A proven unused process may accept its first message, but never inherit a queued
  // message or answer from a conversation whose lock just disappeared.
  const screen = await paneRead({ paneId, source: "detection", format: "text" });
  const fresh = await agyFreshSession(pane, screen.text, pasted);
  return fresh && visit === agyVisit(paneId) ? `${fresh}:${visit}` : null;
}
