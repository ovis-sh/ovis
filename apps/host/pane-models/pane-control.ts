/**
 * The control boundary of a pane: the one place that decides how the chat reaches the agent a terminal pane runs. Where
 * the agent serves a channel into that very process, an action goes there as data (live); where it does not, it is
 * typed into the pane as before (typed); where neither is safe, the chat says so (the terminal).
 *
 * Today it holds the model and the reasoning effort (ModelControl): a Codex on the app server Ovis started for it
 * (approvals/codex.ts: `thread/settings/update`, read back with `thread/read`), else an OmO or pi terminal's control
 * socket (omo-model.ts), else a plain pi's web UI extension (pi-model.ts). Claude Code has neither: it takes its own
 * `/model` typed safely into the pane when herdr-core runs locally (type-command.ts), confirmed from its transcript
 * (claude-model.ts). Any other TUI has none.
 *
 * A live control is bound to what it was resolved for (Binding): the pane's terminal and the thread, socket or process
 * its channel belongs to. A change runs at the pane's write gate like a typed one (terminal/input-ledger.ts
 * `admitted`): it waits out another connection's typing lease, checks its binding there, and is told to the input
 * ledger once, when its request goes. A change whose binding no longer holds sends nothing and is never typed instead.
 */
import { servedModelChange, servedModels, servedStatus } from "../approvals/codex.ts";
import { codexDisagrees } from "../panes/command-data-send.ts";
import { omoPaneSocket } from "../panes/omo-pane-socket.ts";
import { paneConversation } from "../panes/conversation.ts";
import { paneGet } from "../herdr/client.ts";
import { admitted, liveRequest, ovisWriter, type Writer } from "../terminal/input-ledger.ts";
import type { HerdrPane } from "../../../packages/protocol/protocol.ts";
import { piForegroundBridge } from "../agents/pi/pi.ts";
import { claudeModelControl, claudeModelList } from "./claude-model.ts";
import { ModelChangeFailed, type ModelControl, type MayWrite } from "./model-control.ts";
import { omoModelControl } from "./omo-model.ts";
import { piModelControl } from "./pi-model.ts";
import { canTypeTerminalCommand, typeTerminalCommand } from "./type-command.ts";

/**
 * What a live control was resolved for: `holds` asks again whether the pane still shows it (its terminal, and the
 * thread, socket or process of its channel), and `lost` is what the user reads when it no longer does.
 */
interface Binding {
  holds(): Promise<boolean>;
  readonly lost: string;
}

/** A control whose requests go as data on a channel of the agent's own, each asking `mayWrite` right before it goes. */
interface LiveControl {
  readonly binding: Binding;
  control(mayWrite: MayWrite): ModelControl;
}

const codexWords: Record<"refused" | "unsent" | "unknown", string> = {
  refused: "Codex refused the change",
  unsent: "Codex shows another conversation in this pane now; change the model in its terminal",
  unknown: "Codex did not answer the change; check its terminal",
};
const AGENT_CHANGED = "The agent in this pane changed: pick again from its list";

/** The same terminal as `pane`, still running `agent` (herdr names an OmO pane `pi`). */
const sameTerminal = (pane: HerdrPane, now: HerdrPane | null, agents: readonly string[]): boolean =>
  now !== null && now.terminal_id === pane.terminal_id && agents.includes(now.agent ?? "");

/** A Codex on the server Ovis started for it, bound to the thread the pane shows now. */
function codexLive(pane: HerdrPane): LiveControl | null {
  const threadId = servedStatus(pane.pane_id)?.threadId;
  if (threadId === undefined || codexDisagrees(pane, threadId)) return null;
  const binding: Binding = {
    holds: async () => {
      if (servedStatus(pane.pane_id)?.threadId !== threadId) return false;
      const now = await paneGet(pane.pane_id).catch(() => null);
      return sameTerminal(pane, now, ["codex"]) && !codexDisagrees(now!, threadId);
    },
    lost: codexWords.unsent,
  };
  return {
    binding,
    control: (mayWrite) => ({
      read: async () => await binding.holds() ? await servedModels(pane.pane_id) : null,
      change: async (change) => {
        const answer = await servedModelChange(pane.pane_id, threadId, change, mayWrite);
        if (answer !== "applied") throw new ModelChangeFailed(codexWords[answer]);
      },
    }),
  };
}

