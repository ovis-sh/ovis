import type {
  Delivered,
  EventVocabulary,
  Json,
  JsonObject,
  Result,
  StopSignal,
} from "../fap-link/link.ts";
import { OvisError, assertKnownKeys, fromFapError } from "./errors.ts";
import { type FapLink, StreamEndedError } from "./fap-client.ts";
import { type OvisTransport, machinePath, sendJson } from "./transport.ts";

export interface FapCallOptions {
  readonly signal?: StopSignal | undefined;
}

export interface ListModelsOptions extends FapCallOptions {
  readonly harness?: string | undefined;
}

export interface ListThreadsOptions extends FapCallOptions {
  readonly cwd?: string | undefined;
  readonly harness?: string | undefined;
  readonly all?: boolean | undefined;
  readonly limit?: number | undefined;
  readonly cursor?: string | undefined;
}

export interface CreateThreadOptions extends FapCallOptions {
  readonly harness?: string | undefined;
  readonly cwd?: string | undefined;
  readonly model?: string | undefined;
  readonly reasoning?: string | undefined;
  readonly name?: string | undefined;
  readonly prompt?: string | undefined;
  readonly preset?: string | undefined;
  readonly config?: JsonObject | undefined;
}

export interface ThreadReadOptions extends FapCallOptions {
  readonly from_seq?: number | undefined;
  readonly limit?: number | undefined;
  readonly tail?: number | undefined;
  readonly turns?: number | undefined;
}

export interface ThreadSendOptions extends FapCallOptions {
  readonly message: string;
  readonly model?: string | undefined;
  readonly reasoning?: string | undefined;
  readonly steer?: boolean | undefined;
  readonly idempotency_key?: string | undefined;
  readonly expected_turn?: string | undefined;
}

export interface ThreadSubscribeOptions {
  readonly from_seq?: number | undefined;
  readonly from_turn?: string | undefined;
  readonly replay?: boolean | undefined;
  readonly until_idle?: boolean | undefined;
  readonly vocabulary?: EventVocabulary | undefined;
  readonly signal?: StopSignal | undefined;
}

export interface SessionsOptions extends FapCallOptions {
  readonly cwd?: string | undefined;
  readonly harness?: string | undefined;
  readonly limit?: number | undefined;
  readonly cursor?: string | undefined;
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
  readonly mode: string;
  readonly argv?: readonly string[];
  readonly requiresLock?: boolean;
  readonly warning?: string;
  readonly thread?: string;
  readonly [key: string]: unknown;
}

export interface ReleaseHandoffOptions {
  readonly paneId?: string | undefined;
  readonly machineId?: string | undefined;
  readonly signal?: AbortSignal | undefined;
}

export interface ReleaseHandoffResult {
  readonly ok: true;
  readonly released: boolean;
  readonly thread?: string;
  readonly [key: string]: unknown;
}

export interface ThreadHandle {
  readonly id: string;
  read(options?: ThreadReadOptions): Promise<JsonObject>;
  send(input: string | ThreadSendOptions): Promise<JsonObject>;
  subscribe(options?: ThreadSubscribeOptions): AsyncIterable<Delivered>;
  sendAndStream(input: string | ThreadSendOptions, subscribeOptions?: ThreadSubscribeOptions): AsyncIterable<Delivered>;
  interrupt(options?: FapCallOptions): Promise<JsonObject>;
  retract(options?: FapCallOptions & { readonly turn_id?: string | undefined }): Promise<JsonObject>;
  setModel(model: string, options?: FapCallOptions & { readonly reasoning?: string | undefined }): Promise<JsonObject>;
  setReasoning(reasoning: string, options?: FapCallOptions): Promise<JsonObject>;
  getConfig(options?: FapCallOptions): Promise<JsonObject>;
  setConfig(config: JsonObject, options?: FapCallOptions): Promise<JsonObject>;
  rename(name: string, options?: FapCallOptions): Promise<JsonObject>;
  close(options?: FapCallOptions): Promise<JsonObject>;
  answerRequest(requestId: string, answer: Json, options?: FapCallOptions): Promise<JsonObject>;
  cancelEntity(entityId: string, options?: FapCallOptions & { readonly entity_kind?: string | undefined }): Promise<JsonObject>;
  openInTerminal(options?: OpenInTerminalOptions): Promise<HandoffTerminalResult>;
  releaseHandoff(options?: ReleaseHandoffOptions): Promise<ReleaseHandoffResult>;
}

