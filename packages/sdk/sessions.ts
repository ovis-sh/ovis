import type { PanePromptResponse, PromptAnswer } from "../protocol/pane-prompt.ts";
import { answerPrompt, promptState } from "./resource-requests.ts";
import { sidebarAgents } from "../protocol/agent-roster.ts";
import type { ConversationResponse } from "../protocol/conversation.ts";
import { sessionBinding, type SessionTarget, type TargetRefusal } from "../protocol/live-session.ts";
import { machinePath } from "../protocol/machines.ts";
import type { PaneModelChange, PaneModelChanged, PaneModelState } from "../protocol/pane-model.ts";
import type { HerdrPane, SessionSnapshot } from "../protocol/protocol.ts";
import type { SlashCommand } from "../protocol/slash-commands.ts";
import { openSessionEvents, type OvisEventsOptions, type SessionEventStream, type TrackEventStream } from "./events.ts";
import { assertKnownKeys, OvisError } from "./errors.ts";
import { createSessionHistoryApi, type SessionHistoryApi } from "./session-history.ts";
import { submitAgentMessageNow, submitDelegatedTask, type SessionSendOptions, type TerminalHandle, type TerminalsApi, type TerminalSendResult } from "./terminals.ts";
import { conversationUrl, createTab, PAGE_KEYS, paneCommands, paneModel, readConversation, updatePaneModel, type ConversationPage } from "./session-requests.ts";
import { DELEGATE_PATH, DELEGATION_CANCEL_PATH, DELEGATIONS_PATH, type DelegateAccepted, type Delegation } from "../protocol/delegation.ts";
import { LOCAL_MACHINE } from "../protocol/machines.ts";
import { assertValidMachineId, requestJson, sendSessionChange, type OvisTransport } from "./transport.ts";

export interface LiveSession {
  readonly target: SessionTarget | null;
  /** Why the host can offer no target for this pane, when it names a reason (`target` is then null). */
  readonly targetRefusal: TargetRefusal | null;
  readonly paneId: string;
  readonly terminalId: string;
  readonly workspaceId: string;
  readonly tabId: string;
  readonly agent: string | null;
  readonly label: string | null;
  readonly status: HerdrPane["agent_status"];
  readonly session: HerdrPane["agent_session"];
}

interface RequestOptions {
  readonly signal?: AbortSignal | undefined;
}

export interface ModelChangeOptions extends RequestOptions {
  readonly binding?: string | undefined;
}

export interface SessionReadOptions extends RequestOptions, ConversationPage {}

/** A live pane follows the agent currently in it. A saved conversation has a separate history ID. */
export interface SessionHandle {
  readonly paneId: string;
  readonly terminal: TerminalHandle;
  events(options?: OvisEventsOptions): SessionEventStream;
  read(options?: SessionReadOptions): Promise<ConversationResponse>;
  prompt(options?: RequestOptions): Promise<PanePromptResponse>;
  answer(answer: Omit<PromptAnswer, "pane_id">, options?: RequestOptions): Promise<void>;
  commands(options?: RequestOptions): Promise<SlashCommand[]>;
  model(options?: RequestOptions): Promise<PaneModelState>;
  setModel(model: string, options?: ModelChangeOptions): Promise<PaneModelChanged>;
  setReasoning(effort: string, options?: ModelChangeOptions): Promise<PaneModelChanged>;
  send(message: string, options?: SessionSendOptions): Promise<TerminalSendResult>;
}

/**
 * A task for another agent's pane of this PC (packages/protocol/delegation.ts). `from` is the delegator's own pane.
 * `to` with its row's `target` (sessions.list) names an open pane; `open` starts the agent in a new tab of a workspace
 * and waits up to `waitMs` for the host to confirm its conversation. `key` makes the call idempotent: the same key and
 * task answers the task it made and never types it twice.
 */
export interface DelegateOptions extends RequestOptions {
  readonly from: string;
  readonly message: string;
  readonly key: string;
  readonly to?: string | undefined;
  readonly target?: SessionTarget | undefined;
  readonly open?: { readonly agent: string; readonly workspaceId: string; readonly label?: string | undefined } | undefined;
  readonly waitMs?: number | undefined;
}

