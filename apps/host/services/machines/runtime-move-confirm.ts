import { readAgyStore } from "../../agents/agy/agy-store.ts";
import { omoForegroundSession } from "../../agents/omo/omo.ts";
import { paneGet, paneProcessInfo } from "../../herdr/client.ts";

/** The process holding this conversation now, on the source by default or the move's explicit destination socket. */
export async function resumedAgentPid(agent: "agy" | "omo", paneId: string, sessionId: string, socket?: string): Promise<number | null> {
  if (agent === "agy") {
    const store = await readAgyStore({ pane_id: paneId, agent }, socket);
    return store?.session === sessionId ? store.pid : null;
  }
  try {
    const [pane, info] = await Promise.all([paneGet(paneId, socket), paneProcessInfo(paneId, socket)]);
    if (pane.pane_id !== paneId || info?.pane_id !== paneId || info.other_machine) return null;
    // A move has no preferred holder. Two holders in one job leave the visible session unclear.
    let owner: number | null = null;
    for (const entry of info.foreground_processes ?? []) {
      const held = await omoForegroundSession(pane, [entry]);
      if (held.state === "none") continue;
      if (owner !== null || held.state !== "held" || held.sessionId !== sessionId) return null;
      owner = held.pid;
    }
    return owner;
  } catch { return null; }
}
