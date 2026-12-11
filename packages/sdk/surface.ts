import type { Json, JsonObject } from "../fap-link/link.ts";
import type { PaneDirection, SplitPaneDirection } from "../protocol/pane-layout.ts";
import type { RepoBranchComparison, RepoDiffScope } from "../protocol/repo-diff.ts";
import type { ReadFormat, ReadSource } from "../protocol/runtime-api.ts";
import type { UsageProviderId } from "../protocol/usage.ts";
import type { AgentsApi, HandoffDirection, HandoffMode, HandoffPlacement } from "./agents.ts";
import { OvisError, assertKnownKeys } from "./errors.ts";
import { type FilesApi, encodeBase64 } from "./files.ts";
import type { MachineClient, MachinesApi } from "./machine-client.ts";
import type { TerminalDelivery, TerminalsApi } from "./terminals.ts";
import type { UsageApi } from "./usage.ts";
import type { WorkspaceAgentLaunch, WorkspacesApi } from "./workspaces.ts";

export type SurfaceCategory = "machines" | "agents" | "terminals" | "workspaces" | "files" | "usage";
export type SurfaceAccess = "read" | "write";

export interface JsonSchemaObject {
  readonly type: "object";
  readonly properties: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  readonly required?: readonly string[];
  readonly additionalProperties: false;
}

export interface OvisSurfaceEntry {
  readonly name: string;
  readonly category: SurfaceCategory;
  readonly access: SurfaceAccess;
  readonly description: string;
  readonly inputSchema: JsonSchemaObject;
}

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

const MACHINE_ID_PROP = {
  machineId: { type: "string", description: "Target machine id (defaults to local)." },
} as const;

const AGENT_LAUNCH_SCHEMA = {
  type: "object",
  properties: {
    kind: { type: "string" },
    name: { type: "string" },
    args: { type: "array", items: { type: "string" } },
  },
  required: ["kind"],
  additionalProperties: false,
} as const;

/**
 * Single declarative registry of Ovis SDK operations exposed to `ovis sdk` and `ovis mcp`.
 * Every entry defines its access class (`read` vs `write`), description, and strict JSON Schema.
 */
