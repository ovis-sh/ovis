import type {
  Delivered,
  EventVocabulary,
  Json,
  JsonObject,
  Link,
  Result,
  StopSignal,
} from "../../../../../packages/fap-link/link.ts";
import type { EventSourceLike, WebSocketLike } from "../transport.ts";
import { OvisError, StreamEndedError, fromFapError, fromHttpResponse, toOvisError } from "./errors.ts";

/** Portable transport interface matching the browser's `Transport` (native or relay). */
export interface OvisTransport {
  fetch(path: string, init?: RequestInit): Promise<Response>;
  openSocket(path: string): WebSocketLike;
  openEventSource?(path: string): EventSourceLike;
}

export interface FapCallOptions {
  readonly signal?: StopSignal | undefined;
}

export interface ThreadScopeOptions extends FapCallOptions {
  readonly all_scope?: boolean | undefined;
}

export type ThreadState = "running" | "idle" | "archived";
export type ReasoningLevel = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
export type ReasoningScope = "session" | "turn";
export type PermissionPreset = "full-access" | "auto" | "accept-edits" | "read-only";
export type ThreadReadView = "messages" | "full";
export type ThreadSendDelivery = "auto" | "steer" | "follow_up";
export type ThreadConfigValue = string | boolean | null;
export type CancelEntityKind = "tool_call" | "terminal" | "subagent";

export interface ListHarnessesOptions extends FapCallOptions {
  readonly account?: string | undefined;
  readonly harness?: string | undefined;
  readonly refresh?: boolean | undefined;
}

export interface ListModelsOptions extends FapCallOptions {
  readonly harness: string;
  readonly refresh?: boolean | undefined;
}

export interface ListThreadsOptions extends FapCallOptions {
  readonly all_scope?: boolean | undefined;
  readonly state?: readonly ThreadState[] | undefined;
}

export interface CreateThreadOptions extends FapCallOptions {
  readonly harness?: string | undefined;
  readonly prompt?: string | undefined;
  readonly content?: readonly Json[] | undefined;
  readonly name?: string | undefined;
  readonly alias?: string | undefined;
  readonly cwd?: string | undefined;
  readonly model?: string | undefined;
  readonly idempotency_key?: string | undefined;
  readonly fork_from?: string | undefined;
  readonly surface?: string | undefined;
  readonly reasoning?: ReasoningLevel | undefined;
  readonly permission_preset?: PermissionPreset | undefined;
}

export interface ThreadReadOptions extends ThreadScopeOptions {
  readonly view?: ThreadReadView | undefined;
  readonly limit?: number | undefined;
  readonly before?: string | undefined;
  readonly include_text?: boolean | undefined;
}

export interface ThreadSendOptions extends ThreadScopeOptions {
  readonly message?: string | undefined;
  readonly content?: readonly Json[] | undefined;
  readonly delivery?: ThreadSendDelivery | undefined;
  readonly expected_turn_id?: string | undefined;
  readonly summary?: string | undefined;
  readonly sender?: string | undefined;
  readonly idempotency_key?: string | undefined;
  readonly mcp_values?: readonly Json[] | undefined;
}

export interface ThreadSubscribeOptions {
  readonly from_seq?: number | undefined;
  readonly from_turn?: string | undefined;
  readonly replay?: boolean | undefined;
  readonly until_idle?: boolean | undefined;
  readonly vocabulary?: EventVocabulary | undefined;
  readonly signal?: StopSignal | undefined;
}

export interface ThreadInterruptOptions extends ThreadScopeOptions {
  readonly wait_ms?: number | undefined;
}

export interface ThreadRetractOptions extends ThreadScopeOptions {
  readonly target_turn_id: string;
}

export interface ThreadSetModelOptions extends ThreadScopeOptions {
  readonly wait_ms?: number | undefined;
}

export interface ThreadSetReasoningOptions extends ThreadScopeOptions {
  readonly scope?: ReasoningScope | undefined;
}

export interface ThreadRenameOptions extends ThreadScopeOptions {
  readonly name?: string | undefined;
  readonly alias?: string | undefined;
  readonly idempotency_key?: string | undefined;
}

export interface ThreadCloseOptions extends ThreadScopeOptions {
  readonly force?: boolean | undefined;
  readonly graceful?: boolean | undefined;
  readonly wait_ms?: number | undefined;
}

