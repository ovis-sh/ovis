/**
 * Bun-only subpath (`@ovis/sdk/local`) for direct connections to a local herdr-core (`hc`) socket
 * without spawning a subprocess or starting a listener.
 */
import { lstatSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, resolve } from "node:path";
import {
  type Channel,
  type ChannelHandlers,
  HcConnection,
  HcError,
  type HcStreamMethod,
  type HcTransport,
  type HelloInfo,
} from "../hc/connection.ts";
import { type CoreSocketOptions, coreSocket, plainSession, sessionSocket } from "../hc/core-socket.ts";
import type { HcMethod, HcMethods } from "../hc/hc-api.generated.ts";
import { connectCoreSocket } from "../hc/socket-transport.ts";
import { OvisError, type OvisErrorKind, assertKnownKeys } from "./errors.ts";
import {
  type FileScopeRequest,
  type FileScopeResolver,
  assertNotSensitivePath,
  hasTraversalSegment,
  isPathWithinRoot,
  isSensitiveFilePath,
  normalizeSlashPath,
} from "./files.ts";

export interface LocalHcOptions {
  /** Explicit Unix socket (or Windows named pipe) path; overrides `session` and environment discovery. */
  readonly socketPath?: string | undefined;
  /** Named hc session (resolves via `sessionSocket`). */
  readonly session?: string | undefined;
  /** Optional environment overrides passed to hc socket discovery. */
  readonly env?: Record<string, string | undefined> | undefined;
  /** Request and hello timeout in milliseconds (defaults to `HcConnection` default). */
  readonly timeoutMs?: number | undefined;
  /** Invoked when the underlying hc line terminates. */
  readonly onEnd?: ((kind: string, message: string) => void) | undefined;
  /** Optional custom transport connector (primarily for testing). */
  readonly connect?: ((socketPath: string) => Promise<HcTransport>) | undefined;
}

export interface LocalHcClient extends AsyncDisposable {
  readonly socketPath: string;
  readonly session: string;
  readonly connection: HcConnection;
  hello(): Promise<HelloInfo>;
  call<M extends HcMethod>(
    method: M,
    params: HcMethods[M]["params"],
    timeoutMs?: number,
    cancel?: AbortSignal,
  ): Promise<HcMethods[M]["result"]>;
  open<M extends HcStreamMethod>(
    method: M,
    params: HcMethods[M]["params"],
    handlers: ChannelHandlers,
    timeoutMs?: number,
  ): Promise<{ result: HcMethods[M]["result"]; channel: Channel }>;
  close(): Promise<void>;
}

const LOCAL_HC_OPTION_KEYS = ["socketPath", "session", "env", "timeoutMs", "onEnd", "connect"] as const;

/** Translates an `HcError` (or unknown error from hc) into a normalized `OvisError`. */
export function fromHcError(error: unknown): OvisError {
  if (error instanceof OvisError) return error;
  if (error instanceof HcError) {
    let kind: OvisErrorKind;
    switch (error.kind) {
      case "not_found":
        kind = "not_found";
        break;
      case "invalid_params":
      case "invalid_arguments":
      case "usage":
        kind = "usage";
        break;
      case "live_core_refused":
      case "permission_denied":
      case "forbidden":
        kind = "forbidden";
        break;
      case "blocked":
      case "conflict":
      case "already_exists":
        kind = "conflict";
        break;
      case "busy":
        kind = "busy";
        break;
      case "unsupported":
        kind = "unsupported";
        break;
      case "timeout":
        kind = "timeout";
        break;
      case "bad_frame":
      case "bad_hello":
        kind = "protocol";
        break;
      case "no_core":
      case "closed":
      case "unavailable":
      case "connection_lost":
        kind = "unreachable";
        break;
      default:
        kind = "internal";
        break;
    }
    return new OvisError({
      kind,
      code: error.kind,
      message: error.message,
      cause: error,
    });
  }
  return new OvisError({
    kind: "internal",
    code: "hc_error",
    message: error instanceof Error ? error.message : String(error),
    cause: error,
  });
}

