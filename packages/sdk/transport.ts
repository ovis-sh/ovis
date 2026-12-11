import type { FapSocketPath } from "../fap-link/socket.ts";
import { OvisError, assertKnownKeys, fromHttpError } from "./errors.ts";

/** Bivariant event handler compatible with DOM WebSocket, Bun WebSocket, and custom test fakes. */
type BivariantHandler<E> = { handle(event: E): void }["handle"];

export interface OvisSocketMessageEvent {
  readonly data: unknown;
}

export interface OvisSocketCloseEvent {
  readonly code?: number;
  readonly reason?: string;
}

/** Minimal WebSocket surface required by the portable SDK (compatible with DOM and Bun WebSocket). */
export interface OvisWebSocketLike {
  readonly CONNECTING: 0;
  readonly OPEN: 1;
  readonly CLOSING: 2;
  readonly CLOSED: 3;
  readonly readyState: number;
  readonly bufferedAmount?: number;
  onopen: BivariantHandler<unknown> | null;
  onmessage: BivariantHandler<OvisSocketMessageEvent> | null;
  onclose: BivariantHandler<OvisSocketCloseEvent> | null;
  onerror: BivariantHandler<unknown> | null;
  send(data: string | ArrayBufferLike | ArrayBufferView): void;
  close(code?: number, reason?: string): void;
}

/** Minimal EventSource surface for optional SSE consumers. */
export interface OvisEventSourceLike {
  readonly readyState: number;
  onopen: BivariantHandler<unknown> | null;
  onmessage: BivariantHandler<OvisSocketMessageEvent> | null;
  onerror: BivariantHandler<unknown> | null;
  close(): void;
}

/** Pluggable transport abstraction for Ovis HTTP, WebSocket, and optional SSE endpoints. */
export interface OvisTransport {
  readonly baseUrl?: string;
  fetch(path: string, init?: RequestInit): Promise<Response>;
  openSocket(path: string): OvisWebSocketLike;
  openEventSource?(path: string): OvisEventSourceLike;
}

export type OvisWebSocketConstructor = new (url: string, options?: unknown) => OvisWebSocketLike;
export type OvisEventSourceConstructor = new (url: string) => OvisEventSourceLike;

export interface HttpTransportOptions {
  readonly url: string;
  readonly token?: string | undefined;
  readonly deviceToken?: string | undefined;
  readonly origin?: string | undefined;
  readonly fetchImpl?: typeof fetch | undefined;
  readonly WebSocketImpl?: OvisWebSocketConstructor | undefined;
  readonly EventSourceImpl?: OvisEventSourceConstructor | undefined;
}

const HTTP_TRANSPORT_OPTION_KEYS = [
  "url",
  "token",
  "deviceToken",
  "origin",
  "fetchImpl",
  "WebSocketImpl",
  "EventSourceImpl",
] as const;

function isMachinePrefixedPath(pathname: string): boolean {
  return pathname === "/api/machines" || pathname.startsWith("/api/machines/");
}

function resolveBaseUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch (cause) {
    throw new OvisError({
      kind: "usage",
      code: "invalid_url",
      message: `Invalid Ovis host URL: ${rawUrl}`,
      hint: "Provide an http:// or https:// URL such as http://127.0.0.1:7317.",
      cause,
    });
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new OvisError({
      kind: "usage",
      code: "invalid_url",
      message: `Unsupported URL protocol "${parsed.protocol}": expected http: or https:.`,
    });
  }
  return parsed;
}

function toWebSocketUrl(url: URL): string {
  const ws = new URL(url.toString());
  ws.protocol = ws.protocol === "https:" ? "wss:" : "ws:";
  return ws.toString();
}

/**
 * Creates a portable HTTP/WebSocket transport targeting an Ovis host.
 * Attaches `Authorization: Bearer <token>` or `Authorization: Device <deviceToken>`,
 * `Origin`, and `X-Herdr-Machine: 1` for `/api/machines` paths.
 */