export interface AgentsApi {
  harnesses(options?: FapCallOptions): Promise<JsonObject>;
  models(options?: ListModelsOptions): Promise<JsonObject>;
  list(options?: ListThreadsOptions): Promise<JsonObject>;
  create(options?: CreateThreadOptions): Promise<{ readonly thread: ThreadHandle; readonly result: JsonObject }>;
  get(threadId: string): ThreadHandle;
  sessions(options?: SessionsOptions): Promise<JsonObject>;
}

const MODELS_KEYS = ["harness", "signal"] as const;
const LIST_KEYS = ["cwd", "harness", "all", "limit", "cursor", "signal"] as const;
const CREATE_KEYS = ["harness", "cwd", "model", "reasoning", "name", "prompt", "preset", "config", "signal"] as const;
const READ_KEYS = ["from_seq", "limit", "tail", "turns", "signal"] as const;
const SEND_KEYS = ["message", "model", "reasoning", "steer", "idempotency_key", "expected_turn", "signal"] as const;
const SUBSCRIBE_KEYS = ["from_seq", "from_turn", "replay", "until_idle", "vocabulary", "signal"] as const;
const SESSIONS_KEYS = ["cwd", "harness", "limit", "cursor", "signal"] as const;
const HANDOFF_KEYS = ["mode", "placement", "direction", "workspaceId", "tabId", "paneId", "machineId", "signal"] as const;
const RELEASE_KEYS = ["paneId", "machineId", "signal"] as const;
const HANDOFF_MODES = new Set<HandoffMode>(["auto", "co-attach", "fork", "takeover"]);
const HANDOFF_PLACEMENTS = new Set<HandoffPlacement>(["new-workspace", "new-tab", "split"]);
const HANDOFF_DIRECTIONS = new Set<HandoffDirection>(["right", "down"]);

function compactJson(entries: Record<string, Json | undefined>): JsonObject {
  const out: Record<string, Json> = {};
  for (const [key, value] of Object.entries(entries)) {
    if (value !== undefined) out[key] = value;
  }
  return out;
}

function unwrapFapResult(result: Result): JsonObject {
  if (result.kind === "error") throw fromFapError(result.error);
  return result;
}

function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function extractThreadId(result: JsonObject): string {
  const direct = result["thread"];
  if (typeof direct === "string" && direct.length > 0) return direct;
  if (isJsonObject(direct)) {
    if (typeof direct["thread"] === "string" && direct["thread"].length > 0) return direct["thread"];
    if (typeof direct["id"] === "string" && direct["id"].length > 0) return direct["id"];
  }
  if (typeof result["thread_id"] === "string" && result["thread_id"].length > 0) return result["thread_id"];
  if (typeof result["id"] === "string" && result["id"].length > 0) return result["id"];
  throw new OvisError({
    kind: "protocol",
    code: "missing_thread_id",
    message: "FAP thread_create response did not include a thread identifier.",
    details: { result },
  });
}

function extractTurnId(result: JsonObject): string | undefined {
  if (typeof result["turn_id"] === "string" && result["turn_id"].length > 0) return result["turn_id"];
  const prompt = result["prompt"];
  if (isJsonObject(prompt) && typeof prompt["turn_id"] === "string") {
    return prompt["turn_id"];
  }
  return undefined;
}

function requireNonEmpty(value: string, field: string, context: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new OvisError({
      kind: "usage",
      code: "invalid_arguments",
      message: `${context} requires a non-empty ${field}.`,
    });
  }
  return value;
}

