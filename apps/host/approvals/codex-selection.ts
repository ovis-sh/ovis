import { closeSync, constants, fstatSync, openSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isObject, type Json } from "./codex-server-wire.ts";

export const VIEW_CHOICE = "selection.json";
export interface ViewerChoice { readonly threadId: string; readonly selection: string; readonly fresh: boolean }

function parse(text: string): Json | null {
  try {
    const data: unknown = JSON.parse(text);
    return isObject(data) ? data : null;
  } catch { return null; }
}

function id(value: unknown): value is string {
  return typeof value === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(value);
}

/** The private TUI's own requests distinguish an idle /resume from the
 * observer's subscriptions. Keep only the pending RPC id and the last choice. */
export function createViewerSelection(dir: string) {
  const file = join(dir, VIEW_CHOICE);
  let pending: { request: string | number; resume?: string; fresh: boolean } | null = null;
  let current: string | null = null;
  const publish = (choice: ViewerChoice | null) => {
    current = choice?.threadId ?? null;
    const tmp = join(dir, crypto.randomUUID());
    writeFileSync(tmp, JSON.stringify(choice), { flag: "wx", mode: 0o600 });
    renameSync(tmp, file);
  };
  return {
    request(text: string) {
      const packet = parse(text);
      const method = packet?.["method"];
      const request = packet?.["id"];
      if (typeof request !== "number" && typeof request !== "string") return;
      const params = packet?.["params"];
      if (!isObject(params)) return;
      if (method === "thread/unsubscribe" && current && params["threadId"] === current) {
        publish(null);
        return;
      }
      if (method !== "thread/start" && method !== "thread/resume" && method !== "thread/fork") return;
      if (params["ephemeral"] === true || (params["threadSource"] != null && params["threadSource"] !== "user")) return;
      const resume = params["threadId"];
      pending = { request, fresh: method === "thread/start", ...(method === "thread/resume" && id(resume) ? { resume } : {}) };
      publish(null);
    },
    response(text: string) {
      if (!pending) return;
      const packet = parse(text);
      if (!packet || packet["method"] !== undefined || packet["id"] !== pending.request) return;
      const which = pending;
      pending = null;
      const result = packet["result"];
      const thread = isObject(result) ? result["thread"] : null;
      if (packet["error"] || !isObject(thread) || thread["ephemeral"] === true || thread["parentThreadId"] != null) return;
      const threadId = thread["id"];
      if (!id(threadId) || (which.resume && which.resume !== threadId)) return;
      publish({ threadId, selection: crypto.randomUUID(), fresh: which.fresh });
    },
    close() {
      pending = null;
      publish(null);
    },
  };
}

/** A launch-local atomic record. Recheck it synchronously at the write gate
 * even when the filesystem notification is still in the event queue. */
export function viewerSelection(dir: string): ViewerChoice | null {
  let file: number | undefined;
  try {
    file = openSync(join(dir, VIEW_CHOICE), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = fstatSync(file);
    if (!stat.isFile() || stat.uid !== process.getuid?.() || (stat.mode & 0o777) !== 0o600 || stat.size > 512) return null;
    const choice = parse(readFileSync(file, "utf8"));
    if (!choice) return null;
    const { threadId, selection, fresh } = choice;
    return id(threadId) && id(selection) && typeof fresh === "boolean" ? { threadId, selection, fresh } : null;
  } catch { return null; }
  finally { if (file !== undefined) closeSync(file); }
}
