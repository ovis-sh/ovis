/**
 * `ovis mcp` server: JSON-RPC 2.0 Model Context Protocol server over `@ovis/sdk`'s `OVIS_SDK_SURFACE`.
 * Supports `--stdio` (default) and loopback-only `--http` with mandatory env-backed Bearer auth
 * and strict loopback `Origin` enforcement. Never spawns host processes.
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import {
  OVIS_SDK_SURFACE,
  OvisError,
  createOvisClient,
  getSurfaceEntry,
  invokeSurface,
  toOvisError,
  type HttpTransportOptions,
  type JsonSchemaObject,
  type OvisClient,
  type OvisSurfaceClient,
  type OvisSurfaceEntry,
} from "../../packages/sdk/index.ts";
import { DEFAULT_OVIS_URL, resolveOvisConnection, type CliEnv } from "./sdk-cmd.ts";

export const MCP_PROTOCOL_VERSION = "2025-03-26";
export const MCP_SERVER_NAME = "ovis-mcp";
export const MCP_SERVER_VERSION = "0.1.0";
export const LOOPBACK_HOST = "127.0.0.1";
const MAX_HTTP_BODY_BYTES = 4 * 1024 * 1024;

export interface McpFilterOptions {
  readonly readOnly?: boolean;
  readonly only?: readonly string[];
  readonly exclude?: readonly string[];
}

export interface McpToolAnnotations {
  readonly readOnlyHint: boolean;
  readonly destructiveHint: boolean;
  readonly idempotentHint: boolean;
  readonly openWorldHint: boolean;
}

export interface McpToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: JsonSchemaObject;
  readonly annotations: McpToolAnnotations;
}

export type JsonRpcId = string | number | null;

export interface JsonRpcErrorObject {
  readonly code: number;
  readonly message: string;
  readonly data?: unknown;
}

export interface JsonRpcSuccessResponse {
  readonly jsonrpc: "2.0";
  readonly id: JsonRpcId;
  readonly result: unknown;
}

export interface JsonRpcErrorResponse {
  readonly jsonrpc: "2.0";
  readonly id: JsonRpcId;
  readonly error: JsonRpcErrorObject;
}

export type JsonRpcResponse = JsonRpcSuccessResponse | JsonRpcErrorResponse;

export interface McpHandler {
  readonly tools: readonly McpToolDefinition[];
  readonly readOnly: boolean;
  handleMessage(raw: unknown, signal?: AbortSignal): Promise<JsonRpcResponse | null>;
  handleRawJson(text: string, signal?: AbortSignal): Promise<JsonRpcResponse | null>;
}

export interface McpHandlerOptions extends McpFilterOptions {
  readonly client: OvisSurfaceClient;
  readonly serverVersion?: string;
}

export interface McpHttpServerOptions {
  readonly port: number;
  readonly host?: string;
  readonly token: string;
  readonly onClose?: () => Promise<void> | void;
}

export interface McpHttpServer {
  readonly url: string;
  readonly port: number;
  readonly host: string;
  close(): Promise<void>;
}

export interface McpStdioOptions {
  readonly input?: AsyncIterable<Uint8Array | string>;
  readonly output?: (line: string) => void;
  readonly signal?: AbortSignal;
  readonly onClose?: () => Promise<void> | void;
}

export interface McpStdioHandle {
  readonly done: Promise<void>;
  close(): Promise<void>;
}

export interface ParsedMcpArgs {
  readonly mode: "stdio" | "http";
  readonly host: string;
  readonly port?: number;
  readonly httpToken?: string;
  readonly connection: {
    readonly url: string;
    readonly token?: string;
    readonly deviceToken?: string;
  };
  readonly filter: McpFilterOptions;
}

export interface McpCommandDeps {
  readonly env?: CliEnv;
  readonly stdout?: (text: string) => void;
  readonly stderr?: (text: string) => void;
  readonly stdin?: AsyncIterable<Uint8Array | string>;
  readonly createClient?: (options: HttpTransportOptions) => OvisClient;
  readonly signal?: AbortSignal;
  readonly onHttpReady?: (server: McpHttpServer) => void;
}

export function mcpHelp(): string {
  return [
    "Usage: ovis mcp [--stdio | --http --port <n> --token-env <ENV>] [options]",
    "",
    "Run a JSON-RPC 2.0 Model Context Protocol (MCP) server backed by @ovis/sdk.",
    "",
    "Transport:",
    "  --stdio                       Serve MCP over newline-delimited stdin/stdout (default)",
    "  --http                        Serve MCP over loopback HTTP (127.0.0.1 only)",
    "  --port <n>                    TCP port for --http (0..65535; required with --http)",
    "  --host <addr>                 Bind host for --http (must be 127.0.0.1)",
    "  --token-env <ENV>             Env var holding Bearer auth token (required with --http)",
    "",
    "Ovis Target:",
    `  --url <ovis-url>              Target Ovis host URL (default: $OVIS_URL or ${DEFAULT_OVIS_URL})`,
    "  --ovis-token-env <ENV>        Env var holding Ovis host Bearer token (default: $OVIS_TOKEN)",
    "  --ovis-device-token-env <ENV> Env var holding Ovis host Device token (default: $OVIS_DEVICE_TOKEN)",
    "",
    "Tool Filtering:",
    "  --read-only                   Hide write tools from tools/list and refuse write calls",
    "  --only <csv>                  Allow only matching tools or prefixes (e.g. agents.*,terminals.read)",
    "  --exclude <csv>               Exclude matching tools or prefixes (e.g. workspaces.*,files.upload_image)",
    "",
    "Other:",
    "  -h, --help                    Show this help",
    "",
  ].join("\n");
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Matches a tool entry against an exact name (`agents.list`), domain wildcard (`agents.*`), or category (`agents`). */
export function matchesToolPattern(entry: OvisSurfaceEntry, rawPattern: string): boolean {
  const pattern = rawPattern.trim();
  if (pattern.length === 0) return false;
  if (pattern === "*") return true;
  if (pattern.endsWith(".*")) {
    return entry.name.startsWith(pattern.slice(0, -1));
  }
  if (pattern.endsWith("*")) {
    return entry.name.startsWith(pattern.slice(0, -1));
  }
  if (!pattern.includes(".")) {
    return entry.category === pattern || entry.name.startsWith(`${pattern}.`);
  }
  return entry.name === pattern;
}

