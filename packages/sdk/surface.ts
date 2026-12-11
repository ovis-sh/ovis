import type { Json, JsonObject } from "../fap-link/link.ts";
import type { PaneDirection, SplitPaneDirection } from "../protocol/pane-layout.ts";
import type { RepoBranchComparison, RepoDiffScope } from "../protocol/repo-diff.ts";
import type { ReadFormat, ReadSource } from "../protocol/runtime-api.ts";
import type { UsageProviderId } from "../protocol/usage.ts";
import type {
  AgentsApi,
  CancelEntityKind,
  HandoffDirection,
  HandoffMode,
  HandoffPlacement,
  PermissionPreset,
  ReasoningLevel,
  ReasoningScope,
  ThreadConfigValue,
  ThreadReadView,
  ThreadSendDelivery,
  ThreadState,
} from "./agents.ts";
import { OvisError, assertKnownKeys } from "./errors.ts";
import { type FilesApi, encodeBase64 } from "./files.ts";
import type { MachineClient, MachinesApi } from "./machine-client.ts";
import type { TerminalDelivery, TerminalsApi } from "./terminals.ts";
import type { UsageApi } from "./usage.ts";
import type { WorkspaceAgentLaunch, WorkspacesApi } from "./workspaces.ts";
import {
  OVIS_SDK_SURFACE,
  type JsonSchemaObject,
  type OvisSurfaceEntry,
  type SurfaceAccess,
  type SurfaceCategory,
} from "./surface-registry.ts";

export {
  OVIS_SDK_SURFACE,
  type JsonSchemaObject,
  type OvisSurfaceEntry,
  type SurfaceAccess,
  type SurfaceCategory,
};

export interface InvokeSurfaceOptions {
  readonly readOnly?: boolean | undefined;
  readonly signal?: AbortSignal | undefined;
}

/** Structural client interface accepted by `invokeSurface` (satisfied by `OvisClient`). */
export interface OvisSurfaceClient {
  readonly machines: MachinesApi;
  machine(id: string): MachineClient;
  readonly agents: AgentsApi;
  readonly terminals: TerminalsApi;
  readonly workspaces: WorkspacesApi;
  readonly files: FilesApi;
  readonly usage: UsageApi;
}

const SURFACE_BY_NAME: ReadonlyMap<string, OvisSurfaceEntry> = new Map(
  OVIS_SDK_SURFACE.map((entry) => [entry.name, entry]),
);

export function getSurfaceEntry(toolName: string): OvisSurfaceEntry | undefined {
  return SURFACE_BY_NAME.get(toolName);
}

export function listSurfaceEntries(filter?: {
  readonly category?: SurfaceCategory | undefined;
  readonly access?: SurfaceAccess | undefined;
}): readonly OvisSurfaceEntry[] {
  if (filter === undefined) return OVIS_SDK_SURFACE;
  return OVIS_SDK_SURFACE.filter(
    (entry) =>
      (filter.category === undefined || entry.category === filter.category) &&
      (filter.access === undefined || entry.access === filter.access),
  );
}

function asObjectInput(input: unknown, toolName: string): Record<string, unknown> {
  if (input === undefined || input === null) return {};
  if (typeof input !== "object" || Array.isArray(input)) {
    throw new OvisError({
      kind: "usage",
      code: "invalid_arguments",
      message: `Input for ${toolName} must be a JSON object.`,
    });
  }
  return input as Record<string, unknown>;
}

function readString(obj: Record<string, unknown>, key: string, toolName: string, required: true): string;
function readString(obj: Record<string, unknown>, key: string, toolName: string, required?: false): string | undefined;
function readString(obj: Record<string, unknown>, key: string, toolName: string, required = false): string | undefined {
  const value = obj[key];
  if (value === undefined) {
    if (required) {
      throw new OvisError({
        kind: "usage",
        code: "missing_argument",
        message: `${toolName} requires "${key}" (string).`,
      });
    }
    return undefined;
  }
  if (typeof value !== "string") {
    throw new OvisError({
      kind: "usage",
      code: "invalid_arguments",
      message: `${toolName} expects "${key}" to be a string.`,
    });
  }
  return value;
}

