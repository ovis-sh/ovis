import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import type {
  ConfigLine,
  Delivered,
  EntityLine,
  InfoLine,
  Json,
  JsonObject,
  MessageChunkLine,
  MessageLine,
  NoticeLine,
  PlanLine,
  PlanRemovedLine,
  ReplayCompleteLine,
  RequestLine,
  RequestResolvedLine,
  StateLine,
  SubagentLine,
  ThreadEvent,
  ToolCallChunkLine,
  ToolCallLine,
  UsageLine,
} from "../../../../../packages/fap-link/link.ts";
import { getTransport, type Transport } from "../transport.ts";
import {
  createAgentsApi,
  createWebOvisTransport,
  isOvisError,
  type AgentsApi,
  type CancelEntityKind,
  type FapLink,
  type HandoffMode,
  type HandoffPlacement,
  type HandoffTerminalResult,
  type LinkUnavailable,
  type OpenInTerminalOptions,
  type OvisClient,
  type ThreadHandle,
} from "./link.ts";
import { transportLinkSupport, type LinkSupportHandle } from "./support.ts";

export type {
  HandoffMode,
  HandoffPlacement,
  HandoffTerminalResult,
  Json,
  LinkUnavailable,
  OpenInTerminalOptions,
};

export type FapConnectionStatus = "connecting" | "connected" | "unavailable";
export type FapTurnStatus = "idle" | "running";

export interface FapMessageItem {
  readonly id: string;
  readonly role: string;
  readonly text: string;
  readonly streaming: boolean;
  readonly name?: string | undefined;
  readonly turnId?: string | undefined;
  readonly at?: string | undefined;
}

export interface FapToolCallItem {
  readonly id: string;
  readonly name: string;
  readonly title?: string | undefined;
  readonly toolKind?: string | undefined;
  readonly status: string;
  readonly outputText: string;
  readonly rawInput?: Json | undefined;
  readonly rawOutput?: Json | undefined;
  readonly parentToolCallId?: string | undefined;
  readonly turnId?: string | undefined;
  readonly at?: string | undefined;
}

export interface FapPlanEntry {
  readonly id: string;
  readonly text: string;
  readonly status: string;
}

export interface FapPlanItem {
  readonly id: string;
  readonly entries: readonly FapPlanEntry[];
  readonly markdown?: string | undefined;
  readonly path?: string | undefined;
  readonly at?: string | undefined;
}

export interface FapSubagentItem {
  readonly id: string;
  readonly title: string;
  readonly description?: string | undefined;
  readonly agentType?: string | undefined;
  readonly state: string;
  readonly toolCallId?: string | undefined;
  readonly parentTurnId?: string | undefined;
  readonly requestId?: string | undefined;
  readonly orphaned: boolean;
  readonly cancellable: boolean;
  readonly at?: string | undefined;
}

export interface FapRequestOption {
  readonly id: string;
  readonly label: string;
  readonly value: Json;
  readonly kind?: string | undefined;
}

export interface FapRequestItem {
  readonly requestId: string;
  readonly requestKind: string;
  readonly approvalKind?: string | undefined;
  readonly title: string;
  readonly description?: string | undefined;
  readonly options: readonly FapRequestOption[];
  readonly blocking: boolean;
  readonly deadline?: string | undefined;
  readonly url?: string | undefined;
  readonly at?: string | undefined;
}

export interface FapNoticeItem {
  readonly id: string;
  readonly severity: string;
  readonly title: string;
  readonly description?: string | undefined;
  readonly at?: string | undefined;
}

export interface FapUsageSnapshot {
  readonly inputTokens?: number | undefined;
  readonly outputTokens?: number | undefined;
  readonly thinkingTokens?: number | undefined;
  readonly cacheReadTokens?: number | undefined;
  readonly cacheWriteTokens?: number | undefined;
  readonly totalTokens?: number | undefined;
  readonly contextUsed?: number | undefined;
  readonly contextSize?: number | undefined;
  readonly costUsd?: number | undefined;
  readonly costCurrency?: string | undefined;
}

export interface FapConfigState {
  readonly model?: string | undefined;
  readonly reasoning?: string | undefined;
  readonly availableModels: readonly string[];
  readonly availableReasoning: readonly string[];
}

export interface FapWritesHeldState {
  readonly reason: string;
  readonly paneId?: string | undefined;
  readonly message: string;
}

export type FapTimelineEntry =
  | { readonly kind: "message"; readonly id: string }
  | { readonly kind: "tool_call"; readonly id: string }
  | { readonly kind: "notice"; readonly id: string };

export interface FapThreadState {
  readonly title?: string | undefined;
  readonly lastSeq?: number | undefined;
  readonly replayComplete: boolean;
  readonly turnStatus: FapTurnStatus;
  readonly activeTurnId?: string | undefined;
  readonly lastTurnStatus?: string | undefined;
  readonly lastTurnError?: string | undefined;
  readonly interrupting: boolean;
  readonly timeline: readonly FapTimelineEntry[];
  readonly messages: readonly FapMessageItem[];
  readonly toolCalls: readonly FapToolCallItem[];
  readonly plans: readonly FapPlanItem[];
  readonly subagents: readonly FapSubagentItem[];
  readonly pendingRequests: readonly FapRequestItem[];
  readonly notices: readonly FapNoticeItem[];
  readonly usage?: FapUsageSnapshot | undefined;
  readonly config: FapConfigState;
}

export interface InitialFapThreadConfig {
  readonly model?: string | undefined;
  readonly reasoning?: string | undefined;
  readonly availableModels?: readonly string[] | undefined;
  readonly availableReasoning?: readonly string[] | undefined;
}