/** Filters `OVIS_SDK_SURFACE` according to `--read-only`, `--only`, and `--exclude`. */
export function filterSurfaceEntries(options: McpFilterOptions = {}): readonly OvisSurfaceEntry[] {
  const only = options.only?.filter((item) => item.trim().length > 0) ?? [];
  const exclude = options.exclude?.filter((item) => item.trim().length > 0) ?? [];
  return OVIS_SDK_SURFACE.filter((entry) => {
    if (options.readOnly === true && entry.access === "write") return false;
    if (only.length > 0 && !only.some((pattern) => matchesToolPattern(entry, pattern))) return false;
    if (exclude.length > 0 && exclude.some((pattern) => matchesToolPattern(entry, pattern))) return false;
    return true;
  });
}

function toMcpToolDefinition(entry: OvisSurfaceEntry): McpToolDefinition {
  const isRead = entry.access === "read";
  return {
    name: entry.name,
    description: entry.description,
    inputSchema: entry.inputSchema,
    annotations: {
      readOnlyHint: isRead,
      destructiveHint: !isRead,
      idempotentHint: isRead,
      openWorldHint: false,
    },
  };
}

/** Strict loopback bind check: `--http` only ever binds `127.0.0.1`. */
export function isAllowedLoopbackHost(host: string): boolean {
  return host === LOOPBACK_HOST;
}

/** Returns true iff `origin` is a valid HTTP(S) loopback origin (`127.0.0.1`, `localhost`, or `[::1]`). */
export function isLoopbackOrigin(origin: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
  if (parsed.username !== "" || parsed.password !== "") return false;
  const host = parsed.hostname.toLowerCase();
  return host === "127.0.0.1" || host === "localhost" || host === "[::1]" || host === "::1";
}