/** Creates the FAP-backed `AgentsApi` for a local or machine-scoped client. */
export function createAgentsApi(
  transport: OvisTransport,
  getFapLink: () => FapLink,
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
      assertKnownKeys(opts as unknown as Record<string, unknown>, SEND_KEYS, "agents.send");
      requireNonEmpty(opts.message, "message", "agents.send");
      return invoke(
        "thread_send",
        compactJson({
          thread: id,
          message: opts.message,
          model: opts.model,
          reasoning: opts.reasoning,
          steer: opts.steer,
          idempotency_key: opts.idempotency_key,
          expected_turn: opts.expected_turn,
        }),
        opts.signal,
      );
    };

    const subscribe = (options?: ThreadSubscribeOptions): AsyncIterable<Delivered> => {
      if (options !== undefined) {
        assertKnownKeys(options as unknown as Record<string, unknown>, SUBSCRIBE_KEYS, "agents.subscribe");
      }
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

    const sendAndStream = (
      input: string | ThreadSendOptions,
      subscribeOptions?: ThreadSubscribeOptions,
    ): AsyncIterable<Delivered> => {
      if (subscribeOptions !== undefined) {
        assertKnownKeys(subscribeOptions as unknown as Record<string, unknown>, SUBSCRIBE_KEYS, "agents.sendAndStream");
      }
      return {
        async *[Symbol.asyncIterator](): AsyncIterator<Delivered> {
          // Subscribe live first (without until_idle) so we capture the cursor before sending and miss no events.
          const stream = subscribe({
            ...subscribeOptions,
            replay: subscribeOptions?.replay ?? false,
            until_idle: false,
          });
          const iterator = stream[Symbol.asyncIterator]();
          let targetTurnId: string | undefined;
          let sent = false;
          let sawPostSendActivity = false;
          try {
            const first = await iterator.next();
            if (first.done) {
              await send(input);
              return;
            }
            if (first.value.kind !== "idle") {
              yield first.value;
            }
            const sendResult = await send(input);
            sent = true;
            targetTurnId = extractTurnId(sendResult);

            while (true) {
              const step = await iterator.next();
              if (step.done) break;
              const event = step.value;
              if (event.kind === "idle") {
                if (!sent || !sawPostSendActivity) continue;
                yield event;
                break;
              }
              if (
                sent &&
                event.kind !== "cursor" &&
                event.kind !== "replay_complete" &&
                (targetTurnId === undefined || ("turn_id" in event && event.turn_id === targetTurnId))
              ) {
                sawPostSendActivity = true;
              }
              yield event;
              if (sent && event.kind === "turn_ended" && (targetTurnId === undefined || event.turn_id === targetTurnId)) {
                break;
              }
            }
          } catch (error) {
            if (!sent) {
              await iterator.return?.().catch(() => undefined);
            }
            throw error;
          } finally {
            await iterator.return?.().catch(() => undefined);
          }
        },
      };
    };

    return {
      id,
      read(options?: ThreadReadOptions): Promise<JsonObject> {
        if (options !== undefined) {
          assertKnownKeys(options as unknown as Record<string, unknown>, READ_KEYS, "agents.read");
        }
        return invoke(
          "thread_read",
          compactJson({
            thread: id,
            from_seq: options?.from_seq,
            limit: options?.limit,
            tail: options?.tail,
            turns: options?.turns,
          }),
          options?.signal,
        );
      },
      send,
      subscribe,
      sendAndStream,
      interrupt(options?: FapCallOptions): Promise<JsonObject> {
        return invoke("thread_interrupt", { thread: id }, options?.signal);
      },
      retract(options?: FapCallOptions & { readonly turn_id?: string | undefined }): Promise<JsonObject> {
        return invoke("thread_retract", compactJson({ thread: id, turn_id: options?.turn_id }), options?.signal);
      },
      setModel(model: string, options?: FapCallOptions & { readonly reasoning?: string | undefined }): Promise<JsonObject> {
        requireNonEmpty(model, "model", "agents.setModel");
        return invoke(
          "thread_set_model",
          compactJson({ thread: id, model, reasoning: options?.reasoning }),
          options?.signal,
        );
      },
      setReasoning(reasoning: string, options?: FapCallOptions): Promise<JsonObject> {
        requireNonEmpty(reasoning, "reasoning", "agents.setReasoning");
        return invoke("thread_set_reasoning", { thread: id, reasoning }, options?.signal);
      },
      getConfig(options?: FapCallOptions): Promise<JsonObject> {
        return invoke("thread_config_get", { thread: id }, options?.signal);
      },
      setConfig(config: JsonObject, options?: FapCallOptions): Promise<JsonObject> {
        return invoke("thread_config_set", { thread: id, config }, options?.signal);
      },
      rename(name: string, options?: FapCallOptions): Promise<JsonObject> {
        requireNonEmpty(name, "name", "agents.rename");
        return invoke("thread_rename", { thread: id, name }, options?.signal);
      },
      close(options?: FapCallOptions): Promise<JsonObject> {
        return invoke("thread_close", { thread: id }, options?.signal);
      },
      answerRequest(requestId: string, answer: Json, options?: FapCallOptions): Promise<JsonObject> {
        requireNonEmpty(requestId, "requestId", "agents.answerRequest");
        return invoke("request_answer", { thread: id, request_id: requestId, answer }, options?.signal);
      },
      cancelEntity(entityId: string, options?: FapCallOptions & { readonly entity_kind?: string | undefined }): Promise<JsonObject> {
        requireNonEmpty(entityId, "entityId", "agents.cancelEntity");
        return invoke(
          "entity_cancel",
          compactJson({ thread: id, entity_id: entityId, entity_kind: options?.entity_kind }),
          options?.signal,
        );
      },
      openInTerminal(options?: OpenInTerminalOptions): Promise<HandoffTerminalResult> {
        if (options !== undefined) {
          assertKnownKeys(options as unknown as Record<string, unknown>, HANDOFF_KEYS, "agents.openInTerminal");
          if (options.mode !== undefined && !HANDOFF_MODES.has(options.mode)) {
            throw new OvisError({
              kind: "usage",
              code: "invalid_mode",
              message: `Invalid handoff mode "${String(options.mode)}": expected auto, co-attach, fork, or takeover.`,
            });
          }
          if (options.placement !== undefined && !HANDOFF_PLACEMENTS.has(options.placement)) {
            throw new OvisError({
              kind: "usage",
              code: "invalid_placement",
              message: `Invalid handoff placement "${String(options.placement)}": expected new-workspace, new-tab, or split.`,
            });
          }
          if (options.direction !== undefined && !HANDOFF_DIRECTIONS.has(options.direction)) {
            throw new OvisError({
              kind: "usage",
              code: "invalid_direction",
              message: `Invalid handoff direction "${String(options.direction)}": expected right or down.`,
            });
          }
        }
        const effectiveMachineId = options?.machineId ?? machineId;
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
        if (options !== undefined) {
          assertKnownKeys(options as unknown as Record<string, unknown>, RELEASE_KEYS, "agents.releaseHandoff");
        }
        const effectiveMachineId = options?.machineId ?? machineId;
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
    harnesses(options?: FapCallOptions): Promise<JsonObject> {
      return invoke("harnesses", {}, options?.signal);
    },
    models(options?: ListModelsOptions): Promise<JsonObject> {
      if (options !== undefined) {
        assertKnownKeys(options as unknown as Record<string, unknown>, MODELS_KEYS, "agents.models");
      }
      return invoke("models", compactJson({ harness: options?.harness }), options?.signal);
    },
    list(options?: ListThreadsOptions): Promise<JsonObject> {
      if (options !== undefined) {
        assertKnownKeys(options as unknown as Record<string, unknown>, LIST_KEYS, "agents.list");
      }
      return invoke(
        "thread_list",
        compactJson({
          cwd: options?.cwd,
          harness: options?.harness,
          all: options?.all,
          limit: options?.limit,
          cursor: options?.cursor,
        }),
        options?.signal,
      );
    },
    async create(options?: CreateThreadOptions): Promise<{ readonly thread: ThreadHandle; readonly result: JsonObject }> {
      if (options !== undefined) {
        assertKnownKeys(options as unknown as Record<string, unknown>, CREATE_KEYS, "agents.create");
      }
      const result = await invoke(
        "thread_create",
        compactJson({
          harness: options?.harness,
          cwd: options?.cwd,
          model: options?.model,
          reasoning: options?.reasoning,
          name: options?.name,
          prompt: options?.prompt,
          preset: options?.preset,
          config: options?.config,
        }),
        options?.signal,
      );
      return { thread: makeHandle(extractThreadId(result)), result };
    },
    get: makeHandle,
    sessions(options?: SessionsOptions): Promise<JsonObject> {
      if (options !== undefined) {
        assertKnownKeys(options as unknown as Record<string, unknown>, SESSIONS_KEYS, "agents.sessions");
      }
      return invoke(
        "sessions",
        compactJson({
          cwd: options?.cwd,
          harness: options?.harness,
          limit: options?.limit,
          cursor: options?.cursor,
        }),
        options?.signal,
      );
    },
  };
}
