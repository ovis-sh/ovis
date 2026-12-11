import { OUTPUT_STALLED_CLOSE_CODE } from "../../../../packages/protocol/terminal-flow.ts";
import { authenticatedWebSocket } from "../../platform/remote-websocket.ts";
import { socketHandler } from "../../platform/socket-handler.ts";
import { FAP_SOCKET_PATH, READ_OFFERED } from "./ops.ts";
import type { FapSession, OwnedSocket } from "./session.ts";

const SERVICE_RESTART_CLOSE_CODE = 1012;
const PROTOCOL_ERROR_CLOSE_CODE = 1002;
const WS_OPEN = 1;

const DEFAULT_CONNECT_TIMEOUT_MS = 15_000;
const DEFAULT_TICK_MS = 100;
const DEFAULT_HIGH_BYTES = 256 * 1024;
const DEFAULT_HARD_BYTES = 1024 * 1024;
const DEFAULT_STALL_MS = 30_000;

export type FapRelayMachineKind = "local" | "ssh" | "relay" | "hc" | "address";

export interface FapRelayTarget {
  /** Base HTTP(S) or WS(S) URL of the remote Ovis host. */
  readonly url: string;
  /** Shared bearer token for authenticating against the remote host. */
  readonly token: string;
  /** Remote machine kind; `hc` proxy machines are explicitly refused. */
  readonly kind?: FapRelayMachineKind;
  /** Explicit flag indicating the remote machine cannot serve `/ws/fap`. */
  readonly fapUnsupported?: boolean;
  /** Optional metadata carried from machine endpoint descriptors. */
  readonly localFiles?: boolean;
}

export interface FapRelayRefusal {
  readonly status: 400 | 502;
  readonly code: "unsupported" | "disconnected";
  readonly message: string;
}

export class FapRelayError extends Error {
  constructor(
    readonly code: "unsupported" | "disconnected" | "timeout" | "unavailable",
    message: string,
    readonly status: 400 | 502 = 400,
  ) {
    super(message);
  }
}

/** Minimal WebSocket surface required from an upstream socket (satisfied by `WebSocket` and test fakes). */
export interface UpstreamWebSocket {
  readonly readyState: number;
  readonly bufferedAmount: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: "open" | "error" | "close" | "message", listener: (event: unknown) => void, options?: { once?: boolean }): void;
}

export interface FapRelayOptions {
  /** When true, enforces read-only FAP access both on the upstream URL (`?mode=read`) and locally in the relay. */
  readonly readOnly?: boolean;
  /** Optional machine-disconnect tracker (e.g. `machines.trackTerminal(id, close)`), returning an untrack function. */
  readonly trackDisconnect?: (onDisconnect: () => void) => () => void;
  /** Timeout waiting for upstream WebSocket `open` (default 15_000 ms). */
  readonly connectTimeoutMs?: number;
  /** Stall check interval in milliseconds (default 100 ms). */
  readonly tickMs?: number;
  /** High watermark in bytes above which the stall timer starts (default 256 KiB). */
  readonly highBytes?: number;
  /** Hard byte limit above which the socket closes immediately with 4008 (default 1 MiB). */
  readonly hardBytes?: number;
  /** Duration in ms above `highBytes` before closing with 4008 (default 30_000 ms). */
  readonly stallMs?: number;
  /** Injectable WebSocket factory for tests; defaults to `authenticatedWebSocket`. */
  readonly openSocket?: (url: string, token: string) => UpstreamWebSocket;
  /** Injectable clock for deterministic stall tests. */
  readonly now?: () => number;
}

/**
 * Checks whether a remote target may be relayed for `/ws/fap`.
 * Explicitly refuses `hc`-only proxy machines (`kind === "hc"` or `fapUnsupported`) so local `omo-harness` is never
 * invoked for a remote `hc` machine.
 */