function isLoopbackHostHeader(hostHeader: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(`http://${hostHeader}`);
  } catch {
    return false;
  }
  const host = parsed.hostname.toLowerCase();
  return host === "127.0.0.1" || host === "localhost" || host === "[::1]" || host === "::1";
}

/** Constant-time verification of `Authorization: Bearer <token>` without leaking token length or content. */
export function timingSafeBearerMatch(
  authHeader: string | null,
  expectedToken: string,
  hmacKey: Uint8Array = randomBytes(32),
): boolean {
  if (authHeader === null || expectedToken.length === 0) return false;
  const space = authHeader.indexOf(" ");
  if (space <= 0) return false;
  const scheme = authHeader.slice(0, space);
  if (scheme.toLowerCase() !== "bearer") return false;
  const presented = authHeader.slice(space + 1);
  if (presented.length === 0) return false;

  const actualDigest = createHmac("sha256", hmacKey).update(presented, "utf8").digest();
  const expectedDigest = createHmac("sha256", hmacKey).update(expectedToken, "utf8").digest();
  return timingSafeEqual(actualDigest, expectedDigest);
}

function rpcSuccess(id: JsonRpcId, result: unknown): JsonRpcSuccessResponse {
  return { jsonrpc: "2.0", id, result };
}

function rpcError(id: JsonRpcId, code: number, message: string, data?: unknown): JsonRpcErrorResponse {
  return {
    jsonrpc: "2.0",
    id,
    error: {
      code,
      message,
      ...(data !== undefined ? { data } : {}),
    },
  };
}

function mcpToolErrorResult(error: OvisError): {
  readonly isError: true;
  readonly content: readonly [{ readonly type: "text"; readonly text: string }];
} {
  return {
    isError: true,
    content: [{ type: "text", text: JSON.stringify({ error: error.toJSON() }, null, 2) }],
  };
}

function isValidRpcId(id: unknown): id is JsonRpcId {
  return id === null || typeof id === "string" || (typeof id === "number" && Number.isFinite(id));
}

