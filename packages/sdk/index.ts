import { type AgentsApi, createAgentsApi } from "./agents.ts";
import { OvisError, assertKnownKeys } from "./errors.ts";
import { type OvisEventStream, type OvisEventsOptions, openOvisEvents } from "./events.ts";
import { type FapLink, createFapLink } from "./fap-client.ts";
import { type FilesApi, createFilesApi } from "./files.ts";
import { type MachineClient, type MachinesApi, createMachinesApi } from "./machine-client.ts";
import { type TerminalsApi, createTerminalsApi } from "./terminals.ts";
import { type HttpTransportOptions, type OvisTransport, createHttpTransport } from "./transport.ts";
import { type UsageApi, createUsageApi } from "./usage.ts";
import { type WorkspacesApi, createWorkspacesApi } from "./workspaces.ts";

export interface OvisClientTransportOptions {
  readonly transport: OvisTransport;
}

export type OvisClientOptions = OvisClientTransportOptions | HttpTransportOptions;

export interface OvisClient extends AsyncDisposable {
  readonly transport: OvisTransport;
  readonly machines: MachinesApi;
  machine(id: string): MachineClient;
  readonly agents: AgentsApi;
  readonly terminals: TerminalsApi;
  readonly workspaces: WorkspacesApi;
  readonly files: FilesApi;
  readonly usage: UsageApi;
  events(options?: OvisEventsOptions): OvisEventStream;
  fapLink(machineId?: string): FapLink;
  close(): Promise<void>;
}

const TRANSPORT_OPTION_KEYS = ["transport"] as const;

function normalizeMachineKey(machineId?: string): string {
  return machineId === undefined || machineId === "" || machineId === "local" ? "local" : machineId;
}

/**
 * Creates a portable `@ovis/sdk` client targeting an Ovis host over HTTP/WebSocket or a custom `OvisTransport`.
 * Manages reusable FAP links per machine target and tears down all active links and event streams on `close()` / `await using`.
 */
export function createOvisClient(options: OvisClientOptions): OvisClient {
  if (typeof options !== "object" || options === null) {
    throw new OvisError({
      kind: "usage",
      code: "invalid_options",
      message: "createOvisClient requires an options object with either transport or url.",
    });
  }

  let transport: OvisTransport;
  if ("transport" in options) {
    assertKnownKeys(options as unknown as Record<string, unknown>, TRANSPORT_OPTION_KEYS, "createOvisClient");
    transport = options.transport;
  } else {
    transport = createHttpTransport(options);
  }

  const links = new Map<string, FapLink>();
  const activeStreams = new Set<OvisEventStream>();
  let closed = false;

  const getFapLink = (machineId?: string): FapLink => {
    const key = normalizeMachineKey(machineId);
    const existing = links.get(key);
    if (existing !== undefined) return existing;
    const link = createFapLink(
      (path) => transport.openSocket(path),
      key === "local" ? undefined : { machineId: key },
    );
    if (closed) {
      void link.close();
      return link;
    }
    links.set(key, link);
    void link.ended.then(() => {
      if (links.get(key) === link) links.delete(key);
    });
    return link;
  };

  const closeFapLink = async (machineId?: string): Promise<void> => {
    const key = normalizeMachineKey(machineId);
    const existing = links.get(key);
    if (existing !== undefined) {
      links.delete(key);
      await existing.close();
    }
  };

  const trackEventStream = (stream: OvisEventStream): OvisEventStream => {
    if (closed) {
      void stream.close();
      return stream;
    }
    activeStreams.add(stream);
    const wrappedClose = async (): Promise<void> => {
      activeStreams.delete(wrapped);
      await stream.close();
    };
    const wrapped: OvisEventStream = {
      close: wrappedClose,
      [Symbol.asyncDispose]: wrappedClose,
      [Symbol.asyncIterator](): AsyncIterator<import("./events.ts").OvisEvent> {
        const inner = stream[Symbol.asyncIterator]();
        return {
          next: async () => {
            const step = await inner.next();
            if (step.done) activeStreams.delete(wrapped);
            return step;
          },
          return: async () => {
            activeStreams.delete(wrapped);
            return (await inner.return?.()) ?? { done: true, value: undefined };
          },
        };
      },
    };
    return wrapped;
  };

  const machines = createMachinesApi({
    transport,
    getFapLink,
    closeFapLink,
    trackEventStream,
  });
  const agents = createAgentsApi(transport, () => getFapLink());
  const terminals = createTerminalsApi(transport);
  const workspaces = createWorkspacesApi(transport);
  const files = createFilesApi(transport);
  const usage = createUsageApi(transport);

  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    const linksToClose = [...links.values()];
    links.clear();
    const streamsToClose = [...activeStreams];
    activeStreams.clear();
    await Promise.allSettled([
      ...linksToClose.map((link) => link.close()),
      ...streamsToClose.map((stream) => stream.close()),
    ]);
  };

  return {
    transport,
    machines,
    machine: (id: string) => machines.get(id),
    agents,
    terminals,
    workspaces,
    files,
    usage,
    events: (eventOptions?: OvisEventsOptions) => trackEventStream(openOvisEvents(transport, undefined, eventOptions)),
    fapLink: (machineId?: string) => getFapLink(machineId),
    close,
    [Symbol.asyncDispose]: close,
  };
}

// Re-export errors
export {
  OvisError,
  assertKnownKeys,
  fromFapError,
  fromHttpError,
  isOvisError,
  toOvisError,
  type OvisErrorKind,
  type OvisErrorOptions,
  type SerializedOvisError,
} from "./errors.ts";