export interface ThreadAnswerRequestOptions extends ThreadScopeOptions {
  readonly option_id?: string | undefined;
  readonly comment?: string | undefined;
  readonly digest?: string | undefined;
}

export interface SessionsOptions extends FapCallOptions {
  readonly harness: string;
  readonly cwd?: string | undefined;
  readonly cursor?: string | undefined;
  readonly surface?: string | undefined;
}

export type HandoffMode = "auto" | "co-attach" | "fork" | "takeover";
export type HandoffPlacement = "new-workspace" | "new-tab" | "split";
export type HandoffDirection = "right" | "down";

export interface OpenInTerminalOptions {
  readonly mode?: HandoffMode | undefined;
  readonly placement?: HandoffPlacement | undefined;
  readonly direction?: HandoffDirection | undefined;
  readonly workspaceId?: string | undefined;
  readonly tabId?: string | undefined;
  readonly paneId?: string | undefined;
  readonly machineId?: string | undefined;
  readonly signal?: AbortSignal | undefined;
}

export interface HandoffTerminalResult {
  readonly ok: true;
  readonly workspaceId: string;
  readonly tabId: string;
  readonly paneId: string;
  readonly mode: Exclude<HandoffMode, "auto">;
  readonly strategy?: string | undefined;
  readonly requiresLock?: boolean | undefined;
  readonly warning?: string | undefined;
  readonly threadId?: string | undefined;
  readonly harness?: string | undefined;
}

export interface ReleaseHandoffOptions {
  readonly paneId?: string | undefined;
  readonly machineId?: string | undefined;
  readonly signal?: AbortSignal | undefined;
}

export interface ReleaseHandoffResult {
  readonly ok: true;
  readonly released: boolean;
  readonly threadId?: string | undefined;
  readonly paneId?: string | undefined;
}

export interface ThreadHandle {
  readonly id: string;
  read(options?: ThreadReadOptions): Promise<JsonObject>;
  send(input: string | ThreadSendOptions): Promise<JsonObject>;
  subscribe(options?: ThreadSubscribeOptions): AsyncIterable<Delivered>;
  interrupt(options?: ThreadInterruptOptions): Promise<JsonObject>;
  retract(options: ThreadRetractOptions): Promise<JsonObject>;
  setModel(model: string, options?: ThreadSetModelOptions): Promise<JsonObject>;
  setReasoning(level: ReasoningLevel | (string & {}), options?: ThreadSetReasoningOptions): Promise<JsonObject>;
  getConfig(options?: ThreadScopeOptions): Promise<JsonObject>;
  setConfig(configId: string, value: ThreadConfigValue, options?: ThreadScopeOptions): Promise<JsonObject>;
  rename(input: string | ThreadRenameOptions, options?: Omit<ThreadRenameOptions, "name">): Promise<JsonObject>;
  close(options?: ThreadCloseOptions): Promise<JsonObject>;
  answerRequest(requestId: string, answer?: Json, options?: ThreadAnswerRequestOptions): Promise<JsonObject>;
  cancelEntity(entityId: string, entity: CancelEntityKind, options?: ThreadScopeOptions): Promise<JsonObject>;
  openInTerminal(options?: OpenInTerminalOptions): Promise<HandoffTerminalResult>;
  releaseHandoff(options?: ReleaseHandoffOptions): Promise<ReleaseHandoffResult>;
}

export interface AgentsApi {
  harnesses(options?: ListHarnessesOptions): Promise<JsonObject>;
  models(options: ListModelsOptions): Promise<JsonObject>;
  list(options?: ListThreadsOptions): Promise<JsonObject>;
  create(options?: CreateThreadOptions): Promise<{ readonly thread: ThreadHandle; readonly result: JsonObject }>;
  get(threadId: string): ThreadHandle;
  sessions(options: SessionsOptions): Promise<JsonObject>;
}

const VALID_MACHINE_ID_RE = /^[A-Za-z0-9._-]+$/;

export function normalizeOptionalMachineId(machineId?: string): string | undefined {
  if (machineId === undefined) return undefined;
  const trimmed = machineId.trim();
  if (trimmed === "" || trimmed === "local") return undefined;
  if (!VALID_MACHINE_ID_RE.test(trimmed)) {
    throw new OvisError({
      kind: "usage",
      code: "invalid_machine_id",
      message: `Invalid machineId "${machineId}".`,
    });
  }
  return trimmed;
}