function validateSessionName(session: string): string {
  const valid = plainSession(session);
  if (valid === null) {
    throw new OvisError({
      kind: "usage",
      code: "invalid_session",
      message: "session must be 1-64 ASCII letters, digits, '.', '_', or '-', and not '.' or '..'.",
    });
  }
  return valid;
}

function resolveSocketTarget(options: LocalHcOptions): { readonly socketPath: string; readonly session: string } {
  const socketOpts: CoreSocketOptions = options.env !== undefined ? { env: options.env } : {};
  if (options.socketPath !== undefined) {
    if (options.socketPath.trim().length === 0) {
      throw new OvisError({
        kind: "usage",
        code: "invalid_socket_path",
        message: "socketPath must be a non-empty string.",
      });
    }
    const session = options.session !== undefined ? validateSessionName(options.session) : "custom";
    return { socketPath: options.socketPath, session };
  }
  if (options.session !== undefined) {
    const validSession = validateSessionName(options.session);
    return { socketPath: sessionSocket(validSession, socketOpts), session: validSession };
  }
  const env = options.env ?? process.env;
  const envSession = env["HC_SESSION"]?.trim();
  if (env["HC_SOCKET"] === undefined && envSession !== undefined && envSession.length > 0) {
    validateSessionName(envSession);
  }
  const discovered = coreSocket(socketOpts);
  return { socketPath: discovered.path, session: discovered.session };
}

/**
 * Connects directly to a running local `herdr-core` (`hc`) socket without spawning any subprocess,
 * completes the framed `hello` handshake, and returns a typed `LocalHcClient`.
 */
export async function connectLocalHc(options: LocalHcOptions = {}): Promise<LocalHcClient> {
  assertKnownKeys(options as unknown as Record<string, unknown>, LOCAL_HC_OPTION_KEYS, "connectLocalHc");
  const { socketPath, session } = resolveSocketTarget(options);
  const connectFn = options.connect ?? connectCoreSocket;

  let transport: HcTransport;
  try {
    transport = await connectFn(socketPath);
  } catch (error) {
    throw fromHcError(error);
  }

  let taken = false;
  const connection = new HcConnection(
    () => {
      if (taken) {
        throw new HcError("closed", "This local hc connection was already closed.");
      }
      taken = true;
      return transport;
    },
    {
      ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
      ...(options.onEnd !== undefined ? { onEnd: options.onEnd } : {}),
    },
  );

  try {
    await connection.hello();
  } catch (error) {
    connection.close();
    throw fromHcError(error);
  }

  const close = async (): Promise<void> => {
    connection.close();
  };

  return {
    socketPath,
    session,
    connection,
    async hello(): Promise<HelloInfo> {
      try {
        return await connection.hello();
      } catch (error) {
        throw fromHcError(error);
      }
    },
    async call<M extends HcMethod>(
      method: M,
      params: HcMethods[M]["params"],
      timeoutMs?: number,
      cancel?: AbortSignal,
    ): Promise<HcMethods[M]["result"]> {
      try {
        return await connection.call(method, params, timeoutMs, cancel);
      } catch (error) {
        throw fromHcError(error);
      }
    },
    async open<M extends HcStreamMethod>(
      method: M,
      params: HcMethods[M]["params"],
      handlers: ChannelHandlers,
      timeoutMs?: number,
    ): Promise<{ result: HcMethods[M]["result"]; channel: Channel }> {
      try {
        return await connection.open(method, params, handlers, timeoutMs);
      } catch (error) {
        throw fromHcError(error);
      }
    },
    close,
    [Symbol.asyncDispose]: close,
  };
}

export interface LocalFileScopeOptions {
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  readonly homeDir?: string | undefined;
}

interface ResolvedDenyContext {
  readonly deniedRoots: readonly string[];
  readonly xdgParents: readonly string[];
  readonly homeDir: string;
}

function tryRealpath(targetPath: string): string | undefined {
  try {
    return realpathSync(targetPath);
  } catch {
    return undefined;
  }
}