export function fapRelayRefusal(target: FapRelayTarget | undefined | null): FapRelayRefusal | null {
  if (target === undefined || target === null) {
    return { status: 502, code: "disconnected", message: "This PC is disconnected" };
  }
  if (target.kind === "hc" || target.fapUnsupported === true) {
    return { status: 400, code: "unsupported", message: "This machine is an hc-only proxy and does not expose a FAP agent link" };
  }
  if (target.kind === "local") {
    return { status: 400, code: "unsupported", message: "Local machine uses the local FAP bridge directly" };
  }
  return null;
}

/** Converts a remote host base URL (`http:`/`https:`/`ws:`/`wss:`) to its `/ws/fap` WebSocket URL. */
export function fapRelayUrl(baseUrl: string, readOnly = false): string {
  const parsed = new URL(baseUrl);
  if (parsed.protocol === "http:") parsed.protocol = "ws:";
  else if (parsed.protocol === "https:") parsed.protocol = "wss:";
  else if (parsed.protocol !== "ws:" && parsed.protocol !== "wss:") {
    throw new FapRelayError("unsupported", `Unsupported remote URL protocol: ${parsed.protocol}`, 400);
  }
  const basePath = parsed.pathname.endsWith("/") ? parsed.pathname.slice(0, -1) : parsed.pathname;
  parsed.pathname = `${basePath}${FAP_SOCKET_PATH}`;
  if (readOnly) parsed.searchParams.set("mode", "read");
  return parsed.href;
}

/** Preserves upstream 4008 stall close codes; maps any other upstream closure to 1012 (service restart). */
export function fapUpstreamCloseCode(code: number): number {
  return code === OUTPUT_STALLED_CLOSE_CODE ? code : SERVICE_RESTART_CLOSE_CODE;
}

/** Stall detector shared across client and upstream send buffers. Returns 4008 on stall, or 0 while healthy. */
export class FapRelayStallClock {
  private blockedAt: number | null = null;

  constructor(
    private readonly highBytes = DEFAULT_HIGH_BYTES,
    private readonly hardBytes = DEFAULT_HARD_BYTES,
    private readonly stallMs = DEFAULT_STALL_MS,
  ) {}

  sample(buffered: number, now: number): number {
    if (buffered > this.hardBytes) return OUTPUT_STALLED_CLOSE_CODE;
    if (buffered < this.highBytes) this.blockedAt = null;
    else if (this.blockedAt === null) this.blockedAt = now;
    return this.blockedAt !== null && now - this.blockedAt >= this.stallMs ? OUTPUT_STALLED_CLOSE_CODE : 0;
  }
}