function readBoolean(obj: Record<string, unknown>, key: string, toolName: string): boolean | undefined {
  const value = obj[key];
  if (value === undefined) return undefined;
  if (typeof value !== "boolean") {
    throw new OvisError({
      kind: "usage",
      code: "invalid_arguments",
      message: `${toolName} expects "${key}" to be a boolean.`,
    });
  }
  return value;
}

function readNumber(obj: Record<string, unknown>, key: string, toolName: string): number | undefined {
  const value = obj[key];
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new OvisError({
      kind: "usage",
      code: "invalid_arguments",
      message: `${toolName} expects "${key}" to be a finite number.`,
    });
  }
  return value;
}

function readStringArray(obj: Record<string, unknown>, key: string, toolName: string, required: true): string[];
function readStringArray(obj: Record<string, unknown>, key: string, toolName: string, required?: false): string[] | undefined;
function readStringArray(obj: Record<string, unknown>, key: string, toolName: string, required = false): string[] | undefined {
  const value = obj[key];
  if (value === undefined) {
    if (required) {
      throw new OvisError({
        kind: "usage",
        code: "missing_argument",
        message: `${toolName} requires "${key}" (string[]).`,
      });
    }
    return undefined;
  }
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    throw new OvisError({
      kind: "usage",
      code: "invalid_arguments",
      message: `${toolName} expects "${key}" to be an array of strings.`,
    });
  }
  return value as string[];
}

function readObject(obj: Record<string, unknown>, key: string, toolName: string, required: true): Record<string, unknown>;
function readObject(obj: Record<string, unknown>, key: string, toolName: string, required?: false): Record<string, unknown> | undefined;
function readObject(obj: Record<string, unknown>, key: string, toolName: string, required = false): Record<string, unknown> | undefined {
  const value = obj[key];
  if (value === undefined) {
    if (required) {
      throw new OvisError({
        kind: "usage",
        code: "missing_argument",
        message: `${toolName} requires "${key}" (object).`,
      });
    }
    return undefined;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new OvisError({
      kind: "usage",
      code: "invalid_arguments",
      message: `${toolName} expects "${key}" to be an object.`,
    });
  }
  return value as Record<string, unknown>;
}

function readObjectArray(obj: Record<string, unknown>, key: string, toolName: string): JsonObject[] | undefined {
  const value = obj[key];
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.some((item) => typeof item !== "object" || item === null || Array.isArray(item))) {
    throw new OvisError({
      kind: "usage",
      code: "invalid_arguments",
      message: `${toolName} expects "${key}" to be an array of objects.`,
    });
  }
  return value as JsonObject[];
}

function readConfigValue(obj: Record<string, unknown>, key: string, toolName: string): ThreadConfigValue {
  if (!(key in obj) || obj[key] === undefined) {
    throw new OvisError({
      kind: "usage",
      code: "missing_argument",
      message: `${toolName} requires "${key}" (string, boolean, or null).`,
    });
  }
  const value = obj[key];
  if (typeof value !== "string" && typeof value !== "boolean" && value !== null) {
    throw new OvisError({
      kind: "usage",
      code: "invalid_arguments",
      message: `${toolName} expects "${key}" to be a string, boolean, or null.`,
    });
  }
  return value;
}

function isTextContentType(contentType: string): boolean {
  const mime = contentType.split(";")[0]?.trim().toLowerCase() ?? "";
  return (
    mime.startsWith("text/") ||
    mime === "application/json" ||
    mime === "application/xml" ||
    mime === "application/javascript" ||
    mime === "application/typescript" ||
    mime.endsWith("+json") ||
    mime.endsWith("+xml")
  );
}

/**
 * Validates and dispatches a declarative Ovis SDK tool invocation (for `ovis sdk` and `ovis mcp`).
 * Enforces `readOnly`, unknown tool names, unknown input keys, required arguments, and `machineId` scoping.
 */