function resolveDenyContext(options?: LocalFileScopeOptions): ResolvedDenyContext {
  const env = options?.env ?? process.env;
  const homeDir = options?.homeDir ?? env["HOME"] ?? env["USERPROFILE"] ?? homedir();
  const deniedRoots: string[] = [];
  const xdgParents: string[] = [];

  const pushDenied = (candidate: string | undefined): void => {
    if (candidate === undefined || candidate.trim().length === 0) return;
    const lexical = resolve(candidate);
    deniedRoots.push(lexical);
    const real = tryRealpath(lexical);
    if (real !== undefined && real !== lexical) deniedRoots.push(real);
  };

  pushDenied(env["OVIS_STATE_DIR"]);
  const xdgState = env["XDG_STATE_HOME"]?.trim();
  if (xdgState !== undefined && xdgState.length > 0) {
    const lexical = resolve(xdgState);
    xdgParents.push(lexical);
    const real = tryRealpath(lexical);
    if (real !== undefined && real !== lexical) xdgParents.push(real);
  }
  const xdgConfig = env["XDG_CONFIG_HOME"]?.trim();
  if (xdgConfig !== undefined && xdgConfig.length > 0) {
    const lexical = resolve(xdgConfig);
    xdgParents.push(lexical);
    const real = tryRealpath(lexical);
    if (real !== undefined && real !== lexical) xdgParents.push(real);
  }

  return { deniedRoots, xdgParents, homeDir };
}

function isUnderXdgOvisDir(targetPath: string, xdgParents: readonly string[]): boolean {
  const normalizedTarget = normalizeSlashPath(targetPath);
  for (const parent of xdgParents) {
    const normParent = normalizeSlashPath(parent);
    if (!isPathWithinRoot(normalizedTarget, normParent) || normalizedTarget === normParent) continue;
    const rel = normalizedTarget.slice(normParent.endsWith("/") ? normParent.length : normParent.length + 1);
    const first = rel.split("/")[0]?.toLowerCase() ?? "";
    if (first.startsWith("ovis")) return true;
  }
  return false;
}

function isSensitiveLocalPath(targetPath: string, ctx: ResolvedDenyContext): boolean {
  if (isUnderXdgOvisDir(targetPath, ctx.xdgParents)) return true;
  return isSensitiveFilePath(targetPath, { deniedRoots: ctx.deniedRoots, homeDir: ctx.homeDir });
}

function assertNotSensitiveLocalPath(targetPath: string, ctx: ResolvedDenyContext): void {
  if (isUnderXdgOvisDir(targetPath, ctx.xdgParents)) {
    throw new OvisError({
      kind: "forbidden",
      code: "sensitive_path_denied",
      message: "Access to Ovis state and credential paths is unconditionally denied.",
    });
  }
  assertNotSensitivePath(targetPath, { deniedRoots: ctx.deniedRoots, homeDir: ctx.homeDir });
}

function isWithinAnyRoot(targetPath: string, roots: readonly string[]): boolean {
  return roots.some((root) => isPathWithinRoot(targetPath, root));
}

function nearestExistingAncestorRealpath(targetPath: string): string | undefined {
  let cursor = resolve(targetPath);
  for (let depth = 0; depth < 256; depth += 1) {
    const real = tryRealpath(cursor);
    if (real !== undefined) return real;
    const parent = dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }
  return undefined;
}

/**
 * Validates and canonicalizes explicit `--allow-root` workspace directories using `realpathSync`.
 * Rejects non-existent paths, non-directories, and Ovis state / credential directories.
 */