/** An OmO or pi terminal through its control socket, else a plain pi through Ovis's pi extension, bound to its terminal. */
async function socketLive(pane: HerdrPane): Promise<LiveControl | null> {
  const socket = await omoPaneSocket(pane);
  if (socket !== null) {
    // omoPaneSocket asks again for the same terminal and session, and the socket the same process listens on
    return { binding: { holds: async () => await omoPaneSocket(pane) === socket, lost: AGENT_CHANGED }, control: (mayWrite) => omoModelControl(socket, mayWrite) };
  }
  if (pane.agent !== "pi") return null;
  const front = async () => sameTerminal(pane, await paneGet(pane.pane_id).catch(() => null), ["pi"]);
  return {
    binding: { holds: front, lost: AGENT_CHANGED },
    // found again before each call, as long as the pane still shows the same terminal running pi
    control: (mayWrite) => piModelControl(pane.pane_id, async () => await front() ? await piForegroundBridge(pane.pane_id) : null, undefined, mayWrite),
  };
}

/**
 * A live control as the pane's other writers meet it: a change admitted at the pane's write gate as `writer`, its
 * binding checked there, and told to the input ledger when its request goes (a reply that refuses it after included).
 */
function atTheGate(paneId: string, writer: Writer, live: LiveControl): ModelControl {
  const control = live.control(() => liveRequest(paneId, writer));
  return {
    read: () => control.read(),
    change: async (change) => {
      const lost = await admitted(paneId, writer, async () => await live.binding.holds() ? undefined : live.binding.lost, async () => { await control.change(change); });
      if (typeof lost === "string") throw new ModelChangeFailed(lost);
    },
  };
}

type ConfirmModelSwitch = (paneId: string, label: string, card: string | null) => Promise<{ card: string; answered: boolean } | null>;

function claudeTerminalControl(paneId: string, confirm: ConfirmModelSwitch | undefined): ModelControl {
  return claudeModelControl({
    offered: () => claudeModelList(),
    ...(confirm && { confirm: (label, card) => confirm(paneId, label, card) }),
    reported: async () => {
      const { metadata } = await paneConversation(paneId, undefined, { prompts: 1 });
      return { model: metadata.model, effort: metadata.reasoning_effort };
    },
    // asked again in the pane's queue (with Claude's box drawn and empty): the pane may have left Claude since it was read
    type: (text) => typeTerminalCommand(paneId, "claude", text, async () => (await paneGet(paneId)).agent === "claude"),
  });
}

/**
 * Why the model of the TUI in a pane with no controls is picked in its terminal, for the agents that have a `/model` of
 * their own but no safe way here to list and confirm it; null for any other.
 */
const IN_TERMINAL: Record<string, string> = {
  // omp's model catalog may refresh its sign-in, which Ovis never starts (conversation.ts)
  omp: "omp lists its models only by refreshing its sign-in: pick one in its terminal with /model",
  copilot: "Copilot lists its models only in a new session: pick one in its terminal with /model",
  claude: "Ovis types /model for Claude Code only on herdr-core: pick one in its terminal",
};
/** where safe typing is available but Claude Code gave Ovis no models to pick from (claude-model.ts) */
const CLAUDE_UNLISTED = "Ovis could not read Claude Code's models: pick one in its terminal with /model";
export async function terminalModelReason(paneId: string): Promise<string | null> {
  const agent = (await paneGet(paneId)).agent ?? "";
  return agent === "claude" && canTypeTerminalCommand() ? CLAUDE_UNLISTED : IN_TERMINAL[agent] ?? null;
}

/**
 * The controls of the agent in terminal pane `paneId`, resolved now, or null where it cannot be asked as data. A live
 * one changes as `writer` at the pane's write gate; Claude Code's typed `/model` goes through its own (type-command.ts).
 */
export async function paneControl(paneId: string, confirm?: ConfirmModelSwitch, writer: Writer = ovisWriter("http")): Promise<ModelControl | null> {
  const pane = await paneGet(paneId);
  if (pane.agent === "claude") return canTypeTerminalCommand() ? claudeTerminalControl(paneId, confirm) : null;
  const live = pane.agent === "codex" ? codexLive(pane) : pane.agent === "omo" || pane.agent === "pi" ? await socketLive(pane) : null;
  return live === null ? null : atTheGate(paneId, writer, live);
}