/** Rewrites `/api/...` paths to `/api/machines/<id>/...` when targeting a remote machine. */
export function machinePath(path: string, machineId?: string): string {
  const normalized = normalizeOptionalMachineId(machineId);
  if (normalized === undefined) return path;
  if (path.startsWith("/api/machines/")) return path;
  if (path.startsWith("/api/")) {
    return `/api/machines/${encodeURIComponent(normalized)}/${path.slice("/api/".length)}`;
  }
  return path;
}

function compactJson(entries: Record<string, Json | undefined>): JsonObject {
  const out: Record<string, Json> = {};
  for (const [key, value] of Object.entries(entries)) {
    if (value !== undefined) out[key] = value;
  }
  return out;
}

function requireNonEmpty(value: string, field: string, context: string): string {
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    throw new OvisError({
      kind: "usage",
      code: "invalid_arguments",
      message: `${context} requires a non-empty ${field}.`,
    });
  }
  return trimmed;
}

function unwrapFapResult(result: Result): JsonObject {
  if (result.kind === "error") {
    throw fromFapError(result.error);
  }
  const { kind: _kind, ...rest } = result;
  return rest;
}

function extractThreadId(result: JsonObject): string {
  const direct = result["thread"];
  if (typeof direct === "string" && direct.trim().length > 0) return direct;
  if (typeof direct === "object" && direct !== null && !Array.isArray(direct)) {
    const nested = (direct as Record<string, unknown>)["id"] ?? (direct as Record<string, unknown>)["thread_id"];
    if (typeof nested === "string" && nested.trim().length > 0) return nested;
  }
  const alt = result["thread_id"] ?? result["id"];
  if (typeof alt === "string" && alt.trim().length > 0) return alt;
  throw new OvisError({
    kind: "protocol",
    code: "missing_thread_id",
    message: "Host thread_create response did not include a thread id.",
  });
}

async function sendJson<T>(
  transport: OvisTransport,
  method: "POST",
  path: string,
  body: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<T> {
  let response: Response;
  try {
    response = await transport.fetch(path, {
      method,
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      ...(signal !== undefined ? { signal } : {}),
    });
  } catch (error) {
    throw toOvisError(error, "unreachable", "network_error");
  }

  let parsed: unknown;
  const text = await response.text().catch(() => "");
  if (text.length > 0) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = undefined;
    }
  }

  if (!response.ok) {
    throw fromHttpResponse(response.status, parsed);
  }
  if (parsed === undefined) {
    throw new OvisError({
      kind: "protocol",
      code: "invalid_json",
      message: `Unexpected empty or non-JSON response from ${path}.`,
    });
  }
  return parsed as T;
}