export function validateAllowedRoots(
  roots: readonly string[],
  options?: LocalFileScopeOptions,
): readonly string[] {
  const ctx = resolveDenyContext(options);
  const canonical: string[] = [];
  const seen = new Set<string>();

  for (const rawRoot of roots) {
    if (typeof rawRoot !== "string" || rawRoot.trim().length === 0 || rawRoot.includes("\0")) {
      throw new OvisError({
        kind: "usage",
        code: "invalid_allowed_root",
        message: "Allowed root must be a non-empty directory path.",
      });
    }
    const resolved = resolve(rawRoot);
    let real: string;
    try {
      real = realpathSync(resolved);
      if (!statSync(real).isDirectory()) {
        throw new OvisError({
          kind: "usage",
          code: "invalid_allowed_root",
          message: "Allowed root must be an existing directory.",
        });
      }
    } catch (error) {
      if (error instanceof OvisError) throw error;
      throw new OvisError({
        kind: "usage",
        code: "invalid_allowed_root",
        message: "Allowed root does not exist or cannot be accessed as a directory.",
        cause: error,
      });
    }
    if (isSensitiveLocalPath(resolved, ctx) || isSensitiveLocalPath(real, ctx)) {
      throw new OvisError({
        kind: "forbidden",
        code: "sensitive_path_denied",
        message: "Allowed root cannot target an Ovis state or credential directory.",
      });
    }
    if (!seen.has(real)) {
      seen.add(real);
      canonical.push(real);
    }
  }

  return canonical;
}

/**
 * Creates a `realpathSync`-backed `FileScopeResolver` that enforces workspace root containment
 * (blocking symlinks escaping roots, `..` traversal, relative paths without root, and all Ovis
 * state folders & credential paths unconditionally).
 */
