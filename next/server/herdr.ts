import * as z from "zod/mini";
import { agentNamed } from "../agents/index.ts";
import { Status } from "../protocol/v1.ts";
import { ask } from "./ask.ts";
import { type Runtime, titleOf } from "./runtime.ts";

const text = z.nullish(z.string());

/** What is read of herdr's `session.snapshot`; it says a lot more. */
const Snapshot = z.object({
  snapshot: z.object({
    version: z.string(),
    workspaces: z.array(z.object({ workspace_id: z.string(), label: z.string() })),
    panes: z.array(z.object({
      pane_id: z.string(), workspace_id: z.string(), agent: text, agent_status: z.catch(Status, "unknown"),
      label: text, title: text, terminal_title: text, foreground_cwd: text, cwd: text,
    })),
  }),
});

/** herdr 1, over its socket. */
export function herdr(socket: string): Runtime {
  return {
    kind: "herdr",
    async read() {
      const { version, workspaces, panes } = Snapshot.parse(await ask(socket, "session.snapshot")).snapshot;
      return {
        version,
        workspaces: workspaces.map(({ workspace_id: id, label }) => ({
          kind: "workspace", id, name: label, panes: panes.filter((pane) => pane.workspace_id === id).map((pane) => pane.pane_id),
        })),
        panes: panes.map((pane) => {
          const agent = pane.agent ? agentNamed(pane.agent) : null;
          const folder = pane.foreground_cwd || pane.cwd || "";
          return {
            kind: "pane", id: pane.pane_id, agent, status: pane.agent_status, folder,
            title: titleOf(pane.label, agent, pane.title || pane.terminal_title, folder),
          };
        }),
      };
    },
  };
}
