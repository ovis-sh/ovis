import type { FapSocketPath } from "../../../../../packages/fap-link/socket.ts";
import {
  FAP_WIRE,
  LinkUnavailableError,
  OvisError,
  StreamEndedError,
  createAgentsApi,
  createFapLink,
  createOvisClient,
  fapSocketPath,
  isOvisError,
  type AgentsApi,
  type CreateFapLinkOptions,
  type FapLink,
  type HandoffMode,
  type HandoffPlacement,
  type HandoffTerminalResult,
  type LinkUnavailable,
  type OpenInTerminalOptions,
  type OvisClient,
  type OvisTransport,
  type ReleaseHandoffOptions,
  type ReleaseHandoffResult,
  type ThreadHandle,
} from "../../../../../packages/sdk/index.ts";
import { getTransport, type Transport, type WebSocketLike } from "../transport.ts";

/** This app's version of the /ws/fap subset; a host that answers a higher one asks for an app update. */
export const WIRE = FAP_WIRE;

export {
  LinkUnavailableError,
  OvisError,
  StreamEndedError,
  createAgentsApi,
  createFapLink,
  createOvisClient,
  fapSocketPath,
  isOvisError,
};

export type {
  AgentsApi,
  CreateFapLinkOptions,
  FapLink,
  FapSocketPath,
  HandoffMode,
  HandoffPlacement,
  HandoffTerminalResult,
  LinkUnavailable,
  OpenInTerminalOptions,
  OvisClient,
  OvisTransport,
  ReleaseHandoffOptions,
  ReleaseHandoffResult,
  ThreadHandle,
};

/**
 * The agent link over one /ws/fap socket (or `/ws/fap?machine_id=<id>` when `options.machineId` is set),
 * opened by `open` (the page's transport, so it rides the relay when the page does). Delegates to `@ovis/sdk`'s
 * `createFapLink`, implementing the `packages/fap-link` contract with 64/32 stream credit flow control and V2
 * vocabulary preference.
 */
export function socketLink(
  open: (path: FapSocketPath) => WebSocketLike,
  options?: CreateFapLinkOptions,
): FapLink {
  return createFapLink(open, options);
}

/**
 * Adapts the browser page's `Transport` (native or relay) into `@ovis/sdk`'s portable `OvisTransport`.
 */
export function createWebOvisTransport(transport: Transport = getTransport()): OvisTransport {
  return {
    fetch: (path, init) => transport.fetch(path, init),
    openSocket: (path) => transport.openSocket(path),
    openEventSource: (path) => transport.openEventSource(path),
  };
}

/**
 * Creates a portable `@ovis/sdk` `OvisClient` backed by the browser page's active `Transport`.
 */
export function createWebOvisClient(transport: Transport = getTransport()): OvisClient {
  return createOvisClient({ transport: createWebOvisTransport(transport) });
}