/** Creates a transport-independent JSON-RPC 2.0 MCP handler driven strictly by `OVIS_SDK_SURFACE`. */
export function createMcpHandler(options: McpHandlerOptions): McpHandler {
  const readOnly = options.readOnly === true;
  const allowedEntries = filterSurfaceEntries(options);
  const allowedByName = new Map<string, OvisSurfaceEntry>(allowedEntries.map((entry) => [entry.name, entry]));
  const tools = allowedEntries.map(toMcpToolDefinition);
  const serverVersion = options.serverVersion ?? MCP_SERVER_VERSION;

  const handleMessage = async (raw: unknown, signal?: AbortSignal): Promise<JsonRpcResponse | null> => {
    if (!isPlainObject(raw)) {
      return rpcError(null, -32600, "Invalid Request: expected a JSON object.");
    }
    const hasId = Object.hasOwn(raw, "id") && raw["id"] !== undefined;
    const rawId = raw["id"];
    if (hasId && !isValidRpcId(rawId)) {
      return rpcError(null, -32600, "Invalid Request: id must be a string, finite number, or null.");
    }
    const id: JsonRpcId | undefined = hasId ? (rawId as JsonRpcId) : undefined;

    if (raw["jsonrpc"] !== "2.0" || typeof raw["method"] !== "string" || raw["method"].length === 0) {
      return id === undefined
        ? null
        : rpcError(id, -32600, "Invalid Request: jsonrpc must be \"2.0\" and method must be a non-empty string.");
    }

    const method = raw["method"];
    const params = raw["params"];

    // Notifications produce no response frame.
    if (method === "notifications/initialized" || method === "notifications/cancelled") {
      return id === undefined ? null : rpcSuccess(id, {});
    }
    if (id === undefined) {
      return null;
    }

    switch (method) {
      case "initialize": {
        const clientVersion =
          isPlainObject(params) && typeof params["protocolVersion"] === "string" && params["protocolVersion"].length > 0
            ? params["protocolVersion"]
            : MCP_PROTOCOL_VERSION;
        return rpcSuccess(id, {
          protocolVersion: clientVersion,
          capabilities: {
            tools: { listChanged: false },
          },
          serverInfo: {
            name: MCP_SERVER_NAME,
            version: serverVersion,
          },
        });
      }

      case "ping":
        return rpcSuccess(id, {});

      case "tools/list":
        return rpcSuccess(id, { tools });

      case "tools/call": {
        if (!isPlainObject(params)) {
          return rpcError(id, -32602, "Invalid params: tools/call expects a params object.");
        }
        const toolName = params["name"];
        if (typeof toolName !== "string" || toolName.length === 0) {
          return rpcError(id, -32602, "Invalid params: tools/call requires a non-empty \"name\" string.");
        }
        const toolArgs = params["arguments"];
        if (toolArgs !== undefined && !isPlainObject(toolArgs)) {
          return rpcError(id, -32602, "Invalid params: tools/call \"arguments\" must be a JSON object.");
        }

        const entry = getSurfaceEntry(toolName);
        if (entry === undefined) {
          return rpcSuccess(
            id,
            mcpToolErrorResult(
              new OvisError({
                kind: "not_found",
                code: "unknown_tool",
                message: `Unknown Ovis SDK tool "${toolName}".`,
                details: { toolName },
              }),
            ),
          );
        }
        if (readOnly && entry.access === "write") {
          return rpcSuccess(
            id,
            mcpToolErrorResult(
              new OvisError({
                kind: "forbidden",
                code: "read_only",
                message: `Tool "${toolName}" is a write operation and is blocked in read-only mode.`,
                details: { toolName, access: entry.access },
              }),
            ),
          );
        }
        if (!allowedByName.has(toolName)) {
          return rpcSuccess(
            id,
            mcpToolErrorResult(
              new OvisError({
                kind: "forbidden",
                code: "tool_filtered",
                message: `Tool "${toolName}" is disabled by server tool filter policy.`,
                details: { toolName },
              }),
            ),
          );
        }

        try {
          const result = await invokeSurface(options.client, toolName, toolArgs ?? {}, {
            readOnly,
            ...(signal !== undefined ? { signal } : {}),
          });
          return rpcSuccess(id, {
            content: [{ type: "text", text: JSON.stringify(result === undefined ? null : result) }],
          });
        } catch (error) {
          return rpcSuccess(id, mcpToolErrorResult(toOvisError(error)));
        }
      }

      default:
        return rpcError(id, -32601, `Method not found: ${method}`);
    }
  };

  const handleRawJson = async (text: string, signal?: AbortSignal): Promise<JsonRpcResponse | null> => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return rpcError(null, -32700, "Parse error: invalid JSON.");
    }
    return handleMessage(parsed, signal);
  };

  return {
    tools,
    readOnly,
    handleMessage,
    handleRawJson,
  };
}

/** Serves newline-delimited JSON-RPC 2.0 MCP frames over stdin/stdout (or injectable async stream). */
export function serveMcpStdio(handler: McpHandler, options: McpStdioOptions = {}): McpStdioHandle {
  const input: AsyncIterable<Uint8Array | string> = options.input ?? process.stdin;
  const output = options.output ?? ((line: string) => { process.stdout.write(line); });
  const abortController = new AbortController();
  const signal = options.signal !== undefined ? AbortSignal.any([options.signal, abortController.signal]) : abortController.signal;

  let closed = false;
  let cleanupPromise: Promise<void> | undefined;
  let iterator: AsyncIterator<Uint8Array | string> | undefined;

  const finalize = async (): Promise<void> => {
    if (cleanupPromise !== undefined) return cleanupPromise;
    cleanupPromise = (async () => {
      closed = true;
      abortController.abort();
      if (iterator?.return !== undefined) {
        try {
          await iterator.return();
        } catch {
          // Stream may already be closed.
        }
      }
      await options.onClose?.();
    })();
    return cleanupPromise;
  };

  const done = (async () => {
    const decoder = new TextDecoder();
    let buffer = "";
    iterator = input[Symbol.asyncIterator]();

    const processLine = async (rawLine: string): Promise<void> => {
      const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
      if (line.trim().length === 0) return;
      const response = await handler.handleRawJson(line, signal);
      if (response !== null && !closed) {
        output(`${JSON.stringify(response)}\n`);
      }
    };

    try {
      while (!closed && !signal.aborted) {
        const step = await iterator.next();
        if (step.done) break;
        const chunk = typeof step.value === "string" ? step.value : decoder.decode(step.value, { stream: true });
        buffer += chunk;

        let newlineIndex = buffer.indexOf("\n");
        while (newlineIndex >= 0 && !closed && !signal.aborted) {
          const line = buffer.slice(0, newlineIndex);
          buffer = buffer.slice(newlineIndex + 1);
          await processLine(line);
          newlineIndex = buffer.indexOf("\n");
        }
      }
      buffer += decoder.decode();
      if (!closed && !signal.aborted && buffer.trim().length > 0) {
        await processLine(buffer);
      }
    } finally {
      await finalize();
    }
  })();

  return {
    done,
    close: finalize,
  };
}