// Re-export transport
export {
  createHttpTransport,
  fapSocketPath,
  machinePath,
  requestJson,
  sendJson,
  transportFetch,
  wsEventsPath,
  type HttpTransportOptions,
  type OvisEventSourceConstructor,
  type OvisEventSourceLike,
  type OvisSocketCloseEvent,
  type OvisSocketMessageEvent,
  type OvisTransport,
  type OvisWebSocketConstructor,
  type OvisWebSocketLike,
} from "./transport.ts";

// Re-export FAP client & support
export {
  FAP_WIRE,
  LinkUnavailableError,
  StreamEndedError,
  createFapLink,
  createFapSupport,
  type CreateFapLinkOptions,
  type FapLink,
  type FapSupport,
  type LinkUnavailable,
} from "./fap-client.ts";

// Re-export domain APIs & types
export {
  createAgentsApi,
  type AgentsApi,
  type CancelEntityKind,
  type CreateThreadOptions,
  type FapCallOptions,
  type HandoffDirection,
  type HandoffMode,
  type HandoffPlacement,
  type HandoffTerminalResult,
  type ListHarnessesOptions,
  type ListModelsOptions,
  type ListThreadsOptions,
  type OpenInTerminalOptions,
  type PermissionPreset,
  type ReasoningLevel,
  type ReasoningScope,
  type ReleaseHandoffOptions,
  type ReleaseHandoffResult,
  type SessionsOptions,
  type ThreadAnswerRequestOptions,
  type ThreadCloseOptions,
  type ThreadConfigValue,
  type ThreadHandle,
  type ThreadInterruptOptions,
  type ThreadReadOptions,
  type ThreadReadView,
  type ThreadRenameOptions,
  type ThreadRetractOptions,
  type ThreadScopeOptions,
  type ThreadSendDelivery,
  type ThreadSendOptions,
  type ThreadSetModelOptions,
  type ThreadSetReasoningOptions,
  type ThreadState,
  type ThreadSubscribeOptions,
} from "./agents.ts";

export {
  createTerminalsApi,
  type TerminalDelivery,
  type TerminalHandle,
  type TerminalReadOptions,
  type TerminalResizeOptions,
  type TerminalSendOptions,
  type TerminalSendResult,
  type TerminalsApi,
} from "./terminals.ts";

export {
  createWorkspacesApi,
  type CloseWorkspaceOptions,
  type CreateTabOptions,
  type CreateWorkspaceOptions,
  type CreateWorktreeOptions,
  type RemoveWorktreeOptions,
  type SplitPaneOptions,
  type WorkspaceAgentLaunch,
  type WorkspacesApi,
  type WorktreesApi,
} from "./workspaces.ts";

export {
  createFilesApi,
  encodeBase64,
  type FileDiffListOptions,
  type FileDiffOptions,
  type FileDiffPatchOptions,
  type FileReadOptions,
  type FileReadResult,
  type FileStatOptions,
  type FilesApi,
  type SearchConversationOptions,
  type UploadImageOptions,
  type UploadImageResult,
} from "./files.ts";

export {
  createUsageApi,
  type UsageAccountSummary,
  type UsageAccountsReport,
  type UsageApi,
  type UsageQuotasOptions,
} from "./usage.ts";

export {
  createMachineClient,
  createMachinesApi,
  type FanoutFulfilled,
  type FanoutOptions,
  type FanoutRejected,
  type FanoutResult,
  type FanoutSkipped,
  type ListMachinesOptions,
  type MachineClient,
  type MachinesApi,
} from "./machine-client.ts";

export {
  openOvisEvents,
  type OvisEvent,
  type OvisEventStream,
  type OvisEventsOptions,
} from "./events.ts";

export {
  OVIS_SDK_SURFACE,
  getSurfaceEntry,
  invokeSurface,
  listSurfaceEntries,
  type InvokeSurfaceOptions,
  type JsonSchemaObject,
  type OvisSurfaceClient,
  type OvisSurfaceEntry,
  type SurfaceAccess,
  type SurfaceCategory,
} from "./surface.ts";

// Re-export key FAP & protocol types for convenience
export type {
  AccessCeiling,
  Cursor,
  Delivered,
  EntityLine,
  ErrorCode as FapErrorCode,
  EventVocabulary,
  FapError,
  Hello as FapHello,
  Json,
  JsonObject,
  Link,
  PresetCeiling,
  Result as FapResult,
  StopSignal,
  SubscribeParams,
  ThreadEvent,
  UsageLine,
} from "../fap-link/link.ts";
export type { FapSocketPath, SocketHello } from "../fap-link/socket.ts";
export type { ConversationSearchResponse } from "../protocol/conversation-search.ts";
export type { FileInfo } from "../protocol/files.ts";
export type { Machine, MachineRoster } from "../protocol/machines.ts";
export type { PaneDirection, PaneResized, PaneSplit, SplitPaneDirection } from "../protocol/pane-layout.ts";
export type { HerdrPane, HerdrWorkspace, SessionSnapshot } from "../protocol/protocol.ts";
export type { RepoDiffFileList, RepoDiffFilePatch, RepoDiffScope } from "../protocol/repo-diff.ts";
export type { PaneReadResult, ReadFormat, ReadSource } from "../protocol/runtime-api.ts";
export type { ServerMessage } from "../protocol/socket-frames.ts";
export type { ProviderUsage, UsageProviderId, UsageReport } from "../protocol/usage.ts";
export type {
  TabCreated,
  WorkspaceCreated,
  WorktreeListing,
  WorktreeOpened,
  WorktreeRemoved,
} from "../protocol/workspace-lifecycle.ts";