export const OVIS_SDK_SURFACE: readonly OvisSurfaceEntry[] = [
  // machines.*
  {
    name: "machines.list",
    category: "machines",
    access: "read",
    description: "List machines known to the Ovis host.",
    inputSchema: {
      type: "object",
      properties: {
        verifySourceBoot: { type: "string", description: "Optional machine id whose live boot id should be verified." },
        compact: { type: "boolean", description: "Request compact agent fields in the machine roster." },
      },
      additionalProperties: false,
    },
  },

  // agents.*
  {
    name: "agents.harnesses",
    category: "agents",
    access: "read",
    description: "List available FAP agent harnesses.",
    inputSchema: {
      type: "object",
      properties: { ...MACHINE_ID_PROP },
      additionalProperties: false,
    },
  },
  {
    name: "agents.models",
    category: "agents",
    access: "read",
    description: "List available models across FAP agent harnesses.",
    inputSchema: {
      type: "object",
      properties: {
        ...MACHINE_ID_PROP,
        harness: { type: "string", description: "Optional harness filter." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "agents.list",
    category: "agents",
    access: "read",
    description: "List FAP agent threads.",
    inputSchema: {
      type: "object",
      properties: {
        ...MACHINE_ID_PROP,
        cwd: { type: "string" },
        harness: { type: "string" },
        all: { type: "boolean" },
        limit: { type: "integer", minimum: 1 },
        cursor: { type: "string" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "agents.create",
    category: "agents",
    access: "write",
    description: "Create a new FAP agent thread.",
    inputSchema: {
      type: "object",
      properties: {
        ...MACHINE_ID_PROP,
        harness: { type: "string" },
        cwd: { type: "string" },
        model: { type: "string" },
        reasoning: { type: "string" },
        name: { type: "string" },
        prompt: { type: "string" },
        preset: { type: "string" },
        config: { type: "object" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "agents.read",
    category: "agents",
    access: "read",
    description: "Read a FAP agent thread's state and history.",
    inputSchema: {
      type: "object",
      properties: {
        ...MACHINE_ID_PROP,
        threadId: { type: "string" },
        from_seq: { type: "integer", minimum: 0 },
        limit: { type: "integer", minimum: 1 },
        tail: { type: "integer", minimum: 1 },
        turns: { type: "integer", minimum: 1 },
      },
      required: ["threadId"],
      additionalProperties: false,
    },
  },
  {
    name: "agents.send",
    category: "agents",
    access: "write",
    description: "Send a prompt or message to a FAP agent thread.",
    inputSchema: {
      type: "object",
      properties: {
        ...MACHINE_ID_PROP,
        threadId: { type: "string" },
        message: { type: "string" },
        model: { type: "string" },
        reasoning: { type: "string" },
        steer: { type: "boolean" },
        idempotency_key: { type: "string" },
        expected_turn: { type: "string" },
      },
      required: ["threadId", "message"],
      additionalProperties: false,
    },
  },
  {
    name: "agents.interrupt",
    category: "agents",
    access: "write",
    description: "Interrupt the active turn on a FAP agent thread.",
    inputSchema: {
      type: "object",
      properties: {
        ...MACHINE_ID_PROP,
        threadId: { type: "string" },
        paneId: { type: "string" },
      },
      required: ["threadId"],
      additionalProperties: false,
    },
  },
  {
    name: "agents.retract",
    category: "agents",
    access: "write",
    description: "Retract a pending or last turn on a FAP agent thread.",
    inputSchema: {
      type: "object",
      properties: {
        ...MACHINE_ID_PROP,
        threadId: { type: "string" },
        turn_id: { type: "string" },
      },
      required: ["threadId"],
      additionalProperties: false,
    },
  },
  {
    name: "agents.set_model",
    category: "agents",
    access: "write",
    description: "Set the model (and optional reasoning level) for a FAP agent thread.",
    inputSchema: {
      type: "object",
      properties: {
        ...MACHINE_ID_PROP,
        threadId: { type: "string" },
        model: { type: "string" },
        reasoning: { type: "string" },
      },
      required: ["threadId", "model"],
      additionalProperties: false,
    },
  },
  {
    name: "agents.set_reasoning",
    category: "agents",
    access: "write",
    description: "Set the reasoning effort level for a FAP agent thread.",
    inputSchema: {
      type: "object",
      properties: {
        ...MACHINE_ID_PROP,
        threadId: { type: "string" },
        reasoning: { type: "string" },
      },
      required: ["threadId", "reasoning"],
      additionalProperties: false,
    },
  },
  {
    name: "agents.config_get",
    category: "agents",
    access: "read",
    description: "Get configuration for a FAP agent thread.",
    inputSchema: {
      type: "object",
      properties: {
        ...MACHINE_ID_PROP,
        threadId: { type: "string" },
        paneId: { type: "string" },
      },
      required: ["threadId"],
      additionalProperties: false,
    },
  },
  {
    name: "agents.config_set",
    category: "agents",
    access: "write",
    description: "Update configuration for a FAP agent thread.",
    inputSchema: {
      type: "object",
      properties: {
        ...MACHINE_ID_PROP,
        threadId: { type: "string" },
        config: { type: "object" },
      },
      required: ["threadId", "config"],
      additionalProperties: false,
    },
  },
  {
    name: "agents.rename",
    category: "agents",
    access: "write",
    description: "Rename a FAP agent thread.",
    inputSchema: {
      type: "object",
      properties: {
        ...MACHINE_ID_PROP,
        threadId: { type: "string" },
        name: { type: "string" },
      },
      required: ["threadId", "name"],
      additionalProperties: false,
    },
  },
  {
    name: "agents.close",
    category: "agents",
    access: "write",
    description: "Close a FAP agent thread.",
    inputSchema: {
      type: "object",
      properties: {
        ...MACHINE_ID_PROP,
        threadId: { type: "string" },
        paneId: { type: "string" },
      },
      required: ["threadId"],
      additionalProperties: false,
    },
  },
  {
    name: "agents.answer_request",
    category: "agents",
    access: "write",
    description: "Answer a pending approval or question request on a FAP agent thread.",
    inputSchema: {
      type: "object",
      properties: {
        ...MACHINE_ID_PROP,
        threadId: { type: "string" },
        requestId: { type: "string" },
        answer: {},
      },
      required: ["threadId", "requestId", "answer"],
      additionalProperties: false,
    },
  },
  {
    name: "agents.cancel_entity",
    category: "agents",
    access: "write",
    description: "Cancel a running entity (tool call, terminal, or subagent) on a FAP agent thread.",
    inputSchema: {
      type: "object",
      properties: {
        ...MACHINE_ID_PROP,
        threadId: { type: "string" },
        entityId: { type: "string" },
        entity_kind: { type: "string" },
      },
      required: ["threadId", "entityId"],
      additionalProperties: false,
    },
  },
  {
    name: "agents.sessions",
    category: "agents",
    access: "read",
    description: "List recorded FAP agent sessions.",
    inputSchema: {
      type: "object",
      properties: {
        ...MACHINE_ID_PROP,
        cwd: { type: "string" },
        harness: { type: "string" },
        limit: { type: "integer", minimum: 1 },
        cursor: { type: "string" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "agents.open_in_terminal",
    category: "agents",
    access: "write",
    description: "Hand off a FAP agent thread into a terminal pane.",
    inputSchema: {
      type: "object",
      properties: {
        ...MACHINE_ID_PROP,
        threadId: { type: "string" },
        mode: { type: "string", enum: ["auto", "co-attach", "fork", "takeover"] },
        placement: { type: "string", enum: ["new-workspace", "new-tab", "split"] },
        direction: { type: "string", enum: ["right", "down"] },
        workspaceId: { type: "string" },
        tabId: { type: "string" },
        paneId: { type: "string" },
      },
      required: ["threadId"],
      additionalProperties: false,
    },
  },
  {
    name: "agents.release_handoff",
    category: "agents",
    access: "write",
    description: "Release a terminal handoff for a FAP agent thread.",
    inputSchema: {
      type: "object",
      properties: {
        ...MACHINE_ID_PROP,
        threadId: { type: "string" },
        paneId: { type: "string" },
      },
      required: ["threadId"],
      additionalProperties: false,
    },
  },

  // terminals.*
  {
    name: "terminals.list",
    category: "terminals",
    access: "read",
    description: "List terminal panes in the current session.",
    inputSchema: {
      type: "object",
      properties: { ...MACHINE_ID_PROP },
      additionalProperties: false,
    },
  },
  {
    name: "terminals.read",
    category: "terminals",
    access: "read",
    description: "Read visible screen or scrollback output from a terminal pane.",
    inputSchema: {
      type: "object",
      properties: {
        ...MACHINE_ID_PROP,
        paneId: { type: "string" },
        source: { type: "string", enum: ["visible", "recent", "recent_unwrapped", "detection"] },
        format: { type: "string", enum: ["text", "ansi"] },
        lines: { type: "integer", minimum: 0 },
      },
      required: ["paneId"],
      additionalProperties: false,
    },
  },
  {
    name: "terminals.send",
    category: "terminals",
    access: "write",
    description: "Send text (and optional trailing key) to a terminal pane with optional screen expectation guard.",
    inputSchema: {
      type: "object",
      properties: {
        ...MACHINE_ID_PROP,
        paneId: { type: "string" },
        text: { type: "string" },
        expect: { type: "string" },
        key: { type: "string" },
        delivery: { type: "string", enum: ["immediate", "queue", "hold"] },
        force: { type: "boolean" },
      },
      required: ["paneId", "text"],
      additionalProperties: false,
    },
  },
  {
    name: "terminals.keys",
    category: "terminals",
    access: "write",
    description: "Send named keys (such as enter, esc, ctrl+c) to a terminal pane.",
    inputSchema: {
      type: "object",
      properties: {
        ...MACHINE_ID_PROP,
        paneId: { type: "string" },
        keys: { type: "array", items: { type: "string" } },
      },
      required: ["paneId", "keys"],
      additionalProperties: false,
    },
  },
  {
    name: "terminals.interrupt",
    category: "terminals",
    access: "write",
    description: "Send Ctrl+C to interrupt the foreground process in a terminal pane.",
    inputSchema: {
      type: "object",
      properties: {
        ...MACHINE_ID_PROP,
        paneId: { type: "string" },
      },
      required: ["paneId"],
      additionalProperties: false,
    },
  },
  {
    name: "terminals.resize",
    category: "terminals",
    access: "write",
    description: "Resize a terminal pane border in a given direction.",
    inputSchema: {
      type: "object",
      properties: {
        ...MACHINE_ID_PROP,
        paneId: { type: "string" },
        direction: { type: "string", enum: ["left", "right", "up", "down"] },
        amount: { type: "number", exclusiveMinimum: 0, maximum: 0.5 },
      },
      required: ["paneId", "direction"],
      additionalProperties: false,
    },
  },
  {
    name: "terminals.rename",
    category: "terminals",
    access: "write",
    description: "Rename a terminal pane.",
    inputSchema: {
      type: "object",
      properties: {
        ...MACHINE_ID_PROP,
        paneId: { type: "string" },
        label: { type: "string" },
      },
      required: ["paneId", "label"],
      additionalProperties: false,
    },
  },
  {
    name: "terminals.close",
    category: "terminals",
    access: "write",
    description: "Close a terminal pane.",
    inputSchema: {
      type: "object",
      properties: {
        ...MACHINE_ID_PROP,
        paneId: { type: "string" },
      },
      required: ["paneId"],
      additionalProperties: false,
    },
  },

  // workspaces.*
  {
    name: "workspaces.list",
    category: "workspaces",
    access: "read",
    description: "List workspaces in the current session.",
    inputSchema: {
      type: "object",
      properties: { ...MACHINE_ID_PROP },
      additionalProperties: false,
    },
  },
  {
    name: "workspaces.create",
    category: "workspaces",
    access: "write",
    description: "Create a new workspace (optionally launching an agent).",
    inputSchema: {
      type: "object",
      properties: {
        ...MACHINE_ID_PROP,
        cwd: { type: "string" },
        label: { type: "string" },
        agent: AGENT_LAUNCH_SCHEMA,
        first_message: { type: "string" },
        first_message_connection: { type: "string" },
        env: { type: "object", additionalProperties: { type: "string" } },
      },
      additionalProperties: false,
    },
  },
  {
    name: "workspaces.rename",
    category: "workspaces",
    access: "write",
    description: "Rename a workspace.",
    inputSchema: {
      type: "object",
      properties: {
        ...MACHINE_ID_PROP,
        workspaceId: { type: "string" },
        label: { type: "string" },
      },
      required: ["workspaceId", "label"],
      additionalProperties: false,
    },
  },
  {
    name: "workspaces.close",
    category: "workspaces",
    access: "write",
    description: "Close a workspace.",
    inputSchema: {
      type: "object",
      properties: {
        ...MACHINE_ID_PROP,
        workspaceId: { type: "string" },
        closeGroup: { type: "boolean" },
      },
      required: ["workspaceId"],
      additionalProperties: false,
    },
  },
  {
    name: "workspaces.create_tab",
    category: "workspaces",
    access: "write",
    description: "Create a new tab inside an existing workspace.",
    inputSchema: {
      type: "object",
      properties: {
        ...MACHINE_ID_PROP,
        workspaceId: { type: "string" },
        cwd: { type: "string" },
        label: { type: "string" },
        agent: AGENT_LAUNCH_SCHEMA,
        first_message: { type: "string" },
        first_message_connection: { type: "string" },
        env: { type: "object", additionalProperties: { type: "string" } },
      },
      required: ["workspaceId"],
      additionalProperties: false,
    },
  },
  {
    name: "workspaces.split",
    category: "workspaces",
    access: "write",
    description: "Split a pane right or down.",
    inputSchema: {
      type: "object",
      properties: {
        ...MACHINE_ID_PROP,
        paneId: { type: "string" },
        direction: { type: "string", enum: ["right", "down"] },
        focus: { type: "boolean" },
      },
      required: ["paneId", "direction"],
      additionalProperties: false,
    },
  },
  {
    name: "workspaces.worktrees_list",
    category: "workspaces",
    access: "read",
    description: "List git worktrees for a workspace's repository.",
    inputSchema: {
      type: "object",
      properties: {
        ...MACHINE_ID_PROP,
        workspaceId: { type: "string" },
      },
      required: ["workspaceId"],
      additionalProperties: false,
    },
  },
  {
    name: "workspaces.worktrees_create",
    category: "workspaces",
    access: "write",
    description: "Create and open a new git worktree workspace.",
    inputSchema: {
      type: "object",
      properties: {
        ...MACHINE_ID_PROP,
        workspaceId: { type: "string" },
        branch: { type: "string" },
        base: { type: "string" },
        label: { type: "string" },
        path: { type: "string" },
        agent: AGENT_LAUNCH_SCHEMA,
      },
      required: ["workspaceId", "branch"],
      additionalProperties: false,
    },
  },
  {
    name: "workspaces.worktrees_remove",
    category: "workspaces",
    access: "write",
    description: "Remove a git worktree checkout.",
    inputSchema: {
      type: "object",
      properties: {
        ...MACHINE_ID_PROP,
        workspaceId: { type: "string" },
        force: { type: "boolean" },
        expectedCheckout: { type: "string" },
        expectedGitId: { type: "string" },
      },
      required: ["workspaceId"],
      additionalProperties: false,
    },
  },

  // files.*
  {
    name: "files.read",
    category: "files",
    access: "read",
    description: "Read a file from the host (returning UTF-8 text or base64 for binary content).",
    inputSchema: {
      type: "object",
      properties: {
        ...MACHINE_ID_PROP,
        path: { type: "string" },
        paneId: { type: "string" },
        download: { type: "boolean" },
        render: { type: "boolean" },
      },
      required: ["path"],
      additionalProperties: false,
    },
  },
  {
    name: "files.stat",
    category: "files",
    access: "read",
    description: "Read file metadata (size, MIME type, modified timestamp, and kind).",
    inputSchema: {
      type: "object",
      properties: {
        ...MACHINE_ID_PROP,
        path: { type: "string" },
        paneId: { type: "string" },
      },
      required: ["path"],
      additionalProperties: false,
    },
  },
  {
    name: "files.diff",
    category: "files",
    access: "read",
    description: "List changed repository files or read a single file's git diff patch.",
    inputSchema: {
      type: "object",
      properties: {
        ...MACHINE_ID_PROP,
        paneId: { type: "string" },
        directory: { type: "string" },
        scope: { type: "string", enum: ["workspace", "staged", "commit", "branch"] },
        base: { type: "string" },
        head: { type: "string" },
        path: { type: "string" },
        oldPath: { type: "string" },
        status: { type: "string" },
        comparison: {
          type: "object",
          properties: {
            repository_root: { type: "string" },
            head_oid: { type: "string" },
            base_oid: { type: "string" },
            merge_base_oid: { type: "string" },
          },
          required: ["repository_root", "head_oid", "base_oid", "merge_base_oid"],
          additionalProperties: false,
        },
        contextLines: { type: "integer", minimum: 0 },
      },
      additionalProperties: false,
    },
  },
  {
    name: "files.search_conversation",
    category: "files",
    access: "read",
    description: "Search a pane's agent conversation history.",
    inputSchema: {
      type: "object",
      properties: {
        ...MACHINE_ID_PROP,
        paneId: { type: "string" },
        query: { type: "string" },
        before: { type: "string" },
        historyId: { type: "string" },
      },
      required: ["paneId", "query"],
      additionalProperties: false,
    },
  },
  {
    name: "files.upload_image",
    category: "files",
    access: "write",
    description: "Upload a base64-encoded image for a pane.",
    inputSchema: {
      type: "object",
      properties: {
        ...MACHINE_ID_PROP,
        paneId: { type: "string" },
        contentType: { type: "string" },
        dataBase64: { type: "string" },
        name: { type: "string" },
      },
      required: ["paneId", "contentType", "dataBase64"],
      additionalProperties: false,
    },
  },

  // usage.*
  {
    name: "usage.quotas",
    category: "usage",
    access: "read",
    description: "Read Ovis subscription quota windows and status across signed-in providers.",
    inputSchema: {
      type: "object",
      properties: {
        ...MACHINE_ID_PROP,
        refresh: { type: "boolean" },
        providers: { type: "array", items: { type: "string" } },
      },
      additionalProperties: false,
    },
  },
  {
    name: "usage.accounts",
    category: "usage",
    access: "read",
    description: "List active and removed subscription accounts tracked by Ovis.",
    inputSchema: {
      type: "object",
      properties: {
        ...MACHINE_ID_PROP,
        refresh: { type: "boolean" },
        providers: { type: "array", items: { type: "string" } },
      },
      additionalProperties: false,
    },
  },
];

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
      return target.agents.harnesses({ signal });
    case "agents.models":
      return target.agents.models({ harness: readString(args, "harness", toolName), signal });
    case "agents.list":
      return target.agents.list({
        cwd: readString(args, "cwd", toolName),
        harness: readString(args, "harness", toolName),
        all: readBoolean(args, "all", toolName),
        limit: readNumber(args, "limit", toolName),
        cursor: readString(args, "cursor", toolName),
        signal,
      });
    case "agents.create": {
      const created = await target.agents.create({
        harness: readString(args, "harness", toolName),
        cwd: readString(args, "cwd", toolName),
        model: readString(args, "model", toolName),
        reasoning: readString(args, "reasoning", toolName),
        name: readString(args, "name", toolName),
        prompt: readString(args, "prompt", toolName),
        preset: readString(args, "preset", toolName),
        config: readObject(args, "config", toolName) as JsonObject | undefined,
        signal,
      });
      return { threadId: created.thread.id, result: created.result };
    }
    case "agents.read":
      return target.agents.get(readString(args, "threadId", toolName, true)).read({
        from_seq: readNumber(args, "from_seq", toolName),
        limit: readNumber(args, "limit", toolName),
        tail: readNumber(args, "tail", toolName),
        turns: readNumber(args, "turns", toolName),
        signal,
      });
    case "agents.send":
      return target.agents.get(readString(args, "threadId", toolName, true)).send({
        message: readString(args, "message", toolName, true),
        model: readString(args, "model", toolName),
        reasoning: readString(args, "reasoning", toolName),
        steer: readBoolean(args, "steer", toolName),
        idempotency_key: readString(args, "idempotency_key", toolName),
        expected_turn: readString(args, "expected_turn", toolName),
        signal,
      });
    case "agents.interrupt":
      return target.agents.get(readString(args, "threadId", toolName, true)).interrupt({ signal });
    case "agents.retract":
      return target.agents.get(readString(args, "threadId", toolName, true)).retract({
        turn_id: readString(args, "turn_id", toolName),
        signal,
      });
    case "agents.set_model":
      return target.agents
        .get(readString(args, "threadId", toolName, true))
        .setModel(readString(args, "model", toolName, true), {
          reasoning: readString(args, "reasoning", toolName),
          signal,
        });
    case "agents.set_reasoning":
      return target.agents
        .get(readString(args, "threadId", toolName, true))
        .setReasoning(readString(args, "reasoning", toolName, true), { signal });
    case "agents.config_get":
      return target.agents.get(readString(args, "threadId", toolName, true)).getConfig({ signal });
    case "agents.config_set":
      return target.agents
        .get(readString(args, "threadId", toolName, true))
        .setConfig(readObject(args, "config", toolName, true) as JsonObject, { signal });
    case "agents.rename":
      return target.agents
        .get(readString(args, "threadId", toolName, true))
        .rename(readString(args, "name", toolName, true), { signal });
    case "agents.close":
      return target.agents.get(readString(args, "threadId", toolName, true)).close({ signal });
    case "agents.answer_request": {
      if (!("answer" in args)) {
        throw new OvisError({
          kind: "usage",
          code: "missing_argument",
          message: `${toolName} requires "answer".`,
        });
      }
      return target.agents
        .get(readString(args, "threadId", toolName, true))
        .answerRequest(readString(args, "requestId", toolName, true), args["answer"] as Json, { signal });
    }
    case "agents.cancel_entity":
      return target.agents
        .get(readString(args, "threadId", toolName, true))
        .cancelEntity(readString(args, "entityId", toolName, true), {
          entity_kind: readString(args, "entity_kind", toolName),
          signal,
        });
    case "agents.sessions":
      return target.agents.sessions({
        cwd: readString(args, "cwd", toolName),
        harness: readString(args, "harness", toolName),
        limit: readNumber(args, "limit", toolName),
        cursor: readString(args, "cursor", toolName),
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