export function createHttpTransport(options: HttpTransportOptions): OvisTransport {
  assertKnownKeys(options as unknown as Record<string, unknown>, HTTP_TRANSPORT_OPTION_KEYS, "createHttpTransport");
  if (options.token !== undefined && options.deviceToken !== undefined) {
    throw new OvisError({
      kind: "usage",
      code: "conflicting_auth",
      message: "Specify at most one of token or deviceToken.",
    });
  }

  const base = resolveBaseUrl(options.url);
  const origin = options.origin ?? base.origin;
  const fetchFn = options.fetchImpl ?? globalThis.fetch;
  const authHeader = options.token !== undefined
    ? `Bearer ${options.token}`
    : options.deviceToken !== undefined
      ? `Device ${options.deviceToken}`
      : undefined;

  const buildHeaders = (pathname: string, input?: RequestInit["headers"]): Headers => {
    const headers = new Headers(input);
    if (authHeader !== undefined && !headers.has("authorization")) {
      headers.set("authorization", authHeader);
    }
    if (!headers.has("origin")) {
      headers.set("origin", origin);
    }
    if (isMachinePrefixedPath(pathname) && !headers.has("x-herdr-machine")) {
      headers.set("x-herdr-machine", "1");
    }
    return headers;
  };

  const resolveTarget = (path: string): URL => new URL(path, base);

  const openSocket = (path: string): OvisWebSocketLike => {
    const WsCtor = options.WebSocketImpl ?? (globalThis.WebSocket as unknown as OvisWebSocketConstructor | undefined);
    if (WsCtor === undefined) {
      throw new OvisError({
        kind: "unsupported",
        code: "websocket_unavailable",
        message: "No WebSocket implementation is available in this runtime.",
        hint: "Pass WebSocketImpl in createHttpTransport options.",
      });
    }
    const target = resolveTarget(path);
    const wsUrl = toWebSocketUrl(target);
    const socketHeaders: Record<string, string> = { Origin: origin };
    if (authHeader !== undefined) socketHeaders["Authorization"] = authHeader;
    // Browsers interpret the second WebSocket constructor argument as subprotocols, not headers.
    const isBrowserGlobal = options.WebSocketImpl === undefined && typeof globalThis === "object" && "window" in globalThis;
    if (isBrowserGlobal) return new WsCtor(wsUrl);
    return new WsCtor(wsUrl, { headers: socketHeaders });
  };

  const EventSourceCtor = options.EventSourceImpl
    ?? (typeof globalThis === "object" && "EventSource" in globalThis
      ? (globalThis as { EventSource?: OvisEventSourceConstructor }).EventSource
      : undefined);

  const transport: OvisTransport = {
    baseUrl: base.origin,
    fetch(path: string, init?: RequestInit): Promise<Response> {
      const target = resolveTarget(path);
      const headers = buildHeaders(target.pathname, init?.headers);
      return fetchFn(target.toString(), { ...init, headers });
    },
    openSocket,
    ...(EventSourceCtor !== undefined
      ? {
          openEventSource(path: string): OvisEventSourceLike {
            return new EventSourceCtor(resolveTarget(path).toString());
          },
        }
      : {}),
  };

  return transport;
}

/** Rewrites `/api/...` paths to `/api/machines/<id>/...` when targeting a remote machine. */
export function machinePath(path: string, machineId?: string): string {
  if (machineId === undefined || machineId === "" || machineId === "local") return path;
  if (path.startsWith("/api/machines/")) return path;
  if (path.startsWith("/api/")) {
    return `/api/machines/${encodeURIComponent(machineId)}/${path.slice("/api/".length)}`;
  }
  return path;
}

/** Returns `/ws/fap` for local or `/ws/fap?machine_id=<id>` for a remote machine. */
export function fapSocketPath(machineId?: string): FapSocketPath {
  if (machineId === undefined || machineId === "" || machineId === "local") return "/ws/fap";
  return `/ws/fap?machine_id=${encodeURIComponent(machineId)}`;
}

/** Returns `/ws` for local or `/ws?machine_id=<id>` for a remote machine. */
export function wsEventsPath(machineId?: string): string {
  if (machineId === undefined || machineId === "" || machineId === "local") return "/ws";
  return `/ws?machine_id=${encodeURIComponent(machineId)}`;
}

/** Executes an HTTP request through `transport`, normalizing network, abort, and HTTP errors into `OvisError`. */
export async function transportFetch(
  transport: OvisTransport,
  path: string,
  init?: RequestInit,
): Promise<Response> {
  let response: Response;
  try {
    response = await transport.fetch(path, init);
  } catch (cause) {
    if (init?.signal?.aborted) {
      throw new OvisError({
        kind: "timeout",
        code: "aborted",
        message: "The request was aborted.",
        retryable: true,
        cause,
      });
    }
    throw new OvisError({
      kind: "unreachable",
      code: "network_error",
      message: cause instanceof Error ? cause.message : "Failed to reach the Ovis host.",
      retryable: true,
      cause,
    });
  }
  if (!response.ok) {
    let body: unknown = null;
    const contentType = response.headers.get("content-type") ?? "";
    try {
      body = contentType.includes("application/json") ? await response.json() : await response.text();
    } catch {
      body = null;
    }
    throw fromHttpError(response.status, body);
  }
  return response;
}

/** Fetches and parses a JSON response from `transport`. */
export async function requestJson<T>(
  transport: OvisTransport,
  path: string,
  init?: RequestInit,
): Promise<T> {
  const response = await transportFetch(transport, path, init);
  if (response.status === 204) return undefined as T;
  try {
    return (await response.json()) as T;
  } catch (cause) {
    throw new OvisError({
      kind: "protocol",
      code: "invalid_json",
      message: `Ovis host returned invalid JSON for ${path}.`,
      cause,
    });
  }
}

/** Sends a JSON request body (POST/PUT/DELETE/PATCH) and parses the JSON response. */
export function sendJson<T>(
  transport: OvisTransport,
  method: "POST" | "PUT" | "DELETE" | "PATCH",
  path: string,
  body?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  const init: RequestInit = {
    method,
    ...(body !== undefined
      ? {
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }
      : {}),
    ...(signal !== undefined ? { signal } : {}),
  };
  return requestJson<T>(transport, path, init);
}