function safeUpstreamCloseCode(code: number): number {
  return code === 1000 || (code >= 3000 && code <= 4999) ? code : 1000;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Multi-PC `/ws/fap?machine_id=<id>` relay: connects to a remote Ovis host's `/ws/fap` over an authenticated
 * WebSocket, bridges JSON-RPC frames bidirectionally with stall detection and read-only defense-in-depth, and tears
 * down both sides cleanly when either end closes. Exposes a `SocketOwner`-compatible `{ bind, message, close }` API.
 */
export class FapRelay implements FapSession {
  private readonly upstream: UpstreamWebSocket;
  private readonly readOnly: boolean;
  private readonly hardBytes: number;
  private readonly now: () => number;
  private readonly stall: FapRelayStallClock;
  private readonly untrack: () => void;
  private readonly timer: ReturnType<typeof setInterval>;
  private client: OwnedSocket | undefined;
  private waiting: string[] = [];
  private waitingBytes = 0;
  private helloId: number | undefined;
  private closed = false;
  readonly ready: Promise<void>;

  constructor(target: FapRelayTarget | undefined | null, options: FapRelayOptions = {}) {
    const refusal = fapRelayRefusal(target);
    if (refusal !== null || target === undefined || target === null) {
      const r = refusal ?? { status: 502 as const, code: "disconnected" as const, message: "This PC is disconnected" };
      throw new FapRelayError(r.code, r.message, r.status);
    }

    this.readOnly = options.readOnly === true;
    this.hardBytes = options.hardBytes ?? DEFAULT_HARD_BYTES;
    this.now = options.now ?? (() => Date.now());
    this.stall = new FapRelayStallClock(
      options.highBytes ?? DEFAULT_HIGH_BYTES,
      this.hardBytes,
      options.stallMs ?? DEFAULT_STALL_MS,
    );

    const url = fapRelayUrl(target.url, this.readOnly);
    const openSocket = options.openSocket ?? ((wsUrl, token) => authenticatedWebSocket(wsUrl, token));
    this.upstream = openSocket(url, target.token);
    this.untrack = options.trackDisconnect?.(() => this.close(SERVICE_RESTART_CLOSE_CODE, "PC disconnected")) ?? (() => {});

    const connectTimeoutMs = options.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;
    this.ready = new Promise<void>((resolve, reject) => {
      let settled = false;
      const done = (err?: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        if (err === undefined) resolve();
        else reject(err);
      };
      const timeout = setTimeout(() => {
        this.close(SERVICE_RESTART_CLOSE_CODE, "Remote agent link timed out");
        done(new FapRelayError("timeout", "Remote agent link websocket timed out", 502));
      }, connectTimeoutMs);
      (timeout as { unref?: () => void }).unref?.();

      const onReadyHandlerError = (error: unknown) => {
        const message = error instanceof Error && error.message !== "" ? error.message : "Remote agent link handler failed";
        done(new FapRelayError("unavailable", message, 502));
        this.close(SERVICE_RESTART_CLOSE_CODE, "Remote agent link handler failed");
      };

      this.upstream.addEventListener("open", socketHandler(() => done(), onReadyHandlerError), { once: true });
      this.upstream.addEventListener("error", socketHandler(() => {
        done(new FapRelayError("unavailable", "Remote agent link websocket unavailable", 502));
        this.close(SERVICE_RESTART_CLOSE_CODE, "Remote agent link unavailable");
      }, onReadyHandlerError), { once: true });
      this.upstream.addEventListener("close", socketHandler(() => {
        done(new FapRelayError("unavailable", "Remote agent link websocket closed", 502));
      }, onReadyHandlerError), { once: true });
    });
    // Avoid unhandled rejection if the caller closes before awaiting `ready`.
    this.ready.catch(() => undefined);

    const onHandlerError = () => {
      this.close(SERVICE_RESTART_CLOSE_CODE, "Remote agent link handler failed");
    };

    this.upstream.addEventListener("message", socketHandler((event) => {
      if (this.closed) return;
      const data = (event as { data?: unknown }).data;
      const text = typeof data === "string"
        ? data
        : data instanceof Uint8Array
          ? Buffer.from(data).toString("utf8")
          : data instanceof ArrayBuffer
            ? Buffer.from(data).toString("utf8")
            : undefined;
      if (text === undefined) return;
      const raw = this.transformUpstream(text);
      if (this.client === undefined) {
        const bytes = Buffer.byteLength(raw);
        this.waitingBytes += bytes;
        if (this.waitingBytes > this.hardBytes) {
          this.close(OUTPUT_STALLED_CLOSE_CODE, "agent link output overflow");
          return;
        }
        this.waiting.push(raw);
      } else {
        this.sendToClient(raw);
      }
    }, onHandlerError));

    this.upstream.addEventListener("close", socketHandler((event) => {
      const closeEvent = event as { code?: unknown; reason?: unknown };
      const code = typeof closeEvent.code === "number" ? fapUpstreamCloseCode(closeEvent.code) : SERVICE_RESTART_CLOSE_CODE;
      const reason = typeof closeEvent.reason === "string" && closeEvent.reason !== "" ? closeEvent.reason : "Remote agent link ended";
      this.close(code, reason);
    }, onHandlerError));

    this.timer = setInterval(() => this.tick(), options.tickMs ?? DEFAULT_TICK_MS);
    (this.timer as { unref?: () => void }).unref?.();
  }

  /** Rewrites upstream `hello` reply when relaying in read-only mode so older remotes cannot grant write ops. */
  private transformUpstream(raw: string): string {
    if (!this.readOnly || this.helloId === undefined) return raw;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return raw;
    }
    if (!isObject(parsed) || parsed["id"] !== this.helloId || !isObject(parsed["result"])) return raw;
    const result = parsed["result"];
    if (!Array.isArray(result["ops"])) return raw;
    this.helloId = undefined;
    const filteredOps = result["ops"].filter((op): op is string => typeof op === "string" && READ_OFFERED.has(op));
    return JSON.stringify({
      ...parsed,
      result: {
        ...result,
        ops: filteredOps,
        access: "read",
      },
    });
  }

  private sendToClient(raw: string): void {
    if (this.closed || this.client === undefined) return;
    if (this.client.send(raw) === 0) {
      this.close(OUTPUT_STALLED_CLOSE_CODE, "agent link output delivery failed");
    }
  }

  tick(now = this.now()): void {
    if (this.closed) return;
    const clientBuffered = this.client?.getBufferedAmount() ?? 0;
    const buffered = Math.max(clientBuffered, this.upstream.bufferedAmount);
    const code = this.stall.sample(buffered, now);
    if (code !== 0) this.close(code, "agent link transport stalled");
  }

  bind(socket: OwnedSocket): void {
    this.client = socket;
    if (this.closed) {
      socket.close(SERVICE_RESTART_CLOSE_CODE, "Remote agent link ended");
      return;
    }
    for (const raw of this.waiting) this.sendToClient(raw);
    this.waiting = [];
    this.waitingBytes = 0;
  }

  message(raw: string | Buffer): void {
    if (this.closed) return;
    if (typeof raw !== "string") {
      this.close(PROTOCOL_ERROR_CLOSE_CODE, "Not a frame of the agent link");
      return;
    }
    if (this.upstream.readyState !== WS_OPEN) {
      this.close(SERVICE_RESTART_CLOSE_CODE, "Remote agent link not open");
      return;
    }
    if (this.readOnly) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        parsed = undefined;
      }
      if (isObject(parsed)) {
        const method = parsed["method"];
        const id = parsed["id"];
        if (method === "hello" && typeof id === "number") {
          this.helloId = id;
        } else if (method === "call" && typeof id === "number" && isObject(parsed["params"])) {
          const op = parsed["params"]["op"];
          if (typeof op === "string" && !READ_OFFERED.has(op)) {
            this.sendToClient(JSON.stringify({
              jsonrpc: "2.0",
              id,
              error: { code: 102, message: `${op} is not offered on this socket.`, data: { op } },
            }));
            return;
          }
        }
      }
    }
    const bytes = Buffer.byteLength(raw);
    if (this.upstream.bufferedAmount + bytes > this.hardBytes) {
      this.close(OUTPUT_STALLED_CLOSE_CODE, "agent link input overflow");
      return;
    }
    this.upstream.send(raw);
  }

  close(code = 1000, reason = "Closed"): void {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.timer);
    this.untrack();
    this.waiting = [];
    this.waitingBytes = 0;
    const boundedReason = Buffer.from(reason).subarray(0, 100).toString("utf8");
    try {
      this.upstream.close(safeUpstreamCloseCode(code), boundedReason);
    } catch {
      // Upstream may already be closed or closing.
    }
    this.client?.close(code, boundedReason);
  }
}

/** Factory helper matching `createSession` / `createThreadHub` style. */
export function createFapRelay(target: FapRelayTarget | undefined | null, options: FapRelayOptions = {}): FapRelay {
  return new FapRelay(target, options);
}