/** Creates a FAP-backed `AgentsApi` for a local or machine-scoped browser session. */
export function createAgentsApi(
  transport: OvisTransport,
  getFapLink: () => Link,
  machineId?: string,
): AgentsApi {
  const invoke = async (op: string, params: JsonObject, signal?: StopSignal): Promise<JsonObject> => {
    const link = getFapLink();
    const limits = signal !== undefined ? { signal } : undefined;
    const result = await link.call(op, params, limits);
    return unwrapFapResult(result);
  };

  const makeHandle = (threadId: string): ThreadHandle => {
    const id = requireNonEmpty(threadId, "threadId", "agents.get");

    const send = async (input: string | ThreadSendOptions): Promise<JsonObject> => {
      const opts: ThreadSendOptions = typeof input === "string" ? { message: input } : input;
      if (opts.message === undefined && opts.content === undefined) {
        throw new OvisError({
          kind: "usage",
          code: "invalid_arguments",
          message: "agents.send requires either message or content.",
        });
      }
      if (opts.message !== undefined) {
        requireNonEmpty(opts.message, "message", "agents.send");
      }
      return invoke(
        "thread_send",
        compactJson({
          thread: id,
          all_scope: opts.all_scope,
          message: opts.message,
          content: opts.content !== undefined ? [...opts.content] : undefined,
          delivery: opts.delivery,
          expected_turn_id: opts.expected_turn_id,
          summary: opts.summary,
          sender: opts.sender,
          idempotency_key: opts.idempotency_key,
          mcp_values: opts.mcp_values !== undefined ? [...opts.mcp_values] : undefined,
        }),
        opts.signal,
      );
    };

    const subscribe = (options?: ThreadSubscribeOptions): AsyncIterable<Delivered> => {
      const source = getFapLink().subscribe({
        thread: id,
        ...(options?.from_seq !== undefined ? { from_seq: options.from_seq } : {}),
        ...(options?.from_turn !== undefined ? { from_turn: options.from_turn } : {}),
        ...(options?.replay !== undefined ? { replay: options.replay } : {}),
        ...(options?.until_idle !== undefined ? { until_idle: options.until_idle } : {}),
        ...(options?.vocabulary !== undefined ? { vocabulary: options.vocabulary } : {}),
        ...(options?.signal !== undefined ? { signal: options.signal } : {}),
      });
      return {
        async *[Symbol.asyncIterator](): AsyncIterator<Delivered> {
          try {
            for await (const item of source) yield item;
          } catch (error) {
            if (error instanceof StreamEndedError) throw fromFapError(error.error);
            throw error;
          }
        },
      };
    };

    return {
      id,
      read(options?: ThreadReadOptions): Promise<JsonObject> {
        return invoke(
          "thread_read",
          compactJson({
            thread: id,
            all_scope: options?.all_scope,
            view: options?.view,
            limit: options?.limit,
            before: options?.before,
            include_text: options?.include_text,
          }),
          options?.signal,
        );
      },
      send,
      subscribe,
      interrupt(options?: ThreadInterruptOptions): Promise<JsonObject> {
        return invoke(
          "thread_interrupt",
          compactJson({
            thread: id,
            all_scope: options?.all_scope,
            wait_ms: options?.wait_ms,
          }),
          options?.signal,
        );
      },
      retract(options: ThreadRetractOptions): Promise<JsonObject> {
        return invoke(
          "thread_retract",
          compactJson({
            thread: id,
            all_scope: options.all_scope,
            target_turn_id: requireNonEmpty(options.target_turn_id, "target_turn_id", "agents.retract"),
          }),
          options.signal,
        );
      },
      setModel(model: string, options?: ThreadSetModelOptions): Promise<JsonObject> {
        return invoke(
          "thread_set_model",
          compactJson({
            thread: id,
            all_scope: options?.all_scope,
            model: requireNonEmpty(model, "model", "agents.setModel"),
            wait_ms: options?.wait_ms,
          }),
          options?.signal,
        );
      },
      setReasoning(level: ReasoningLevel | (string & {}), options?: ThreadSetReasoningOptions): Promise<JsonObject> {
        return invoke(
          "thread_set_reasoning",
          compactJson({
            thread: id,
            all_scope: options?.all_scope,
            level: requireNonEmpty(level, "level", "agents.setReasoning"),
            scope: options?.scope,
          }),
          options?.signal,
        );
      },
      getConfig(options?: ThreadScopeOptions): Promise<JsonObject> {
        return invoke(
          "thread_config_get",
          compactJson({
            thread: id,
            all_scope: options?.all_scope,
          }),
          options?.signal,
        );
      },
      setConfig(configId: string, value: ThreadConfigValue, options?: ThreadScopeOptions): Promise<JsonObject> {
        return invoke(
          "thread_config_set",
          compactJson({
            thread: id,
            all_scope: options?.all_scope,
            config_id: requireNonEmpty(configId, "config_id", "agents.setConfig"),
            value,
          }),
          options?.signal,
        );
      },
      rename(input: string | ThreadRenameOptions, options?: Omit<ThreadRenameOptions, "name">): Promise<JsonObject> {
        const opts: ThreadRenameOptions = typeof input === "string" ? { ...options, name: input } : input;
        return invoke(
          "thread_rename",
          compactJson({
            thread: id,
            all_scope: opts.all_scope,
            idempotency_key: opts.idempotency_key,
            name: opts.name,
            alias: opts.alias,
          }),
          opts.signal,
        );
      },
      close(options?: ThreadCloseOptions): Promise<JsonObject> {
        return invoke(
          "thread_close",
          compactJson({
            thread: id,
            all_scope: options?.all_scope,
            force: options?.force,
            graceful: options?.graceful,
            wait_ms: options?.wait_ms,
          }),
          options?.signal,
        );
      },
      answerRequest(requestId: string, answer?: Json, options?: ThreadAnswerRequestOptions): Promise<JsonObject> {
        return invoke(
          "request_answer",
          compactJson({
            thread: id,
            all_scope: options?.all_scope,
            request_id: requireNonEmpty(requestId, "requestId", "agents.answerRequest"),
            option_id: options?.option_id,
            answer,
            comment: options?.comment,
            digest: options?.digest,
          }),
          options?.signal,
        );
      },
      cancelEntity(entityId: string, entity: CancelEntityKind, options?: ThreadScopeOptions): Promise<JsonObject> {
        return invoke(
          "entity_cancel",
          compactJson({
            thread: id,
            all_scope: options?.all_scope,
            entity,
            entity_id: requireNonEmpty(entityId, "entityId", "agents.cancelEntity"),
          }),
          options?.signal,
        );
      },
      openInTerminal(options?: OpenInTerminalOptions): Promise<HandoffTerminalResult> {
        const effectiveMachineId = normalizeOptionalMachineId(options?.machineId ?? machineId);
        const body: Record<string, unknown> = {
          thread: id,
          ...(options?.mode !== undefined ? { mode: options.mode } : {}),
          ...(options?.placement !== undefined ? { placement: options.placement } : {}),
          ...(options?.direction !== undefined ? { direction: options.direction } : {}),
          ...(options?.workspaceId !== undefined ? { workspaceId: options.workspaceId } : {}),
          ...(options?.tabId !== undefined ? { tabId: options.tabId } : {}),
          ...(options?.paneId !== undefined ? { paneId: options.paneId } : {}),
          ...(effectiveMachineId !== undefined ? { machineId: effectiveMachineId } : {}),
        };
        return sendJson<HandoffTerminalResult>(
          transport,
          "POST",
          machinePath("/api/fap/handoff-terminal", effectiveMachineId),
          body,
          options?.signal,
        );
      },
      releaseHandoff(options?: ReleaseHandoffOptions): Promise<ReleaseHandoffResult> {
        const effectiveMachineId = normalizeOptionalMachineId(options?.machineId ?? machineId);
        const body: Record<string, unknown> = {
          thread: id,
          ...(options?.paneId !== undefined ? { paneId: options.paneId } : {}),
          ...(effectiveMachineId !== undefined ? { machineId: effectiveMachineId } : {}),
        };
        return sendJson<ReleaseHandoffResult>(
          transport,
          "POST",
          machinePath("/api/fap/release-handoff", effectiveMachineId),
          body,
          options?.signal,
        );
      },
    };
  };

  return {
    harnesses(options?: ListHarnessesOptions): Promise<JsonObject> {
      return invoke(
        "harnesses",
        compactJson({
          account: options?.account,
          harness: options?.harness,
          refresh: options?.refresh,
        }),
        options?.signal,
      );
    },
    models(options: ListModelsOptions): Promise<JsonObject> {
      return invoke(
        "models",
        compactJson({
          harness: requireNonEmpty(options.harness, "harness", "agents.models"),
          refresh: options.refresh,
        }),
        options.signal,
      );
    },
    list(options?: ListThreadsOptions): Promise<JsonObject> {
      return invoke(
        "thread_list",
        compactJson({
          all_scope: options?.all_scope,
          state: options?.state !== undefined ? [...options.state] : undefined,
        }),
        options?.signal,
      );
    },
    async create(options?: CreateThreadOptions): Promise<{ readonly thread: ThreadHandle; readonly result: JsonObject }> {
      const result = await invoke(
        "thread_create",
        compactJson({
          harness: options?.harness,
          prompt: options?.prompt,
          content: options?.content !== undefined ? [...options.content] : undefined,
          name: options?.name,
          alias: options?.alias,
          cwd: options?.cwd,
          model: options?.model,
          idempotency_key: options?.idempotency_key,
          fork_from: options?.fork_from,
          surface: options?.surface,
          reasoning: options?.reasoning,
          permission_preset: options?.permission_preset,
        }),
        options?.signal,
      );
      return { thread: makeHandle(extractThreadId(result)), result };
    },
    get: makeHandle,
    sessions(options: SessionsOptions): Promise<JsonObject> {
      return invoke(
        "sessions",
        compactJson({
          harness: requireNonEmpty(options.harness, "harness", "agents.sessions"),
          cwd: options.cwd,
          cursor: options.cursor,
          surface: options.surface,
        }),
        options.signal,
      );
    },
  };
}