function jsonResponse(status: number, body: unknown, extraHeaders?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      ...extraHeaders,
    },
  });
}

/**
 * Starts a loopback-only HTTP MCP server enforcing:
 * - strictly `127.0.0.1` bind host
 * - non-empty Bearer token verified in constant time (`401`)
 * - strict loopback `Origin` and `Host` validation (`403`)
 * - clean idempotent `close()` with zero leaked handles
 */
export function startMcpHttpServer(handler: McpHandler, options: McpHttpServerOptions): McpHttpServer {
  const host = options.host ?? LOOPBACK_HOST;
  if (!isAllowedLoopbackHost(host)) {
    throw new OvisError({
      kind: "usage",
      code: "non_loopback_host",
      message: `Refusing to bind MCP HTTP server to non-loopback host "${host}". Only "${LOOPBACK_HOST}" is allowed.`,
      hint: `Omit --host or pass --host ${LOOPBACK_HOST}.`,
      details: { host },
    });
  }
  if (!Number.isInteger(options.port) || options.port < 0 || options.port > 65535) {
    throw new OvisError({
      kind: "usage",
      code: "invalid_port",
      message: `Invalid MCP HTTP port: ${options.port}. Expected an integer between 0 and 65535.`,
    });
  }
  if (options.token.trim().length === 0) {
    throw new OvisError({
      kind: "usage",
      code: "missing_token_env",
      message: "MCP HTTP server requires a non-empty Bearer token.",
    });
  }

  const hmacKey = randomBytes(32);
  const shutdownController = new AbortController();

  const server = Bun.serve({
    hostname: LOOPBACK_HOST,
    port: options.port,
    async fetch(request: Request): Promise<Response> {
      const origin = request.headers.get("origin");
      if (origin !== null && !isLoopbackOrigin(origin)) {
        return jsonResponse(403, {
          error: {
            kind: "forbidden",
            code: "non_loopback_origin",
            message: "Cross-origin requests from non-loopback origins are forbidden.",
          },
        });
      }

      const hostHeader = request.headers.get("host");
      if (hostHeader !== null && !isLoopbackHostHeader(hostHeader)) {
        return jsonResponse(403, {
          error: {
            kind: "forbidden",
            code: "non_loopback_host",
            message: "Requests targeting non-loopback Host headers are forbidden.",
          },
        });
      }

      if (!timingSafeBearerMatch(request.headers.get("authorization"), options.token, hmacKey)) {
        return jsonResponse(
          401,
          {
            error: {
              kind: "unauthorized",
              code: "unauthorized",
              message: "Missing or invalid Bearer token.",
            },
          },
          { "www-authenticate": 'Bearer realm="ovis-mcp"' },
        );
      }

      const url = new URL(request.url);
      if (url.pathname !== "/" && url.pathname !== "/mcp") {
        return jsonResponse(404, {
          error: {
            kind: "not_found",
            code: "not_found",
            message: `Unknown MCP endpoint "${url.pathname}". Use POST / or POST /mcp.`,
          },
        });
      }

      if (request.method !== "POST") {
        return jsonResponse(
          405,
          {
            error: {
              kind: "usage",
              code: "method_not_allowed",
              message: `Method ${request.method} is not allowed. Use POST.`,
            },
          },
          { allow: "POST" },
        );
      }

      const contentLength = request.headers.get("content-length");
      if (contentLength !== null) {
        const declared = Number(contentLength);
        if (Number.isFinite(declared) && declared > MAX_HTTP_BODY_BYTES) {
          return jsonResponse(413, {
            error: {
              kind: "usage",
              code: "payload_too_large",
              message: `Request body exceeds ${MAX_HTTP_BODY_BYTES} bytes.`,
            },
          });
        }
      }

      const bodyBytes = new Uint8Array(await request.arrayBuffer());
      if (bodyBytes.byteLength > MAX_HTTP_BODY_BYTES) {
        return jsonResponse(413, {
          error: {
            kind: "usage",
            code: "payload_too_large",
            message: `Request body exceeds ${MAX_HTTP_BODY_BYTES} bytes.`,
          },
        });
      }

      const text = new TextDecoder().decode(bodyBytes);
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        return jsonResponse(400, rpcError(null, -32700, "Parse error: invalid JSON."));
      }

      const requestSignal = AbortSignal.any([request.signal, shutdownController.signal]);
      const response = await handler.handleMessage(parsed, requestSignal);
      if (response === null) {
        return new Response(null, { status: 202, headers: { "cache-control": "no-store" } });
      }
      return jsonResponse(200, response);
    },
  });

  let closePromise: Promise<void> | undefined;
  const close = async (): Promise<void> => {
    if (closePromise !== undefined) return closePromise;
    closePromise = (async () => {
      shutdownController.abort();
      await server.stop(true);
      await options.onClose?.();
    })();
    return closePromise;
  };

  const boundPort = server.port ?? options.port;
  return {
    url: `http://${LOOPBACK_HOST}:${boundPort}/mcp`,
    port: boundPort,
    host: LOOPBACK_HOST,
    close,
  };
}

