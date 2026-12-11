import type { ServerMessage, SessionSnapshot } from "../../../../packages/protocol/protocol.ts";

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const listIfThere = (value: unknown): boolean => value === undefined || (Array.isArray(value) && value.every(isRecord));
const textIfThere = (value: unknown): boolean => value === undefined || typeof value === "string";
/** A pane or agent row as this server reads it: it names its pane, its agent is text or none, its tokens an object. */
const row = (value: unknown): boolean => isRecord(value) && typeof value["pane_id"] === "string"
  && (value["agent"] === null || textIfThere(value["agent"])) && textIfThere(value["agent_status"])
  && (value["tokens"] === undefined || isRecord(value["tokens"]));
const paneRows = (value: unknown): boolean => Array.isArray(value) && value.every(row);

/**
 * Another PC's snapshot, when it has the shape this server walks without a check of its own: panes and agents are
 * lists of rows that name their pane (with an agent and status as text, and tokens as an object, where there), workspaces
 * and tabs (when there) are lists of objects, and its finish run is a text. null: a snapshot this server cannot use, from
 * the status socket or a read of /api/session: kept, it would break every later roster this server sends.
 */
export function remoteSnapshot(value: unknown): SessionSnapshot | null {
  if (!isRecord(value) || !paneRows(value["panes"]) || !paneRows(value["agents"])) return null;
  if (!listIfThere(value["workspaces"]) || !listIfThere(value["tabs"]) || !textIfThere(value["finish_epoch"])) return null;
  return value as unknown as SessionSnapshot;
}

/**
 * A frame from another PC's status socket, as far as this server acts on it: a JSON object with a type, and a
 * snapshot, pane-status or pane-exited frame with what this server reads of it. null for anything else, which this
 * server leaves unread: a status frame that names no pane would otherwise drop every finish this PC holds.
 */
export function remoteFrame(raw: string): ServerMessage | null {
  let value: unknown;
  try { value = JSON.parse(raw); } catch { return null; }
  if (!isRecord(value) || typeof value["type"] !== "string") return null;
  if (value["type"] === "snapshot" && remoteSnapshot(value["snapshot"]) === null) return null;
  if (value["type"] === "pane-status" && (typeof value["pane_id"] !== "string" || typeof value["agent_status"] !== "string"
    || !textIfThere(value["finish_epoch"]) || !(value["finish_id"] === undefined || Number.isSafeInteger(value["finish_id"])))) return null;
  if (value["type"] === "pane-exited" && typeof value["pane_id"] !== "string") return null;
  return value as unknown as ServerMessage;
}