/** `since` with `waitMs`: the answer waits until a listed task changed after `since` (a task's `updated_at`). */
export interface DelegationsOptions extends RequestOptions {
  readonly paneId?: string | undefined;
  readonly id?: string | undefined;
  readonly since?: number | undefined;
  readonly waitMs?: number | undefined;
}

/** `by`: the delegator's pane, which an agent must name. `takeBack`: the delegator takes the task over again. */
export interface CancelDelegationOptions extends RequestOptions {
  readonly by?: string | undefined;
  readonly takeBack?: boolean | undefined;
}

export interface SessionsApi extends SessionHistoryApi {
  list(options?: RequestOptions): Promise<LiveSession[]>;
  get(paneId: string): SessionHandle;
  delegate(options: DelegateOptions): Promise<Delegation>;
  delegations(options?: DelegationsOptions): Promise<Delegation[]>;
  cancelDelegation(id: string, options?: CancelDelegationOptions): Promise<Delegation>;
}

const OPEN_WAIT_MS = 60_000;

function requiredText(value: unknown, field: string): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new OvisError({ kind: "usage", code: "invalid_delegation", message: `sessions.delegate requires a non-empty ${field}.` });
  }
  return value;
}

/** The pane offers no verified conversation: nothing is sent, and the person continues in its Terminal. */
function noTarget(paneId: string, refusal: TargetRefusal | null | undefined): OvisError {
  return new OvisError({
    kind: "unsupported", code: "delegation_target_required",
    message: refusal?.message ?? "This pane offers no verified conversation to send a task to. Use its Terminal.",
    hint: "Tell the person, and offer the pane's Terminal instead.",
    details: { pane_id: paneId, terminal: paneId, ...(refusal ? { refusal: refusal.code } : {}) },
  });
}