const DEFAULT_REASONING_LEVELS: readonly string[] = ["low", "medium", "high"];
const ACTIVE_SUBAGENT_STATES = new Set(["running", "requires_action"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function uniqueStrings(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of values) {
    const trimmed = raw.trim();
    if (trimmed.length === 0 || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

function extractBlockText(block: { readonly type: string; readonly [field: string]: Json }): string {
  if (typeof block["text"] === "string") return block["text"];
  if (typeof block["thinking"] === "string") return block["thinking"];
  if (typeof block["content"] === "string") return block["content"];
  if (typeof block["data"] === "string") return block["data"];
  if (typeof block["output"] === "string") return block["output"];
  return "";
}

function extractBlocksText(
  blocks: readonly { readonly type: string; readonly [field: string]: Json }[] | undefined,
): string {
  if (blocks === undefined || blocks.length === 0) return "";
  return blocks.map(extractBlockText).join("");
}

function parsePlanEntries(raw: readonly Json[] | undefined): FapPlanEntry[] {
  if (raw === undefined) return [];
  const entries: FapPlanEntry[] = [];
  for (let index = 0; index < raw.length; index += 1) {
    const item = raw[index];
    if (typeof item === "string") {
      entries.push({ id: `step-${index}`, text: item, status: "pending" });
      continue;
    }
    if (!isRecord(item)) continue;
    const id = typeof item["id"] === "string" && item["id"].length > 0 ? item["id"] : `step-${index}`;
    const text =
      typeof item["content"] === "string"
        ? item["content"]
        : typeof item["text"] === "string"
          ? item["text"]
          : typeof item["title"] === "string"
            ? item["title"]
            : typeof item["label"] === "string"
              ? item["label"]
              : JSON.stringify(item);
    const status =
      typeof item["status"] === "string"
        ? item["status"]
        : typeof item["state"] === "string"
          ? item["state"]
          : item["completed"] === true
            ? "completed"
            : "pending";
    entries.push({ id, text, status });
  }
  return entries;
}

function parseRequestOptions(raw: readonly Json[] | undefined): FapRequestOption[] {
  if (raw === undefined) return [];
  const out: FapRequestOption[] = [];
  for (let index = 0; index < raw.length; index += 1) {
    const item = raw[index];
    if (typeof item === "string") {
      out.push({ id: item, label: item, value: item });
      continue;
    }
    if (!isRecord(item)) continue;
    const id =
      typeof item["option_id"] === "string"
        ? item["option_id"]
        : typeof item["id"] === "string"
          ? item["id"]
          : typeof item["value"] === "string"
            ? item["value"]
            : `opt-${index}`;
    const label =
      typeof item["label"] === "string"
        ? item["label"]
        : typeof item["name"] === "string"
          ? item["name"]
          : typeof item["title"] === "string"
            ? item["title"]
            : id;
    const value: Json =
      item["value"] !== undefined
        ? (item["value"] as Json)
        : item["option_id"] !== undefined
          ? (item["option_id"] as Json)
          : id;
    const kind = typeof item["kind"] === "string" ? item["kind"] : undefined;
    out.push({ id, label, value, kind });
  }
  return out;
}

function extractOptionValues(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const values: string[] = [];
  for (const entry of raw) {
    if (typeof entry === "string") {
      values.push(entry);
    } else if (isRecord(entry)) {
      const candidate = entry["value"] ?? entry["id"] ?? entry["model"] ?? entry["name"];
      if (typeof candidate === "string") values.push(candidate);
    }
  }
  return uniqueStrings(values);
}

function mergeConfigOptions(current: FapConfigState, options: readonly Json[]): FapConfigState {
  let model = current.model;
  let reasoning = current.reasoning;
  let availableModels = [...current.availableModels];
  let availableReasoning = [...current.availableReasoning];

  for (const item of options) {
    if (!isRecord(item)) continue;
    const rawKey = item["id"] ?? item["key"] ?? item["name"] ?? item["category"];
    if (typeof rawKey !== "string") continue;
    const key = rawKey.toLowerCase();
    const currentValue = item["currentValue"] ?? item["current_value"] ?? item["value"] ?? item["current"];
    const choices = extractOptionValues(item["options"] ?? item["values"] ?? item["choices"]);

    if (key === "model" || key === "models") {
      if (typeof currentValue === "string" && currentValue.length > 0) model = currentValue;
      if (choices.length > 0) availableModels = uniqueStrings([...availableModels, ...choices]);
      if (model !== undefined) availableModels = uniqueStrings([model, ...availableModels]);
    } else if (key === "reasoning" || key === "reasoning_effort" || key === "thinking" || key === "thinking_level") {
      if (typeof currentValue === "string" && currentValue.length > 0) reasoning = currentValue;
      if (choices.length > 0) availableReasoning = uniqueStrings([...availableReasoning, ...choices]);
      if (reasoning !== undefined) availableReasoning = uniqueStrings([reasoning, ...availableReasoning]);
    }
  }

  return { model, reasoning, availableModels, availableReasoning };
}

function parseCost(cost: JsonObject | undefined): { usd?: number | undefined; currency?: string | undefined } {
  if (cost === undefined) return {};
  const usdCandidate = cost["usd"] ?? cost["total_usd"] ?? cost["total"] ?? cost["amount"];
  const usd = typeof usdCandidate === "number" && Number.isFinite(usdCandidate) ? usdCandidate : undefined;
  const currency = typeof cost["currency"] === "string" ? cost["currency"] : usd !== undefined ? "USD" : undefined;
  return { usd, currency };
}

type KnownEntityLine =
  | MessageLine
  | MessageChunkLine
  | ToolCallLine
  | ToolCallChunkLine
  | PlanLine
  | PlanRemovedLine
  | SubagentLine
  | UsageLine
  | ConfigLine
  | RequestLine
  | RequestResolvedLine
  | NoticeLine
  | StateLine
  | InfoLine
  | ReplayCompleteLine;

const KNOWN_ENTITY_KINDS = new Set<string>([
  "message",
  "message_chunk",
  "tool_call",
  "tool_call_chunk",
  "plan",
  "plan_removed",
  "subagent",
  "usage",
  "config",
  "request",
  "request_resolved",
  "notice",
  "state",
  "info",
  "replay_complete",
]);

function isEntityLine(event: Delivered): event is EntityLine {
  return "v" in event && event.v === 2;
}

function asKnownEntityLine(event: EntityLine): KnownEntityLine | undefined {
  return KNOWN_ENTITY_KINDS.has(event.kind) ? (event as KnownEntityLine) : undefined;
}

function upsertTimeline(
  timeline: readonly FapTimelineEntry[],
  kind: FapTimelineEntry["kind"],
  id: string,
): readonly FapTimelineEntry[] {
  if (timeline.some((entry) => entry.kind === kind && entry.id === id)) return timeline;
  return [...timeline, { kind, id }];
}

function upsertById<T extends { readonly id: string }>(list: readonly T[], item: T): readonly T[] {
  const index = list.findIndex((existing) => existing.id === item.id);
  if (index < 0) return [...list, item];
  const next = [...list];
  next[index] = item;
  return next;
}

/** Creates an empty `FapThreadState`, optionally seeded with known model/reasoning choices. */
export function createInitialFapThreadState(initial?: InitialFapThreadConfig): FapThreadState {
  const models = uniqueStrings([
    ...(initial?.model !== undefined ? [initial.model] : []),
    ...(initial?.availableModels ?? []),
  ]);
  const reasoning = uniqueStrings([
    ...(initial?.reasoning !== undefined ? [initial.reasoning] : []),
    ...(initial?.availableReasoning ?? DEFAULT_REASONING_LEVELS),
  ]);
  return {
    replayComplete: false,
    turnStatus: "idle",
    interrupting: false,
    timeline: [],
    messages: [],
    toolCalls: [],
    plans: [],
    subagents: [],
    pendingRequests: [],
    notices: [],
    config: {
      model: initial?.model,
      reasoning: initial?.reasoning,
      availableModels: models,
      availableReasoning: reasoning,
    },
  };
}

/**
 * Pure FAP event reducer handling V2 `EntityLine` updates (`message`, `message_chunk`, `tool_call`,
 * `tool_call_chunk`, `plan`, `plan_removed`, `subagent`, `usage`, `config`, `request`, `request_resolved`,
 * `notice`, `state`, `info`, `replay_complete`) as well as V1/turn lifecycle lines (`cursor`, `turn_started`,
 * `turn_ended`, `idle`, `assistant`, `tool`).
 */
export function reduceFapEvent(state: FapThreadState, event: Delivered): FapThreadState {
  if (event.kind === "cursor") {
    return { ...state, lastSeq: event.seq };
  }

  if (event.kind === "idle") {
    return {
      ...state,
      turnStatus: "idle",
      activeTurnId: undefined,
      interrupting: false,
    };
  }

  if (!isEntityLine(event)) {
    return reduceThreadEvent(state, event as ThreadEvent);
  }

  const nextSeq = typeof event.seq === "number" ? event.seq : state.lastSeq;
  const base: FapThreadState = nextSeq !== state.lastSeq ? { ...state, lastSeq: nextSeq } : state;
  const known = asKnownEntityLine(event);
  if (known === undefined) return base;

  switch (known.kind) {
    case "message": {
      const existing = base.messages.find((item) => item.id === known.message_id);
      const nextText = known.content !== undefined ? extractBlocksText(known.content) : (existing?.text ?? "");
      const item: FapMessageItem = {
        id: known.message_id,
        role: known.role,
        text: nextText,
        streaming: false,
        name: known.name ?? existing?.name,
        turnId: known.turn_id,
        at: known.at,
      };
      return {
        ...base,
        messages: upsertById(base.messages, item),
        timeline: upsertTimeline(base.timeline, "message", item.id),
      };
    }

    case "message_chunk": {
      const existing = base.messages.find((item) => item.id === known.message_id);
      const delta = extractBlockText(known.content);
      const item: FapMessageItem = {
        id: known.message_id,
        role: known.role,
        text: `${existing?.text ?? ""}${delta}`,
        streaming: true,
        name: existing?.name,
        turnId: known.turn_id,
        at: known.at,
      };
      return {
        ...base,
        messages: upsertById(base.messages, item),
        timeline: upsertTimeline(base.timeline, "message", item.id),
      };
    }

    case "tool_call": {
      const existing = base.toolCalls.find((item) => item.id === known.tool_call_id);
      const contentText = known.content !== undefined ? extractBlocksText(known.content) : undefined;
      const item: FapToolCallItem = {
        id: known.tool_call_id,
        name: known.name ?? existing?.name ?? "tool",
        title: known.title ?? existing?.title,
        toolKind: known.tool_kind ?? existing?.toolKind,
        status: known.status ?? existing?.status ?? "pending",
        outputText: contentText !== undefined && contentText.length > 0 ? contentText : (existing?.outputText ?? ""),
        rawInput: known.raw_input !== undefined ? known.raw_input : existing?.rawInput,
        rawOutput: known.raw_output !== undefined ? known.raw_output : existing?.rawOutput,
        parentToolCallId: known.parent_tool_call_id ?? existing?.parentToolCallId,
        turnId: known.turn_id,
        at: known.at,
      };
      return {
        ...base,
        toolCalls: upsertById(base.toolCalls, item),
        timeline: upsertTimeline(base.timeline, "tool_call", item.id),
      };
    }

    case "tool_call_chunk": {
      const existing = base.toolCalls.find((item) => item.id === known.tool_call_id);
      const delta = extractBlockText(known.content);
      const item: FapToolCallItem = {
        id: known.tool_call_id,
        name: existing?.name ?? "tool",
        title: existing?.title,
        toolKind: existing?.toolKind,
        status: existing?.status ?? "in_progress",
        outputText: `${existing?.outputText ?? ""}${delta}`,
        rawInput: existing?.rawInput,
        rawOutput: existing?.rawOutput,
        parentToolCallId: existing?.parentToolCallId,
        turnId: known.turn_id,
        at: known.at,
      };
      return {
        ...base,
        toolCalls: upsertById(base.toolCalls, item),
        timeline: upsertTimeline(base.timeline, "tool_call", item.id),
      };
    }

    case "plan": {
      const item: FapPlanItem = {
        id: known.plan_id,
        entries: parsePlanEntries(known.entries),
        markdown: known.markdown,
        path: known.path,
        at: known.at,
      };
      return {
        ...base,
        plans: upsertById(base.plans, item),
      };
    }

    case "plan_removed": {
      return {
        ...base,
        plans: base.plans.filter((plan) => plan.id !== known.plan_id),
      };
    }

    case "subagent": {
      const existing = base.subagents.find((item) => item.id === known.thread);
      const nextState = known.state ?? existing?.state ?? "running";
      const cancelCap = isRecord(known.capabilities) ? known.capabilities["cancel"] : undefined;
      const cancellable = ACTIVE_SUBAGENT_STATES.has(nextState) && cancelCap !== false;
      const item: FapSubagentItem = {
        id: known.thread,
        title: known.title ?? existing?.title ?? known.agent_type ?? known.thread,
        description: known.description ?? existing?.description,
        agentType: known.agent_type ?? existing?.agentType,
        state: nextState,
        toolCallId: known.tool_call_id ?? existing?.toolCallId,
        parentTurnId: known.parent_turn_id ?? existing?.parentTurnId,
        requestId: known.request_id ?? existing?.requestId,
        orphaned: known.orphaned ?? existing?.orphaned ?? false,
        cancellable,
        at: known.at,
      };
      return {
        ...base,
        subagents: upsertById(base.subagents, item),
      };
    }

    case "usage": {
      const { usd, currency } = parseCost(known.cost);
      const prev = base.usage;
      const usage: FapUsageSnapshot = {
        inputTokens: known.input_tokens ?? prev?.inputTokens,
        outputTokens: known.output_tokens ?? prev?.outputTokens,
        thinkingTokens: known.thinking_tokens ?? prev?.thinkingTokens,
        cacheReadTokens: known.cache_read_tokens ?? prev?.cacheReadTokens,
        cacheWriteTokens: known.cache_write_tokens ?? prev?.cacheWriteTokens,
        totalTokens: known.total_tokens ?? prev?.totalTokens,
        contextUsed: known.context_used ?? prev?.contextUsed,
        contextSize: known.context_size ?? prev?.contextSize,
        costUsd: usd ?? prev?.costUsd,
        costCurrency: currency ?? prev?.costCurrency,
      };
      return { ...base, usage };
    }

    case "config": {
      return {
        ...base,
        config: mergeConfigOptions(base.config, known.options),
      };
    }

    case "request": {
      const item: FapRequestItem = {
        requestId: known.request_id,
        requestKind: known.request_kind,
        approvalKind: known.approval_kind,
        title: known.title,
        description: known.description,
        options: parseRequestOptions(known.options),
        blocking: known.blocking,
        deadline: known.deadline,
        url: known.url,
        at: known.at,
      };
      const existingIndex = base.pendingRequests.findIndex((req) => req.requestId === item.requestId);
      const pendingRequests =
        existingIndex < 0
          ? [...base.pendingRequests, item]
          : base.pendingRequests.map((req, idx) => (idx === existingIndex ? item : req));
      return { ...base, pendingRequests };
    }

    case "request_resolved": {
      return {
        ...base,
        pendingRequests: base.pendingRequests.filter((req) => req.requestId !== known.request_id),
      };
    }

    case "notice": {
      const id = `notice-${known.seq}`;
      const item: FapNoticeItem = {
        id,
        severity: known.severity,
        title: known.title,
        description: known.description,
        at: known.at,
      };
      return {
        ...base,
        notices: upsertById(base.notices, item),
        timeline: upsertTimeline(base.timeline, "notice", id),
      };
    }

    case "state": {
      const normalized = known.state.toLowerCase();
      if (normalized === "running" || normalized === "working" || normalized === "busy") {
        return { ...base, turnStatus: "running" };
      }
      if (
        normalized === "idle" ||
        normalized === "completed" ||
        normalized === "interrupted" ||
        normalized === "cancelled" ||
        normalized === "failed" ||
        normalized === "error"
      ) {
        return {
          ...base,
          turnStatus: "idle",
          activeTurnId: undefined,
          interrupting: false,
          ...(normalized === "failed" || normalized === "error" ? { lastTurnStatus: normalized } : {}),
        };
      }
      return base;
    }

    case "info": {
      return typeof known.title === "string" && known.title.length > 0
        ? { ...base, title: known.title }
        : base;
    }

    case "replay_complete": {
      return { ...base, replayComplete: true };
    }
  }
}

function reduceThreadEvent(state: FapThreadState, event: ThreadEvent): FapThreadState {
  if (event.kind === "idle") {
    return {
      ...state,
      turnStatus: "idle",
      activeTurnId: undefined,
      interrupting: false,
    };
  }

  const base: FapThreadState = { ...state, lastSeq: event.seq };

  switch (event.kind) {
    case "turn_started": {
      const nextModel = event.model.length > 0 ? event.model : base.config.model;
      const nextModels =
        nextModel !== undefined
          ? uniqueStrings([nextModel, ...base.config.availableModels])
          : base.config.availableModels;
      return {
        ...base,
        turnStatus: "running",
        activeTurnId: event.turn_id,
        interrupting: false,
        config: {
          ...base.config,
          model: nextModel,
          availableModels: nextModels,
        },
      };
    }

    case "turn_ended": {
      const finalizedMessages = base.messages.map((message) =>
        message.streaming ? { ...message, streaming: false } : message,
      );
      const hasTurnAssistant = finalizedMessages.some(
        (message) => message.role === "assistant" && message.turnId === event.turn_id && message.text.length > 0,
      );
      let messages: readonly FapMessageItem[] = finalizedMessages;
      let timeline = base.timeline;
      if (!hasTurnAssistant && event.response.length > 0) {
        const id = `turn-${event.turn_id}-assistant`;
        messages = upsertById(messages, {
          id,
          role: "assistant",
          text: event.response,
          streaming: false,
          turnId: event.turn_id,
          at: event.at,
        });
        timeline = upsertTimeline(timeline, "message", id);
      }
      return {
        ...base,
        turnStatus: "idle",
        activeTurnId: undefined,
        lastTurnStatus: event.status,
        lastTurnError: event.error,
        interrupting: false,
        messages,
        timeline,
      };
    }

    case "assistant": {
      const id = `v1-assistant-${event.seq}`;
      const item: FapMessageItem = {
        id,
        role: "assistant",
        text: event.text,
        streaming: false,
        turnId: event.turn_id,
        at: event.at,
      };
      return {
        ...base,
        messages: upsertById(base.messages, item),
        timeline: upsertTimeline(base.timeline, "message", id),
      };
    }

    case "tool": {
      const id = `v1-tool-${event.seq}`;
      const item: FapToolCallItem = {
        id,
        name: event.name,
        status: event.failed ? "failed" : "completed",
        outputText: event.content,
        turnId: event.turn_id,
        at: event.at,
      };
      return {
        ...base,
        toolCalls: upsertById(base.toolCalls, item),
        timeline: upsertTimeline(base.timeline, "tool_call", id),
      };
    }

    case "steered":
      return base;
  }
}

type ReducerAction =
  | { readonly type: "reset"; readonly initial?: InitialFapThreadConfig | undefined }
  | { readonly type: "event"; readonly event: Delivered }
  | { readonly type: "set_interrupting"; readonly interrupting: boolean }
  | { readonly type: "set_model"; readonly model: string }
  | { readonly type: "set_reasoning"; readonly reasoning: string }
  | { readonly type: "merge_models"; readonly models: readonly string[] }
  | { readonly type: "resolve_request_optimistic"; readonly requestId: string }
  | { readonly type: "mark_subagent_cancelling"; readonly entityId: string }
  | {
      readonly type: "rollback_subagent_cancelling";
      readonly entityId: string;
      readonly state: string;
      readonly cancellable: boolean;
    };

function threadReducer(state: FapThreadState, action: ReducerAction): FapThreadState {
  switch (action.type) {
    case "reset":
      return createInitialFapThreadState(action.initial);
    case "event":
      return reduceFapEvent(state, action.event);
    case "set_interrupting":
      return state.interrupting === action.interrupting ? state : { ...state, interrupting: action.interrupting };
    case "set_model":
      return {
        ...state,
        config: {
          ...state.config,
          model: action.model,
          availableModels: uniqueStrings([action.model, ...state.config.availableModels]),
        },
      };
    case "set_reasoning":
      return {
        ...state,
        config: {
          ...state.config,
          reasoning: action.reasoning,
          availableReasoning: uniqueStrings([action.reasoning, ...state.config.availableReasoning]),
        },
      };
    case "merge_models":
      return {
        ...state,
        config: {
          ...state.config,
          availableModels: uniqueStrings([...state.config.availableModels, ...action.models]),
        },
      };
    case "resolve_request_optimistic":
      return {
        ...state,
        pendingRequests: state.pendingRequests.filter((req) => req.requestId !== action.requestId),
      };
    case "mark_subagent_cancelling":
      return {
        ...state,
        subagents: state.subagents.map((item) =>
          item.id === action.entityId ? { ...item, state: "cancelling", cancellable: false } : item,
        ),
      };
    case "rollback_subagent_cancelling":
      return {
        ...state,
        subagents: state.subagents.map((item) =>
          item.id === action.entityId && item.state === "cancelling"
            ? { ...item, state: action.state, cancellable: action.cancellable }
            : item,
        ),
      };
  }
}

function extractWritesHeld(error: unknown): FapWritesHeldState | undefined {
  if (!isOvisError(error)) return undefined;
  if (error.kind !== "writes_held" && error.code !== "writes_held") return undefined;
  const details = error.details;
  const paneCandidate = details?.["pane_id"] ?? details?.["paneId"];
  const paneId = typeof paneCandidate === "string" && paneCandidate.length > 0 ? paneCandidate : undefined;
  const reason = typeof details?.["reason"] === "string" ? details["reason"] : "handed_off_to_pane";
  return {
    reason,
    paneId,
    message: error.message || "Thread writes are currently held by a terminal pane.",
  };
}

function parseModelListResponse(result: JsonObject): string[] {
  const list = result["models"] ?? result["items"];
  return extractOptionValues(list);
}

export interface UseFapThreadOptions {
  readonly threadId: string;
  readonly bootId: string;
  readonly machineId?: string | undefined;
  readonly harness?: string | undefined;
  readonly model?: string | undefined;
  readonly reasoning?: string | undefined;
  readonly availableModels?: readonly string[] | undefined;
  readonly availableReasoning?: readonly string[] | undefined;
  readonly terminalConnected?: boolean | undefined;
  readonly transport?: Transport | undefined;
  readonly support?: LinkSupportHandle | undefined;
  readonly client?: OvisClient | undefined;
  readonly onTerminalHandoff?: ((result: HandoffTerminalResult) => void) | undefined;
  /** Invoked only for live stream events received after `replay_complete`; cold replay stays silent. */
  readonly onLiveEvent?: ((event: Delivered) => void) | undefined;
}

export interface UseFapThreadResult {
  readonly connectionStatus: FapConnectionStatus;
  readonly unavailable?: LinkUnavailable | undefined;
  readonly readOnly: boolean;
  readonly writesHeld?: FapWritesHeldState | undefined;
  readonly handoffResult?: HandoffTerminalResult | undefined;
  readonly handoffPending: boolean;
  readonly releasePending: boolean;
  readonly actionError?: string | undefined;
  readonly state: FapThreadState;
  readonly send: (message: string) => Promise<boolean>;
  readonly interrupt: () => Promise<void>;
  readonly setModel: (model: string) => Promise<void>;
  readonly setReasoning: (level: string) => Promise<void>;
  readonly answerRequest: (requestId: string, answer: Json) => Promise<void>;
  readonly cancelEntity: (entityId: string, entity?: CancelEntityKind) => Promise<void>;
  readonly openInTerminal: (
    mode?: HandoffMode,
    options?: Omit<OpenInTerminalOptions, "mode">,
  ) => Promise<HandoffTerminalResult | undefined>;
  readonly releaseHandoff: (paneId?: string) => Promise<void>;
  readonly clearError: () => void;
  readonly retry: () => void;
}

/**
 * React hook managing a FAP agent thread over `@ovis/sdk` and `linkSupport`:
 * - Probes availability cleanly per `(bootId, machineId)` and surfaces `unavailable` when absent.
 * - Subscribes to V2 `EntityLine` streams (with V1 fallback) and reduces into reactive UI state.
 * - Provides optimistic `"interrupting"` state immediately on `interrupt()`.
 * - Exposes instant `setModel`, `setReasoning`, `answerRequest`, `cancelEntity`, `openInTerminal`, and `releaseHandoff`.
 */
export function useFapThread(options: UseFapThreadOptions): UseFapThreadResult {
  const {
    threadId,
    bootId,
    machineId,
    harness,
    model,
    reasoning,
    availableModels,
    availableReasoning,
    terminalConnected = true,
    transport,
    support,
    client,
    onTerminalHandoff,
    onLiveEvent,
  } = options;

  const [state, dispatch] = useReducer(
    threadReducer,
    { model, reasoning, availableModels, availableReasoning },
    createInitialFapThreadState,
  );
  const [connectionStatus, setConnectionStatus] = useState<FapConnectionStatus>("connecting");
  const [unavailable, setUnavailable] = useState<LinkUnavailable | undefined>(undefined);
  const [readOnly, setReadOnly] = useState(false);
  const [writesHeld, setWritesHeld] = useState<FapWritesHeldState | undefined>(undefined);
  const [handoffResult, setHandoffResult] = useState<HandoffTerminalResult | undefined>(undefined);
  const [handoffPending, setHandoffPending] = useState(false);
  const [releasePending, setReleasePending] = useState(false);
  const [actionError, setActionError] = useState<string | undefined>(undefined);
  const [attempt, setAttempt] = useState(0);

  const threadRef = useRef<ThreadHandle | undefined>(undefined);
  const stateRef = useRef<FapThreadState>(state);
  stateRef.current = state;

  const terminalConnectedRef = useRef(terminalConnected);
  terminalConnectedRef.current = terminalConnected;

  const onTerminalHandoffRef = useRef(onTerminalHandoff);
  onTerminalHandoffRef.current = onTerminalHandoff;

  const onLiveEventRef = useRef(onLiveEvent);
  onLiveEventRef.current = onLiveEvent;

  const handoffGenRef = useRef(0);
  const handoffControllerRef = useRef<AbortController | undefined>(undefined);

  const initialConfigRef = useRef<InitialFapThreadConfig>({
    model,
    reasoning,
    availableModels,
    availableReasoning,
  });
  initialConfigRef.current = { model, reasoning, availableModels, availableReasoning };

  const handleActionFailure = useCallback((error: unknown, fallbackMessage: string) => {
    const held = extractWritesHeld(error);
    if (held !== undefined) {
      setWritesHeld(held);
      setActionError(undefined);
      return;
    }
    setActionError(error instanceof Error && error.message.length > 0 ? error.message : fallbackMessage);
  }, []);

  useEffect(() => {
    let cancelled = false;
    const streamController = new AbortController();
    let ownedLink: FapLink | undefined;

    threadRef.current = undefined;
    handoffGenRef.current += 1;
    handoffControllerRef.current?.abort();
    handoffControllerRef.current = undefined;
    setConnectionStatus("connecting");
    setUnavailable(undefined);
    setReadOnly(false);
    setWritesHeld(undefined);
    setHandoffResult(undefined);
    setHandoffPending(false);
    setActionError(undefined);
    dispatch({
      type: "reset",
      initial: initialConfigRef.current,
    });

    const activeTransport = transport ?? getTransport();
    const activeSupport =
      support ??
      transportLinkSupport(activeTransport, () => terminalConnectedRef.current, machineId !== undefined ? { machineId } : undefined);

    void (async () => {
      let threadHandle: ThreadHandle;
      let agentsApi: AgentsApi;
      let offeredOps: readonly string[] = [];

      if (client !== undefined) {
        const link = client.fapLink(machineId);
        try {
          const hello = await link.hello(streamController.signal);
          if (cancelled || streamController.signal.aborted) return;
          if (hello.access === "read") setReadOnly(true);
          offeredOps = hello.ops;
        } catch (error) {
          if (cancelled || streamController.signal.aborted) return;
          setUnavailable({ reason: "lost" });
          setConnectionStatus("unavailable");
          setActionError(error instanceof Error ? error.message : "Failed to connect.");
          return;
        }
        agentsApi =
          machineId !== undefined && machineId !== "" && machineId !== "local"
            ? client.machine(machineId).agents
            : client.agents;
        threadHandle = agentsApi.get(threadId);
      } else {
        const result = await activeSupport.connect(bootId, {
          signal: streamController.signal,
          machineId,
        });
        if (cancelled || streamController.signal.aborted) {
          if ("link" in result) void result.link.close();
          return;
        }
        if ("unavailable" in result) {
          setUnavailable(result.unavailable);
          setConnectionStatus("unavailable");
          return;
        }
        ownedLink = result.link;
        try {
          const hello = await result.link.hello(streamController.signal);
          if (cancelled || streamController.signal.aborted) {
            void result.link.close();
            return;
          }
          if (hello.access === "read") setReadOnly(true);
          offeredOps = hello.ops;
        } catch {
          if (cancelled || streamController.signal.aborted) {
            void result.link.close();
            return;
          }
          setUnavailable({ reason: "lost" });
          setConnectionStatus("unavailable");
          void result.link.close();
          return;
        }

        const sdkTransport = createWebOvisTransport(activeTransport);
        agentsApi = createAgentsApi(sdkTransport, () => result.link, machineId);
        threadHandle = agentsApi.get(threadId);
      }

      if (cancelled || streamController.signal.aborted) return;

      const trimmedHarness = harness?.trim();
      if (offeredOps.includes("models") && trimmedHarness !== undefined && trimmedHarness.length > 0) {
        void agentsApi
          .models({ harness: trimmedHarness, signal: streamController.signal })
          .then((modelsResult) => {
            if (cancelled || streamController.signal.aborted) return;
            const parsed = parseModelListResponse(modelsResult);
            if (parsed.length > 0) dispatch({ type: "merge_models", models: parsed });
          })
          .catch(() => undefined);
      }

      if (offeredOps.includes("thread_read")) {
        try {
          const readResult = await threadHandle.read({ limit: 1, signal: streamController.signal });
          if (cancelled || streamController.signal.aborted) return;
          const paneId = readResult["handed_off_to_pane"];
          if (typeof paneId === "string" && paneId.length > 0) {
            setWritesHeld({
              reason: "handed_off_to_pane",
              paneId,
              message: `Thread ${threadId} is handed off to terminal pane ${paneId}.`,
            });
          }
        } catch {
          if (cancelled || streamController.signal.aborted) return;
        }
      }

      threadRef.current = threadHandle;
      setConnectionStatus("connected");

      try {
        let sawReplayComplete = false;
        for await (const event of threadHandle.subscribe({ replay: true, signal: streamController.signal })) {
          if (cancelled) break;
          dispatch({ type: "event", event });
          if (isEntityLine(event) && event.kind === "replay_complete") {
            sawReplayComplete = true;
            continue;
          }
          if (sawReplayComplete) {
            onLiveEventRef.current?.(event);
          }
        }
      } catch (error) {
        if (cancelled || streamController.signal.aborted) return;
        const held = extractWritesHeld(error);
        if (held !== undefined) {
          setWritesHeld(held);
        } else {
          setActionError(error instanceof Error ? error.message : "Thread event stream ended.");
        }
      }
    })();

    return () => {
      cancelled = true;
      streamController.abort();
      handoffGenRef.current += 1;
      handoffControllerRef.current?.abort();
      handoffControllerRef.current = undefined;
      threadRef.current = undefined;
      if (ownedLink !== undefined) {
        void ownedLink.close();
      }
    };
  }, [threadId, bootId, machineId, harness, transport, support, client, attempt]);

  const send = useCallback(
    async (message: string): Promise<boolean> => {
      const trimmed = message.trim();
      const handle = threadRef.current;
      if (trimmed.length === 0 || handle === undefined) return false;
      setActionError(undefined);
      try {
        await handle.send(trimmed);
        return true;
      } catch (error) {
        handleActionFailure(error, "Failed to send message.");
        return false;
      }
    },
    [handleActionFailure],
  );

  const interrupt = useCallback(async (): Promise<void> => {
    const handle = threadRef.current;
    if (handle === undefined) return;
    setActionError(undefined);
    // Optimistically mark interrupting immediately to hide backend interrupt teardown latency.
    dispatch({ type: "set_interrupting", interrupting: true });
    try {
      await handle.interrupt();
      if (stateRef.current.turnStatus === "idle") {
        dispatch({ type: "set_interrupting", interrupting: false });
      }
    } catch (error) {
      dispatch({ type: "set_interrupting", interrupting: false });
      handleActionFailure(error, "Failed to interrupt thread.");
    }
  }, [handleActionFailure]);

  const setModel = useCallback(
    async (nextModel: string): Promise<void> => {
      const handle = threadRef.current;
      if (handle === undefined || nextModel.trim().length === 0) return;
      const previousModel = stateRef.current.config.model;
      setActionError(undefined);
      dispatch({ type: "set_model", model: nextModel });
      try {
        await handle.setModel(nextModel);
      } catch (error) {
        if (previousModel !== undefined) dispatch({ type: "set_model", model: previousModel });
        handleActionFailure(error, "Failed to change model.");
      }
    },
    [handleActionFailure],
  );

  const setReasoning = useCallback(
    async (level: string): Promise<void> => {
      const handle = threadRef.current;
      if (handle === undefined || level.trim().length === 0) return;
      const previousReasoning = stateRef.current.config.reasoning;
      setActionError(undefined);
      dispatch({ type: "set_reasoning", reasoning: level });
      try {
        await handle.setReasoning(level);
      } catch (error) {
        if (previousReasoning !== undefined) dispatch({ type: "set_reasoning", reasoning: previousReasoning });
        handleActionFailure(error, "Failed to change reasoning level.");
      }
    },
    [handleActionFailure],
  );

  const answerRequest = useCallback(
    async (requestId: string, answer: Json): Promise<void> => {
      const handle = threadRef.current;
      if (handle === undefined) return;
      setActionError(undefined);
      try {
        await handle.answerRequest(requestId, answer);
        dispatch({ type: "resolve_request_optimistic", requestId });
      } catch (error) {
        handleActionFailure(error, "Failed to answer request.");
      }
    },
    [handleActionFailure],
  );

  const cancelEntity = useCallback(
    async (entityId: string, entity: CancelEntityKind = "subagent"): Promise<void> => {
      const handle = threadRef.current;
      if (handle === undefined) return;
      const previousSubagent = stateRef.current.subagents.find((item) => item.id === entityId);
      setActionError(undefined);
      dispatch({ type: "mark_subagent_cancelling", entityId });
      try {
        await handle.cancelEntity(entityId, entity);
      } catch (error) {
        if (previousSubagent !== undefined) {
          dispatch({
            type: "rollback_subagent_cancelling",
            entityId,
            state: previousSubagent.state,
            cancellable: previousSubagent.cancellable,
          });
        }
        handleActionFailure(error, "Failed to cancel entity.");
      }
    },
    [handleActionFailure],
  );

  const openInTerminal = useCallback(
    async (
      mode: HandoffMode = "auto",
      handoffOptions?: Omit<OpenInTerminalOptions, "mode">,
    ): Promise<HandoffTerminalResult | undefined> => {
      const handle = threadRef.current;
      if (handle === undefined) return undefined;
      handoffControllerRef.current?.abort();
      const controller = new AbortController();
      handoffControllerRef.current = controller;
      const gen = (handoffGenRef.current += 1);

      const callerSignal = handoffOptions?.signal;
      const onCallerAbort = () => controller.abort();
      if (callerSignal !== undefined) {
        if (callerSignal.aborted) {
          controller.abort();
        } else {
          callerSignal.addEventListener("abort", onCallerAbort, { once: true });
        }
      }

      setHandoffPending(true);
      setActionError(undefined);
      try {
        const result = await handle.openInTerminal({
          ...(handoffOptions ?? {}),
          mode,
          signal: controller.signal,
        });
        if (controller.signal.aborted || handoffGenRef.current !== gen) {
          return undefined;
        }
        setHandoffResult(result);
        if (result.requiresLock === true || result.mode === "takeover") {
          setWritesHeld({
            reason: "handed_off_to_pane",
            paneId: result.paneId,
            message: result.warning ?? "Handed off to terminal pane.",
          });
        }
        onTerminalHandoffRef.current?.(result);
        return result;
      } catch (error) {
        if (controller.signal.aborted || handoffGenRef.current !== gen) {
          return undefined;
        }
        handleActionFailure(error, "Failed to open thread in terminal.");
        return undefined;
      } finally {
        callerSignal?.removeEventListener("abort", onCallerAbort);
        if (handoffControllerRef.current === controller) {
          handoffControllerRef.current = undefined;
        }
        if (handoffGenRef.current === gen) {
          setHandoffPending(false);
        }
      }
    },
    [handleActionFailure],
  );

  const releaseHandoff = useCallback(
    async (paneId?: string): Promise<void> => {
      const handle = threadRef.current;
      if (handle === undefined) return;
      setReleasePending(true);
      setActionError(undefined);
      try {
        const effectivePaneId = paneId ?? writesHeld?.paneId;
        await handle.releaseHandoff(
          effectivePaneId !== undefined ? { paneId: effectivePaneId } : undefined,
        );
        setWritesHeld(undefined);
      } catch (error) {
        handleActionFailure(error, "Failed to release terminal handoff.");
      } finally {
        setReleasePending(false);
      }
    },
    [handleActionFailure, writesHeld?.paneId],
  );

  const clearError = useCallback(() => {
    setActionError(undefined);
  }, []);

  const retry = useCallback(() => {
    support?.reset(bootId, machineId);
    setAttempt((current) => current + 1);
  }, [support, bootId, machineId]);

  return {
    connectionStatus,
    unavailable,
    readOnly,
    writesHeld,
    handoffResult,
    handoffPending,
    releasePending,
    actionError,
    state,
    send,
    interrupt,
    setModel,
    setReasoning,
    answerRequest,
    cancelEntity,
    openInTerminal,
    releaseHandoff,
    clearError,
    retry,
  };
}