function readNextFlagValue(args: readonly string[], index: number, flag: string, inlineValue?: string): { value: string; nextIndex: number } {
  if (inlineValue !== undefined) {
    return { value: inlineValue, nextIndex: index };
  }
  const next = args[index + 1];
  if (next === undefined) {
    throw new OvisError({
      kind: "usage",
      code: "missing_argument",
      message: `Flag ${flag} requires a value.`,
    });
  }
  return { value: next, nextIndex: index + 1 };
}

function splitCsvPatterns(raw: string, flag: string): string[] {
  const parts = raw
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  if (parts.length === 0) {
    throw new OvisError({
      kind: "usage",
      code: "invalid_arguments",
      message: `${flag} requires at least one non-empty tool name or prefix pattern.`,
    });
  }
  return parts;
}

/** Parses and validates `ovis mcp` CLI flags and security invariants. */
export function parseMcpArgs(argv: readonly string[], env: CliEnv = process.env): ParsedMcpArgs {
  let stdio = false;
  let http = false;
  let host: string | undefined;
  let portRaw: string | undefined;
  let tokenEnv: string | undefined;
  let url: string | undefined;
  let ovisTokenEnv: string | undefined;
  let ovisDeviceTokenEnv: string | undefined;
  let readOnly = false;
  const only: string[] = [];
  const exclude: string[] = [];

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]!;
    const eq = token.indexOf("=");
    const name = eq > 0 ? token.slice(0, eq) : token;
    const inlineValue = eq > 0 ? token.slice(eq + 1) : undefined;

    switch (name) {
      case "--stdio":
        if (inlineValue !== undefined) {
          throw new OvisError({ kind: "usage", code: "invalid_arguments", message: "--stdio does not take a value." });
        }
        stdio = true;
        break;
      case "--http":
        if (inlineValue !== undefined) {
          throw new OvisError({ kind: "usage", code: "invalid_arguments", message: "--http does not take a value." });
        }
        http = true;
        break;
      case "--host": {
        const res = readNextFlagValue(argv, i, "--host", inlineValue);
        host = res.value;
        i = res.nextIndex;
        break;
      }
      case "--port": {
        const res = readNextFlagValue(argv, i, "--port", inlineValue);
        portRaw = res.value;
        i = res.nextIndex;
        break;
      }
      case "--token-env": {
        const res = readNextFlagValue(argv, i, "--token-env", inlineValue);
        tokenEnv = res.value;
        i = res.nextIndex;
        break;
      }
      case "--url": {
        const res = readNextFlagValue(argv, i, "--url", inlineValue);
        url = res.value;
        i = res.nextIndex;
        break;
      }
      case "--ovis-token-env": {
        const res = readNextFlagValue(argv, i, "--ovis-token-env", inlineValue);
        ovisTokenEnv = res.value;
        i = res.nextIndex;
        break;
      }
      case "--ovis-device-token-env": {
        const res = readNextFlagValue(argv, i, "--ovis-device-token-env", inlineValue);
        ovisDeviceTokenEnv = res.value;
        i = res.nextIndex;
        break;
      }
      case "--read-only":
        if (inlineValue !== undefined) {
          throw new OvisError({ kind: "usage", code: "invalid_arguments", message: "--read-only does not take a value." });
        }
        readOnly = true;
        break;
      case "--only": {
        const res = readNextFlagValue(argv, i, "--only", inlineValue);
        only.push(...splitCsvPatterns(res.value, "--only"));
        i = res.nextIndex;
        break;
      }
      case "--exclude": {
        const res = readNextFlagValue(argv, i, "--exclude", inlineValue);
        exclude.push(...splitCsvPatterns(res.value, "--exclude"));
        i = res.nextIndex;
        break;
      }
      default:
        throw new OvisError({
          kind: "usage",
          code: "unknown_option",
          message: `Unknown argument "${token}" for ovis mcp.`,
          hint: "Run `ovis mcp --help` for supported flags.",
        });
    }
  }

  if (stdio && http) {
    throw new OvisError({
      kind: "usage",
      code: "conflicting_transport",
      message: "Specify at most one of --stdio or --http.",
    });
  }

  const mode: "stdio" | "http" = http ? "http" : "stdio";
  const resolvedHost = host ?? LOOPBACK_HOST;
  let port: number | undefined;
  let httpToken: string | undefined;

  if (mode === "stdio") {
    if (portRaw !== undefined || host !== undefined || tokenEnv !== undefined) {
      throw new OvisError({
        kind: "usage",
        code: "invalid_arguments",
        message: "--port, --host, and --token-env are only valid with --http.",
      });
    }
  } else {
    if (!isAllowedLoopbackHost(resolvedHost)) {
      throw new OvisError({
        kind: "usage",
        code: "non_loopback_host",
        message: `Refusing to bind MCP HTTP server to non-loopback host "${resolvedHost}". Only "${LOOPBACK_HOST}" is allowed.`,
        hint: `Omit --host or pass --host ${LOOPBACK_HOST}.`,
        details: { host: resolvedHost },
      });
    }
    if (portRaw === undefined) {
      throw new OvisError({
        kind: "usage",
        code: "missing_argument",
        message: "--http requires --port <n>.",
      });
    }
    const parsedPort = Number(portRaw);
    if (!Number.isInteger(parsedPort) || parsedPort < 0 || parsedPort > 65535 || portRaw.trim().length === 0) {
      throw new OvisError({
        kind: "usage",
        code: "invalid_port",
        message: `Invalid --port value "${portRaw}". Expected an integer between 0 and 65535.`,
      });
    }
    port = parsedPort;

    if (tokenEnv === undefined || tokenEnv.trim().length === 0) {
      throw new OvisError({
        kind: "usage",
        code: "missing_token_env",
        message: "--http requires --token-env <ENV> naming a non-empty environment variable.",
        hint: "Export an authentication secret and pass --token-env MY_MCP_TOKEN.",
      });
    }
    const secret = env[tokenEnv.trim()];
    if (secret === undefined || secret.trim().length === 0) {
      throw new OvisError({
        kind: "usage",
        code: "missing_token_env",
        message: `Environment variable "${tokenEnv.trim()}" referenced by --token-env is unset or empty.`,
        hint: `Set ${tokenEnv.trim()} to a non-empty secret token before starting --http mode.`,
        details: { envVar: tokenEnv.trim() },
      });
    }
    httpToken = secret;
  }

  const connection = resolveOvisConnection(
    {
      ...(url !== undefined ? { url } : {}),
      ...(ovisTokenEnv !== undefined ? { tokenEnv: ovisTokenEnv } : {}),
      ...(ovisDeviceTokenEnv !== undefined ? { deviceTokenEnv: ovisDeviceTokenEnv } : {}),
    },
    env,
  );

  const filter: McpFilterOptions = {
    readOnly,
    ...(only.length > 0 ? { only } : {}),
    ...(exclude.length > 0 ? { exclude } : {}),
  };

  return {
    mode,
    host: resolvedHost,
    ...(port !== undefined ? { port } : {}),
    ...(httpToken !== undefined ? { httpToken } : {}),
    connection,
    filter,
  };
}