export async function invokeSurface(
  client: OvisSurfaceClient,
  toolName: string,
  input: unknown = {},
  options?: InvokeSurfaceOptions,
): Promise<unknown> {
  const entry = SURFACE_BY_NAME.get(toolName);
  if (entry === undefined) {
    throw new OvisError({
      kind: "not_found",
      code: "unknown_tool",
      message: `Unknown Ovis SDK tool "${toolName}".`,
      hint: "List available tools from OVIS_SDK_SURFACE.",
      details: { toolName },
    });
  }
  if (options?.readOnly === true && entry.access === "write") {
    throw new OvisError({
      kind: "forbidden",
      code: "read_only",
      message: `Tool "${toolName}" is a write operation and is blocked in read-only mode.`,
      details: { toolName, access: entry.access },
    });
  }

  const args = asObjectInput(input, toolName);
  assertKnownKeys(args, Object.keys(entry.inputSchema.properties), toolName);

  const signal = options?.signal;
  const machineId = "machineId" in entry.inputSchema.properties ? readString(args, "machineId", toolName) : undefined;
  const target: Pick<OvisSurfaceClient, "agents" | "terminals" | "workspaces" | "files" | "usage"> =
    machineId !== undefined && machineId !== "local" ? client.machine(machineId) : client;

  switch (toolName) {
    // machines.*
    case "machines.list":
      return client.machines.list({
        verifySourceBoot: readString(args, "verifySourceBoot", toolName),
        compact: readBoolean(args, "compact", toolName),
        signal,
      });

    // agents.*
    case "agents.harnesses":
      return target.agents.harnesses({
        account: readBoolean(args, "account", toolName),
        harness: readString(args, "harness", toolName),
        refresh: readBoolean(args, "refresh", toolName),
        signal,
      });
    case "agents.models":
      return target.agents.models({
        harness: readString(args, "harness", toolName, true),
        refresh: readBoolean(args, "refresh", toolName),
        signal,
      });
    case "agents.list":
      return target.agents.list({
        all_scope: readBoolean(args, "all_scope", toolName),
        state: readStringArray(args, "state", toolName) as ThreadState[] | undefined,
        signal,
      });
    case "agents.create": {
      const created = await target.agents.create({
        harness: readString(args, "harness", toolName),
        prompt: readString(args, "prompt", toolName),
        content: readObjectArray(args, "content", toolName),
        name: readString(args, "name", toolName),
        alias: readString(args, "alias", toolName),
        cwd: readString(args, "cwd", toolName),
        model: readString(args, "model", toolName),
        idempotency_key: readString(args, "idempotency_key", toolName),
        fork_from: readString(args, "fork_from", toolName),
        surface: readString(args, "surface", toolName),
        reasoning: readString(args, "reasoning", toolName) as ReasoningLevel | undefined,
        permission_preset: readString(args, "permission_preset", toolName) as PermissionPreset | undefined,
        skills: readStringArray(args, "skills", toolName),
        add_dirs: readStringArray(args, "add_dirs", toolName),
        extra_args: readStringArray(args, "extra_args", toolName),
        handover: args["handover"] as Json | undefined,
        memory: args["memory"] as Json | undefined,
        parent: args["parent"] as Json | undefined,
        origin: readObject(args, "origin", toolName) as JsonObject | undefined,
        json_schema: readObject(args, "json_schema", toolName) as JsonObject | undefined,
        writes: readStringArray(args, "writes", toolName),
        checks: readObjectArray(args, "checks", toolName),
        requests: args["requests"] as Json | undefined,
        config: readObject(args, "config", toolName) as JsonObject | undefined,
        session: readString(args, "session", toolName),
        client: readObject(args, "client", toolName) as JsonObject | undefined,
        mcp_servers: readObjectArray(args, "mcp_servers", toolName),
        system_prompt: args["system_prompt"] as Json | undefined,
        sender: readString(args, "sender", toolName),
        signal,
      });
      return { threadId: created.thread.id, result: created.result };
    }
    case "agents.read":
      return target.agents.get(readString(args, "threadId", toolName, true)).read({
        all_scope: readBoolean(args, "all_scope", toolName),
        cursor: readString(args, "cursor", toolName),
        max_bytes: readNumber(args, "max_bytes", toolName),
        wait_ms: readNumber(args, "wait_ms", toolName),
        limit: readNumber(args, "limit", toolName),
        view: readString(args, "view", toolName) as ThreadReadView | undefined,
        signal,
      });
    case "agents.send":
      return target.agents.get(readString(args, "threadId", toolName, true)).send({
        all_scope: readBoolean(args, "all_scope", toolName),
        message: readString(args, "message", toolName),
        content: readObjectArray(args, "content", toolName),
        delivery: readString(args, "delivery", toolName) as ThreadSendDelivery | undefined,
        expected_turn_id: readString(args, "expected_turn_id", toolName),
        summary: readString(args, "summary", toolName),
        sender: readString(args, "sender", toolName),
        idempotency_key: readString(args, "idempotency_key", toolName),
        mcp_values: readObjectArray(args, "mcp_values", toolName),
        signal,
      });
    case "agents.interrupt":
      return target.agents.get(readString(args, "threadId", toolName, true)).interrupt({
        all_scope: readBoolean(args, "all_scope", toolName),
        turn_id: readString(args, "turn_id", toolName),
        signal,
      });
    case "agents.retract":
      return target.agents.get(readString(args, "threadId", toolName, true)).retract({
        turn_id: readString(args, "turn_id", toolName, true),
        all_scope: readBoolean(args, "all_scope", toolName),
        idempotency_key: readString(args, "idempotency_key", toolName),
        signal,
      });
    case "agents.set_model":
      return target.agents
        .get(readString(args, "threadId", toolName, true))
        .setModel(readString(args, "model", toolName, true), {
          provider: readString(args, "provider", toolName),
          all_scope: readBoolean(args, "all_scope", toolName),
          idempotency_key: readString(args, "idempotency_key", toolName),
          signal,
        });
    case "agents.set_reasoning":
      return target.agents
        .get(readString(args, "threadId", toolName, true))
        .setReasoning(readString(args, "level", toolName, true), {
          scope: readString(args, "scope", toolName) as ReasoningScope | undefined,
          all_scope: readBoolean(args, "all_scope", toolName),
          idempotency_key: readString(args, "idempotency_key", toolName),
          signal,
        });
    case "agents.config_get":
      return target.agents.get(readString(args, "threadId", toolName, true)).getConfig({
        all_scope: readBoolean(args, "all_scope", toolName),
        signal,
      });
    case "agents.config_set":
      return target.agents
        .get(readString(args, "threadId", toolName, true))
        .setConfig(
          readString(args, "config_id", toolName, true),
          readConfigValue(args, "value", toolName),
          {
            all_scope: readBoolean(args, "all_scope", toolName),
            signal,
          },
        );
    case "agents.rename":
      return target.agents
        .get(readString(args, "threadId", toolName, true))
        .rename({
          name: readString(args, "name", toolName),
          alias: readString(args, "alias", toolName),
          all_scope: readBoolean(args, "all_scope", toolName),
          idempotency_key: readString(args, "idempotency_key", toolName),
          signal,
        });
    case "agents.close":
      return target.agents.get(readString(args, "threadId", toolName, true)).close({
        all_scope: readBoolean(args, "all_scope", toolName),
        force: readBoolean(args, "force", toolName),
        graceful: readBoolean(args, "graceful", toolName),
        wait_ms: readNumber(args, "wait_ms", toolName),
        signal,
      });
    case "agents.answer_request":
      return target.agents
        .get(readString(args, "threadId", toolName, true))
        .answerRequest(
          readString(args, "requestId", toolName, true),
          "answer" in args ? (args["answer"] as Json) : undefined,
          {
            all_scope: readBoolean(args, "all_scope", toolName),
            option_id: readString(args, "option_id", toolName),
            comment: readString(args, "comment", toolName),
            digest: readString(args, "digest", toolName),
            signal,
          },
        );
    case "agents.cancel_entity":
      return target.agents
        .get(readString(args, "threadId", toolName, true))
        .cancelEntity(
          readString(args, "entityId", toolName, true),
          readString(args, "entity", toolName, true) as CancelEntityKind,
          {
            all_scope: readBoolean(args, "all_scope", toolName),
            signal,
          },
        );
    case "agents.sessions":
      return target.agents.sessions({
        harness: readString(args, "harness", toolName, true),
        cwd: readString(args, "cwd", toolName),
        cursor: readString(args, "cursor", toolName),
        surface: readString(args, "surface", toolName),
        signal,
      });
    case "agents.open_in_terminal":
      return target.agents.get(readString(args, "threadId", toolName, true)).openInTerminal({
        mode: readString(args, "mode", toolName) as HandoffMode | undefined,
        placement: readString(args, "placement", toolName) as HandoffPlacement | undefined,
        direction: readString(args, "direction", toolName) as HandoffDirection | undefined,
        workspaceId: readString(args, "workspaceId", toolName),
        tabId: readString(args, "tabId", toolName),
        paneId: readString(args, "paneId", toolName),
        machineId,
        signal,
      });
    case "agents.release_handoff":
      return target.agents.get(readString(args, "threadId", toolName, true)).releaseHandoff({
        paneId: readString(args, "paneId", toolName),
        machineId,
        signal,
      });

    // terminals.*
    case "terminals.list":
      return target.terminals.list({ signal });
    case "terminals.read":
      return target.terminals.get(readString(args, "paneId", toolName, true)).read({
        source: readString(args, "source", toolName) as ReadSource | undefined,
        format: readString(args, "format", toolName) as ReadFormat | undefined,
        lines: readNumber(args, "lines", toolName),
        signal,
      });
    case "terminals.send":
      return target.terminals
        .get(readString(args, "paneId", toolName, true))
        .send(readString(args, "text", toolName, true), {
          expect: readString(args, "expect", toolName),
          key: readString(args, "key", toolName),
          delivery: readString(args, "delivery", toolName) as TerminalDelivery | undefined,
          force: readBoolean(args, "force", toolName),
          signal,
        });
    case "terminals.keys":
      return target.terminals
        .get(readString(args, "paneId", toolName, true))
        .keys(readStringArray(args, "keys", toolName, true), { signal });
    case "terminals.interrupt":
      return target.terminals.get(readString(args, "paneId", toolName, true)).interrupt({ signal });
    case "terminals.resize":
      return target.terminals
        .get(readString(args, "paneId", toolName, true))
        .resize(readString(args, "direction", toolName, true) as PaneDirection, {
          amount: readNumber(args, "amount", toolName),
          signal,
        });
    case "terminals.rename":
      return target.terminals
        .get(readString(args, "paneId", toolName, true))
        .rename(readString(args, "label", toolName, true), { signal });
    case "terminals.close":
      return target.terminals.get(readString(args, "paneId", toolName, true)).close({ signal });

    // workspaces.*
    case "workspaces.list":
      return target.workspaces.list({ signal });
    case "workspaces.create":
      return target.workspaces.create({
        cwd: readString(args, "cwd", toolName),
        label: readString(args, "label", toolName),
        agent: readObject(args, "agent", toolName) as WorkspaceAgentLaunch | undefined,
        first_message: readString(args, "first_message", toolName),
        first_message_connection: readString(args, "first_message_connection", toolName),
        env: readObject(args, "env", toolName) as Record<string, string> | undefined,
        signal,
      });
    case "workspaces.rename":
      return target.workspaces.rename(
        readString(args, "workspaceId", toolName, true),
        readString(args, "label", toolName, true),
        { signal },
      );
    case "workspaces.close":
      return target.workspaces.close(readString(args, "workspaceId", toolName, true), {
        closeGroup: readBoolean(args, "closeGroup", toolName),
        signal,
      });
    case "workspaces.create_tab":
      return target.workspaces.createTab(readString(args, "workspaceId", toolName, true), {
        cwd: readString(args, "cwd", toolName),
        label: readString(args, "label", toolName),
        agent: readObject(args, "agent", toolName) as WorkspaceAgentLaunch | undefined,
        first_message: readString(args, "first_message", toolName),
        first_message_connection: readString(args, "first_message_connection", toolName),
        env: readObject(args, "env", toolName) as Record<string, string> | undefined,
        signal,
      });
    case "workspaces.split":
      return target.workspaces.split(
        readString(args, "paneId", toolName, true),
        readString(args, "direction", toolName, true) as SplitPaneDirection,
        { focus: readBoolean(args, "focus", toolName), signal },
      );
    case "workspaces.worktrees_list":
      return target.workspaces.worktrees.list(readString(args, "workspaceId", toolName, true), { signal });
    case "workspaces.worktrees_create":
      return target.workspaces.worktrees.create({
        workspaceId: readString(args, "workspaceId", toolName, true),
        branch: readString(args, "branch", toolName, true),
        base: readString(args, "base", toolName),
        label: readString(args, "label", toolName),
        path: readString(args, "path", toolName),
        agent: readObject(args, "agent", toolName) as WorkspaceAgentLaunch | undefined,
        signal,
      });
    case "workspaces.worktrees_remove":
      return target.workspaces.worktrees.remove(readString(args, "workspaceId", toolName, true), {
        force: readBoolean(args, "force", toolName),
        expectedCheckout: readString(args, "expectedCheckout", toolName),
        expectedGitId: readString(args, "expectedGitId", toolName),
        signal,
      });

    // files.*
    case "files.read": {
      const read = await target.files.read({
        path: readString(args, "path", toolName, true),
        paneId: readString(args, "paneId", toolName),
        download: readBoolean(args, "download", toolName),
        render: readBoolean(args, "render", toolName),
        signal,
      });
      if (isTextContentType(read.contentType)) {
        return { path: read.path, contentType: read.contentType, size: read.size, text: read.text() };
      }
      return {
        path: read.path,
        contentType: read.contentType,
        size: read.size,
        data_base64: encodeBase64(read.bytes),
      };
    }
    case "files.stat":
      return target.files.stat({
        path: readString(args, "path", toolName, true),
        paneId: readString(args, "paneId", toolName),
        signal,
      });
    case "files.diff": {
      const filePath = readString(args, "path", toolName);
      const baseOpts = {
        paneId: readString(args, "paneId", toolName),
        directory: readString(args, "directory", toolName),
        scope: readString(args, "scope", toolName) as RepoDiffScope | undefined,
        base: readString(args, "base", toolName),
        head: readString(args, "head", toolName),
        signal,
      };
      if (filePath !== undefined) {
        return target.files.diff({
          ...baseOpts,
          path: filePath,
          oldPath: readString(args, "oldPath", toolName),
          status: readString(args, "status", toolName),
          comparison: readObject(args, "comparison", toolName) as RepoBranchComparison | undefined,
          contextLines: readNumber(args, "contextLines", toolName),
        });
      }
      return target.files.diff(baseOpts);
    }
    case "files.search_conversation":
      return target.files.searchConversation({
        paneId: readString(args, "paneId", toolName, true),
        query: readString(args, "query", toolName, true),
        before: readString(args, "before", toolName),
        historyId: readString(args, "historyId", toolName),
        signal,
      });
    case "files.upload_image":
      return target.files.uploadImage({
        paneId: readString(args, "paneId", toolName, true),
        contentType: readString(args, "contentType", toolName, true),
        dataBase64: readString(args, "dataBase64", toolName, true),
        name: readString(args, "name", toolName),
        signal,
      });

    // usage.*
    case "usage.quotas":
      return target.usage.quotas({
        refresh: readBoolean(args, "refresh", toolName),
        providers: readStringArray(args, "providers", toolName) as UsageProviderId[] | undefined,
        signal,
      });
    case "usage.accounts":
      return target.usage.accounts({
        refresh: readBoolean(args, "refresh", toolName),
        providers: readStringArray(args, "providers", toolName) as UsageProviderId[] | undefined,
        signal,
      });

    default:
      throw new OvisError({
        kind: "internal",
        code: "unhandled_tool",
        message: `Tool "${toolName}" is registered in OVIS_SDK_SURFACE but has no dispatcher handler.`,
      });
  }
}