export function createLocalFileScopeResolver(options?: LocalFileScopeOptions): FileScopeResolver {
  const ctx = resolveDenyContext(options);

  return (request: FileScopeRequest): string => {
    const rawPath = request.rawPath;
    if (typeof rawPath !== "string" || rawPath.trim().length === 0 || rawPath.includes("\0")) {
      throw new OvisError({
        kind: "usage",
        code: "invalid_arguments",
        message: "File path must be a non-empty string without NUL bytes.",
      });
    }
    if (rawPath === "~" || rawPath.startsWith("~/") || rawPath.startsWith("~\\")) {
      throw new OvisError({
        kind: "forbidden",
        code: "path_outside_allowed_roots",
        message: "Home-relative '~' paths are forbidden in workspace-scoped file access.",
      });
    }
    if (hasTraversalSegment(rawPath)) {
      throw new OvisError({
        kind: "forbidden",
        code: "path_outside_allowed_roots",
        message: "Path traversal segments ('..') are forbidden in workspace-scoped file access.",
      });
    }

    const canonicalRoots = validateAllowedRoots(request.allowedRoots, options);
    if (canonicalRoots.length === 0) {
      throw new OvisError({
        kind: "forbidden",
        code: "path_outside_allowed_roots",
        message: "No allowed workspace roots are configured.",
      });
    }

    if (request.kind === "repo_relative") {
      if (isAbsolute(rawPath)) {
        throw new OvisError({
          kind: "forbidden",
          code: "path_outside_allowed_roots",
          message: "Repository diff path must be relative to the scoped repository directory.",
        });
      }
      if (request.baseDir === undefined || request.baseDir.trim().length === 0) {
        throw new OvisError({
          kind: "usage",
          code: "invalid_arguments",
          message: "Repository diff validation requires a scoped base directory.",
        });
      }
      const canonicalBase = tryRealpath(request.baseDir);
      if (canonicalBase === undefined || !isWithinAnyRoot(canonicalBase, canonicalRoots)) {
        throw new OvisError({
          kind: "forbidden",
          code: "path_outside_allowed_roots",
          message: "Repository base directory resolves outside allowed workspace roots.",
        });
      }
      const joined = resolve(canonicalBase, rawPath);
      if (!isPathWithinRoot(joined, canonicalBase) || !isWithinAnyRoot(joined, canonicalRoots)) {
        throw new OvisError({
          kind: "forbidden",
          code: "path_outside_allowed_roots",
          message: "Requested repository path escapes the allowed workspace root.",
        });
      }
      assertNotSensitiveLocalPath(joined, ctx);

      const realTarget = tryRealpath(joined);
      if (realTarget !== undefined) {
        if (!isPathWithinRoot(realTarget, canonicalBase) || !isWithinAnyRoot(realTarget, canonicalRoots)) {
          throw new OvisError({
            kind: "forbidden",
            code: "path_outside_allowed_roots",
            message: "Requested repository path resolves outside allowed workspace roots.",
          });
        }
        assertNotSensitiveLocalPath(realTarget, ctx);
        return normalizeSlashPath(rawPath);
      }

      try {
        if (lstatSync(joined).isSymbolicLink()) {
          throw new OvisError({
            kind: "forbidden",
            code: "path_outside_allowed_roots",
            message: "Symlink target cannot be verified within allowed workspace roots.",
          });
        }
      } catch (error) {
        if (error instanceof OvisError) throw error;
      }

      const ancestor = nearestExistingAncestorRealpath(joined);
      if (ancestor === undefined || !isPathWithinRoot(ancestor, canonicalBase) || !isWithinAnyRoot(ancestor, canonicalRoots)) {
        throw new OvisError({
          kind: "forbidden",
          code: "path_outside_allowed_roots",
          message: "Requested repository path resolves outside allowed workspace roots.",
        });
      }
      assertNotSensitiveLocalPath(ancestor, ctx);
      return normalizeSlashPath(rawPath);
    }

    if (!isAbsolute(rawPath)) {
      throw new OvisError({
        kind: "forbidden",
        code: "path_outside_allowed_roots",
        message: "Workspace-scoped file access requires an absolute path within an allowed root.",
      });
    }

    // Check lexical path first so sensitive paths are rejected immediately without leaking existence.
    assertNotSensitiveLocalPath(rawPath, ctx);

    const realTarget = tryRealpath(rawPath);
    if (realTarget !== undefined) {
      if (!isWithinAnyRoot(realTarget, canonicalRoots)) {
        throw new OvisError({
          kind: "forbidden",
          code: "path_outside_allowed_roots",
          message: "Requested path resolves outside allowed workspace roots.",
        });
      }
      assertNotSensitiveLocalPath(realTarget, ctx);
      if (request.kind === "directory") {
        let isDir = false;
        try {
          isDir = statSync(realTarget).isDirectory();
        } catch {
          isDir = false;
        }
        if (!isDir) {
          throw new OvisError({
            kind: "usage",
            code: "invalid_arguments",
            message: "Requested directory path is not a directory.",
          });
        }
      }
      return realTarget;
    }

    // Reject broken symlinks or paths whose nearest existing ancestor is outside allowed roots or sensitive.
    try {
      if (lstatSync(rawPath).isSymbolicLink()) {
        throw new OvisError({
          kind: "forbidden",
          code: "path_outside_allowed_roots",
          message: "Requested symlink target cannot be verified within allowed workspace roots.",
        });
      }
    } catch (error) {
      if (error instanceof OvisError) throw error;
    }

    const ancestor = nearestExistingAncestorRealpath(rawPath);
    if (ancestor === undefined || !isWithinAnyRoot(ancestor, canonicalRoots)) {
      throw new OvisError({
        kind: "forbidden",
        code: "path_outside_allowed_roots",
        message: "Requested path resolves outside allowed workspace roots.",
      });
    }
    assertNotSensitiveLocalPath(ancestor, ctx);

    throw new OvisError({
      kind: "not_found",
      code: "file_not_found",
      message: "Requested file does not exist.",
    });
  };
}

/** Convenience helper validating a single file path against explicit `allowedRoots` via `realpathSync`. */
export function assertScopedFilePath(
  rawPath: string,
  allowedRoots: readonly string[],
  options?: LocalFileScopeOptions,
): string {
  return createLocalFileScopeResolver(options)({ rawPath, allowedRoots, kind: "file" });
}

export { HcConnection, HcError, coreSocket, sessionSocket, connectCoreSocket };
export type { Channel, ChannelHandlers, CoreSocketOptions, HcMethod, HcMethods, HcStreamMethod, HcTransport, HelloInfo };