/** Runs `ovis mcp ...` until EOF, signal (`SIGINT`/`SIGTERM`), or caller `AbortSignal`. */
export async function runMcpCommand(
  argv: readonly string[],
  deps: McpCommandDeps = {},
): Promise<number> {
  const stdout = deps.stdout ?? ((text: string) => { process.stdout.write(text); });
  const stderr = deps.stderr ?? ((text: string) => { process.stderr.write(text); });

  if (argv.includes("-h") || argv.includes("--help")) {
    stdout(mcpHelp());
    return 0;
  }

  let parsed: ParsedMcpArgs;
  try {
    parsed = parseMcpArgs(argv, deps.env ?? process.env);
  } catch (error) {
    const ovisError = toOvisError(error);
    stderr(`${JSON.stringify({ error: ovisError.toJSON() }, null, 2)}\n`);
    return ovisError.kind === "usage" ? 2 : 1;
  }

  const clientFactory = deps.createClient ?? createOvisClient;
  const client = clientFactory(parsed.connection);
  const handler = createMcpHandler({
    client,
    ...parsed.filter,
  });

  if (parsed.mode === "stdio") {
    const handle = serveMcpStdio(handler, {
      ...(deps.stdin !== undefined ? { input: deps.stdin } : {}),
      output: stdout,
      ...(deps.signal !== undefined ? { signal: deps.signal } : {}),
      onClose: () => client.close(),
    });
    const onSignal = (): void => {
      void handle.close();
    };
    process.on("SIGINT", onSignal);
    process.on("SIGTERM", onSignal);
    try {
      await handle.done;
      return 0;
    } finally {
      process.off("SIGINT", onSignal);
      process.off("SIGTERM", onSignal);
      await handle.close();
    }
  }

  let httpServer: McpHttpServer;
  try {
    httpServer = startMcpHttpServer(handler, {
      host: parsed.host,
      port: parsed.port!,
      token: parsed.httpToken!,
      onClose: () => client.close(),
    });
  } catch (error) {
    await client.close();
    const ovisError = toOvisError(error);
    stderr(`${JSON.stringify({ error: ovisError.toJSON() }, null, 2)}\n`);
    return ovisError.kind === "usage" ? 2 : 1;
  }

  deps.onHttpReady?.(httpServer);
  stderr(`ovis mcp listening on ${httpServer.url} (loopback only)\n`);

  await new Promise<void>((resolve) => {
    let settled = false;
    const finish = (): void => {
      if (settled) return;
      settled = true;
      process.off("SIGINT", finish);
      process.off("SIGTERM", finish);
      deps.signal?.removeEventListener("abort", finish);
      resolve();
    };
    if (deps.signal?.aborted) {
      finish();
      return;
    }
    process.on("SIGINT", finish);
    process.on("SIGTERM", finish);
    deps.signal?.addEventListener("abort", finish, { once: true });
  });

  await httpServer.close();
  return 0;
}

if (import.meta.main) {
  const code = await runMcpCommand(process.argv.slice(2));
  if (code !== 0) process.exit(code);
}