export function createSessionsApi(transport: OvisTransport, terminals: TerminalsApi, machineId = "local", track?: TrackEventStream): SessionsApi {
  const readJson = <T>(url: string, init: RequestInit) => requestJson<T>(transport, url, { cache: "no-store", ...init });

  function get(paneId: string): SessionHandle {
    const terminal = terminals.get(paneId);
    const change = async (body: PaneModelChange, options: ModelChangeOptions = {}) => {
      assertKnownKeys({ ...options }, ["signal", "binding"], "sessions.model");
      if (options.binding !== undefined) {
        if (typeof options.binding !== "string" || !options.binding) {
          throw new OvisError({ kind: "usage", code: "invalid_binding", message: "Pass the binding from the pane's model choices." });
        }
        body.binding = options.binding;
      }
      const choice = "model" in body ? body.model : body.effort;
      if (typeof choice !== "string" || !choice.trim()) {
        throw new OvisError({ kind: "usage", code: "invalid_model_choice", message: "Choose a model or effort offered by this pane." });
      }
      return updatePaneModel((url, data, signal) => sendSessionChange(transport, url, data, signal), machineId, body, options.signal);
    };
    return {
      paneId,
      terminal,
      events: (options) => openSessionEvents(transport, machineId, paneId, options, track),
      async read(options = {}) {
        const page = { ...options };
        assertKnownKeys(page, [...PAGE_KEYS, "signal"], "sessions.read");
        for (const key of PAGE_KEYS) {
          const value = page[key];
          if (value === undefined) continue;
          if (key === "prompts" ? typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 50
            : typeof value !== "string" || !value.trim()) {
            throw new OvisError({ kind: "usage", code: "invalid_page", message: `Invalid conversation page option: ${key}.` });
          }
        }
        return readConversation<ConversationResponse>(readJson, conversationUrl(paneId, machineId, page), { signal: page.signal });
      },
      async prompt(options = {}) {
        assertKnownKeys({ ...options }, ["signal"], "sessions.prompt");
        return promptState(readJson, machineId, paneId, options.signal);
      },
      async answer(answer, options = {}) {
        assertKnownKeys({ ...options }, ["signal"], "sessions.answer");
        const body = { ...answer };
        assertKnownKeys(body, ["prompt_id", "option_index", "option_indices", "custom_text", "step_back", "step_next", "step_index", "draft"], "sessions.answer");
        if (typeof body.prompt_id !== "string" || !body.prompt_id.trim()) {
          throw new OvisError({ kind: "usage", code: "invalid_prompt", message: "Pass the id of the prompt being answered." });
        }
        return answerPrompt((url, data, signal) => sendSessionChange(transport, url, data, signal), machineId, { ...body, pane_id: paneId }, options.signal);
      },
      async commands(options = {}) {
        assertKnownKeys({ ...options }, ["signal"], "sessions.commands");
        return paneCommands(readJson, machineId, paneId, options.signal);
      },
      async model(options = {}) {
        assertKnownKeys({ ...options }, ["signal"], "sessions.model");
        return paneModel(readJson, machineId, paneId, options.signal);
      },
      setModel: (model, options) => change({ pane_id: paneId, model }, options),
      setReasoning: (effort, options) => change({ pane_id: paneId, effort }, options),
      send: (message, options) => submitAgentMessageNow(transport, machineId, paneId, message, options),
    };
  }

  const { history, resume, observe } = createSessionHistoryApi(transport, machineId);
  const post = <T>(url: string, body: unknown, signal?: AbortSignal) => sendSessionChange<T>(transport, url, body, signal);

  async function delegations(options: DelegationsOptions = {}): Promise<Delegation[]> {
    assertKnownKeys({ ...options }, ["paneId", "id", "since", "waitMs", "signal"], "sessions.delegations");
    const query = new URLSearchParams();
    if (options.paneId !== undefined) query.set("pane_id", options.paneId);
    if (options.id !== undefined) query.set("id", options.id);
    if (options.since !== undefined) query.set("since", String(options.since));
    if (options.waitMs !== undefined) query.set("wait_ms", String(options.waitMs));
    const search = query.toString();
    const path = `${DELEGATIONS_PATH}${search ? `?${search}` : ""}`;
    return (await readJson<{ delegations: Delegation[] }>(path, { method: "GET", ...(options.signal && { signal: options.signal }) })).delegations;
  }

  /**
   * The new pane's target once the host confirms its conversation and the agent rests at its prompt, ready for a task:
   * each change of the pane asks again, until `waitMs`.
   */
  async function confirmedTarget(paneId: string, waitMs: number, signal?: AbortSignal): Promise<SessionTarget> {
    const row = async () => (await sessions.list(signal ? { signal } : {})).find((each) => each.paneId === paneId);
    const ready = (found: LiveSession | undefined): found is LiveSession & { target: SessionTarget } =>
      found?.target != null && (found.status === "idle" || found.status === "done");
    let found = await row();
    if (ready(found)) return found.target;
    const until = AbortSignal.any([AbortSignal.timeout(waitMs), ...(signal ? [signal] : [])]);
    const events = openSessionEvents(transport, machineId, paneId, { signal: until }, track);
    try {
      for await (const _event of events) {
        found = await row();
        if (ready(found)) return found.target;
      }
    } catch (error) {
      if (!until.aborted) throw error;
    } finally {
      await events.close();
    }
    if (found?.target) {
      throw new OvisError({ kind: "busy", code: "agent_not_ready", message: "The new agent did not come to rest at its prompt in time. Nothing was sent.",
        details: { pane_id: paneId } });
    }
    throw noTarget(paneId, found?.targetRefusal);
  }

  const sessions: SessionsApi = {
    history,
    resume,
    get,
    delegations,
    async delegate(options) {
      assertKnownKeys({ ...options }, ["from", "message", "key", "to", "target", "open", "waitMs", "signal"], "sessions.delegate");
      if (machineId !== LOCAL_MACHINE) {
        throw new OvisError({ kind: "unsupported", code: "delegation_elsewhere", message: "Delegate to an agent of the PC this agent runs on." });
      }
      const from = requiredText(options.from, "from");
      const message = requiredText(options.message, "message");
      const key = requiredText(options.key, "key");
      if ((options.to === undefined) === (options.open === undefined)) {
        throw new OvisError({ kind: "usage", code: "invalid_delegation", message: "Name either an open pane (to) or a new one (open)." });
      }
      let target: SessionTarget;
      if (options.open !== undefined) {
        const { agent, workspaceId, label } = options.open;
        const tab = await createTab(post, machineId, { workspace_id: requiredText(workspaceId, "open.workspaceId"), agent: { kind: requiredText(agent, "open.agent") },
          ...(label === undefined ? {} : { label }) }, options.signal);
        if (!tab.agent_started) {
          throw new OvisError({ kind: "conflict", code: tab.error?.code ?? "agent_start_failed", message: tab.error?.message ?? `${agent} did not start.`, details: { pane_id: tab.pane_id } });
        }
        target = await confirmedTarget(tab.pane_id, options.waitMs ?? OPEN_WAIT_MS, options.signal);
      } else {
        const to = requiredText(options.to, "to");
        if (options.target !== undefined) {
          if (options.target.machineId !== machineId || options.target.paneId !== to || !options.target.binding) {
            throw new OvisError({ kind: "conflict", code: "pending_target_changed", message: "Use a target from sessions.list on this machine and pane." });
          }
          target = options.target;
        } else {
          const row = (await sessions.list(options.signal ? { signal: options.signal } : {})).find((each) => each.paneId === to);
          if (!row?.target) throw noTarget(to, row?.targetRefusal);
          target = row.target;
        }
      }
      const { delegation } = await post<DelegateAccepted>(DELEGATE_PATH,
        { from, to: target.paneId, target: target.binding, message, key }, options.signal);
      // a task the key made before and already sent is answered by the host, never typed again (its receipt)
      if (delegation.state === "sent") await submitDelegatedTask(transport, target.paneId, message, target.binding, delegation.id, options.signal);
      return (await delegations({ id: delegation.id }))[0] ?? delegation;
    },
    async cancelDelegation(id, options = {}) {
      assertKnownKeys({ ...options }, ["by", "takeBack", "signal"], "sessions.cancelDelegation");
      if (typeof id !== "string" || !id.trim()) throw new OvisError({ kind: "usage", code: "invalid_delegation", message: "Pass the delegated task's id." });
      return (await post<{ delegation: Delegation }>(DELEGATION_CANCEL_PATH,
        { id, ...(options.by === undefined ? {} : { by: options.by }), ...(options.takeBack ? { take_back: true } : {}) }, options.signal)).delegation;
    },
    async list(options = {}) {
      assertKnownKeys({ ...options }, ["signal"], "sessions.list");
      // The passive roster, and beside it the send targets the host confirmed itself. An older host names none.
      const { snapshot, targets, refusals } = await requestJson<{ snapshot: SessionSnapshot; targets?: unknown; refusals?: unknown }>(transport,
        machinePath(assertValidMachineId(machineId), "session/passive?targets=1"), { method: "GET", ...(options.signal && { signal: options.signal }) });
      observe(snapshot.panes);
      const confirmed = (paneId: string): string | null => {
        const binding = typeof targets === "object" && targets !== null ? (targets as Record<string, unknown>)[paneId] : undefined;
        return typeof binding === "string" && binding ? binding : null;
      };
      const refusal = (paneId: string): TargetRefusal | null => {
        const reason = typeof refusals === "object" && refusals !== null ? (refusals as Record<string, unknown>)[paneId] : undefined;
        if (typeof reason !== "object" || reason === null) return null;
        const { code, message } = reason as Record<string, unknown>;
        return typeof code === "string" && code && typeof message === "string" && message ? { code, message } : null;
      };
      return sidebarAgents(snapshot).map(({ pane, canonicalAgent, agentLabel }) => {
        // What a hook or a transcript path reports of Claude Code or Pi is the last conversation seen, never a target:
        // only the host's own check of the process in front is.
        const binding = canonicalAgent === "claude" || canonicalAgent === "pi" ? confirmed(pane.pane_id) : sessionBinding(pane, snapshot.herdr_lifetime);
        return {
          target: binding === null ? null : { machineId, paneId: pane.pane_id, binding },
          targetRefusal: binding === null ? refusal(pane.pane_id) : null,
          paneId: pane.pane_id, terminalId: pane.terminal_id, workspaceId: pane.workspace_id, tabId: pane.tab_id,
          agent: canonicalAgent, label: agentLabel, status: pane.agent_status, session: pane.agent_session,
        };
      });
    },
  };
  return sessions;
}
