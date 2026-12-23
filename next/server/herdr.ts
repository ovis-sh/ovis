import * as z from "zod/mini";
import { agentNamed } from "../agents/index.ts";
import { Status } from "../protocol/v1.ts";
import { ask as askOne } from "./ask.ts";
import { pasted, type Runtime, titleOf } from "./runtime.ts";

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

const Info = z.object({
  pane: z.object({
    foreground_cwd: text, cwd: text, agent_session: z.nullish(z.object({ value: z.string() })),
    scroll: z.nullish(z.object({ offset_from_bottom: z.number(), viewport_rows: z.number() })),
  }),
});
const Agents = z.object({
  agents: z.array(z.object({ pane_id: z.string(), terminal_id: z.string(), agent: text, agent_status: z.catch(Status, "unknown"), state_change_seq: z._default(z.number(), 0) })),
});
const Processes = z.object({
  process_info: z.object({ foreground_process_group_id: z.nullish(z.number()), foreground_processes: z.array(z.object({ pid: z.number(), argv: z.nullish(z.array(z.string())) })) }),
});
const Read = z.object({ read: z.object({ text: z.string() }) });

/** herdr 1, over its socket. */
export function herdr(socket: string): Runtime {
  let last: Promise<unknown> = Promise.resolve();
  /** One after the other, 1 ms each: of calls that come together herdr lets some wait for its next look, 100 ms later. */
  const ask = (method: string, params?: object): Promise<unknown> => {
    const answer = last.then(() => askOne(socket, method, params));
    last = answer.catch(() => {});
    return answer;
  };
  const info = async (pane_id: string) => Info.parse(await ask("pane.get", { pane_id })).pane;
  const text = async (pane_id: string, how: object): Promise<string> => Read.parse(await ask("pane.read", { pane_id, ...how })).read.text.replaceAll("\r\n", "\n");
  return {
    kind: "herdr",
    async read() {
      const { version, workspaces, panes } = Snapshot.parse(await ask("session.snapshot")).snapshot;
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
    async state(pane) {
      const found = Agents.parse(await ask("agent.list")).agents.find(({ pane_id }) => pane_id === pane);
      return found?.agent ? { agent: found.agent, status: found.agent_status, mark: `${found.terminal_id}.${found.state_change_seq}`, since: null } : null;
    },
    async screen(pane) {
      const [{ scroll }, visible] = await Promise.all([info(pane), text(pane, { source: "visible", format: "ansi", strip_ansi: false })]);
      // `visible` is what somebody scrolled to; `recent` ends where the screen does, and may begin above a screen with empty rows
      return scroll?.offset_from_bottom ? await text(pane, { source: "recent", format: "ansi", strip_ansi: false, lines: scroll.viewport_rows }) : visible;
    },
    // asked for its colours, herdr leaves a program's wheel alone: for the bare text it turns the wheel of an idle agent, in front of whoever looks
    history: async (pane, lines) => Bun.stripANSI(await text(pane, { source: "recent_unwrapped", format: "ansi", strip_ansi: false, lines })),
    async type(pane_id, input) {
      if ("key" in input) await ask("pane.send_keys", { pane_id, keys: [input.key] });
      else await ask("pane.send_text", { pane_id, text: pasted(input.text) });
    },
    async running(pane) {
      const [{ foreground_cwd, cwd, agent_session }, answer] = await Promise.all([info(pane), ask("pane.process_info", { pane_id: pane })]);
      const { foreground_process_group_id: own, foreground_processes: processes } = Processes.parse(answer).process_info;
      return {
        folder: foreground_cwd || cwd || "", session: agent_session?.value ?? null,
        processes: processes.map(({ pid, argv }) => ({ pid, argv: argv ?? [] })).sort((a, b) => Number(b.pid === own) - Number(a.pid === own)),
      };
    },
  };
}
