import type { FapError } from "../../../../../packages/fap-link/link.ts";
import type { Unavailable } from "../../../../../packages/fap-link/socket.ts";

/** Why the agent link is unavailable on this host. */
export type LinkUnavailable =
  | { readonly reason: "not_offered" | "app_outdated" | "link_version" | "lost" | "closed" }
  | { readonly reason: Unavailable; readonly detail?: string | undefined };

function asFapError(why: LinkUnavailable): FapError {
  const reason = why.reason === "closed" ? "link_closed" : why.reason;
  const code =
    why.reason === "app_outdated" || why.reason === "link_version" || why.reason === "link_serve_missing"
      ? "unsupported"
      : "device_unavailable";
  return {
    code,
    message: `The agent link is not available here (${reason}).`,
    details: { reason, ...("detail" in why && why.detail !== undefined ? { detail: why.detail } : {}) },
  };
}

export class LinkUnavailableError extends Error {
  readonly error: FapError;
  constructor(readonly why: LinkUnavailable) {
    const error = asFapError(why);
    super(error.message);
    this.name = "LinkUnavailableError";
    this.error = error;
  }
}

/** A stream the host or socket ended with an error, kept whole so a caller can resume after `details.seq`. */
export class StreamEndedError extends Error {
  constructor(readonly error: FapError) {
    super(error.message);
    this.name = "StreamEndedError";
  }
}

/** Structured error categories shared across HTTP host APIs and FAP agent links. */
export type OvisErrorKind =
  | "usage"
  | "unauthorized"
  | "forbidden"
  | "not_found"
  | "conflict"
  | "busy"
  | "writes_held"
  | "unsupported"
  | "unreachable"
  | "timeout"
  | "outcome_unknown"
  | "protocol"
  | "internal";

export interface OvisErrorOptions {
  readonly kind: OvisErrorKind;
  readonly code: string;
  readonly message: string;
  readonly hint?: string | undefined;
  readonly retryable?: boolean | undefined;
  readonly details?: Readonly<Record<string, unknown>> | undefined;
  readonly upstream?: boolean | undefined;
  readonly cause?: unknown;
}

const SAFE_ERROR_CODE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const ALLOWED_LINK_PHASES = new Set(["not_reached", "unanswered"]);
const ALLOWED_LINK_ROUTES = new Set(["socket"]);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function ownProperty(obj: Readonly<Record<string, unknown>>, key: string): unknown {
  return Object.prototype.hasOwnProperty.call(obj, key) ? obj[key] : undefined;
}

function sanitizeCode(raw: unknown, fallback: string): string {
  return typeof raw === "string" && SAFE_ERROR_CODE_RE.test(raw) ? raw : fallback;
}

function defaultRetryable(kind: OvisErrorKind): boolean {
  return kind === "busy" || kind === "unreachable" || kind === "timeout";
}

function safeHttpErrorMessage(status: number, kind: OvisErrorKind, code?: string): string {
  if (code === "feature_disabled") {
    return "This feature is not enabled on the Ovis host.";
  }
  switch (kind) {
    case "unauthorized":
      return `Authentication required (HTTP ${status}).`;
    case "forbidden":
      return `Request forbidden by Ovis host (HTTP ${status}).`;
    case "not_found":
      return `Requested resource was not found (HTTP ${status}).`;
    case "conflict":
      return `Request conflicted with current state (HTTP ${status}).`;
    case "writes_held":
      return `Writes are currently held by the Ovis host (HTTP ${status}).`;
    case "busy":
      return `Ovis host is busy or rate-limited (HTTP ${status}).`;
    case "timeout":
      return `Request timed out (HTTP ${status}).`;
    case "unsupported":
      return `Operation is not supported by this Ovis host (HTTP ${status}).`;
    case "usage":
      return `Request was rejected by the Ovis host (HTTP ${status}).`;
    case "unreachable":
      return `Ovis host or upstream bridge is unavailable (HTTP ${status}).`;
    case "internal":
      return `Ovis host encountered an internal error (HTTP ${status}).`;
    case "outcome_unknown":
      return `Operation outcome is unknown (HTTP ${status}).`;
    case "protocol":
      return `Unexpected HTTP protocol response (${status}).`;
  }
}

function safeKindMessage(kind: OvisErrorKind, code?: string): string {
  switch (kind) {
    case "unauthorized":
      return "Authentication required.";
    case "forbidden":
      return "Operation is forbidden.";
    case "not_found":
      return "Requested resource was not found.";
    case "conflict":
      return "Operation conflicted with current state.";
    case "writes_held":
      return "Writes are currently held.";
    case "busy":
      return "Ovis host is busy; retry shortly.";
    case "timeout":
      return "The operation timed out or was aborted.";
    case "unsupported":
      return "Operation is not supported by this host.";
    case "usage":
      return "Request arguments were rejected.";
    case "unreachable":
      return "Failed to reach the Ovis host.";
    case "outcome_unknown":
      return "Operation outcome is unknown; inspect state before retrying.";
    case "protocol":
      return "Protocol error while communicating with the Ovis host.";
    case "internal":
      return code !== undefined ? `Operation failed (${code}).` : "An internal error occurred.";
  }
}

/** Typed client error carrying machine-readable classification, code, hint, and retryability. */
export class OvisError extends Error {
  readonly kind: OvisErrorKind;
  readonly code: string;
  readonly hint: string | undefined;
  readonly retryable: boolean;
  readonly details: Readonly<Record<string, unknown>> | undefined;
  readonly upstream: boolean;

  constructor(options: OvisErrorOptions) {
    super(options.message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = "OvisError";
    this.kind = options.kind;
    this.code = options.code;
    this.hint = options.hint;
    this.retryable = options.retryable ?? defaultRetryable(options.kind);
    this.details = options.details;
    this.upstream = options.upstream ?? false;
  }
}

export function isOvisError(value: unknown): value is OvisError {
  return value instanceof OvisError;
}

/** Converts a non-2xx HTTP response from the host into a normalized `OvisError`. */
export function fromHttpResponse(status: number, body?: unknown, fallbackMessage?: string): OvisError {
  const record = isPlainRecord(body) ? body : undefined;
  const nestedError = record !== undefined && isPlainRecord(ownProperty(record, "error"))
    ? (ownProperty(record, "error") as Record<string, unknown>)
    : undefined;
  const rawCode =
    (nestedError !== undefined ? ownProperty(nestedError, "code") : undefined) ??
    (record !== undefined ? ownProperty(record, "code") : undefined) ??
    (record !== undefined && typeof ownProperty(record, "error") === "string"
      ? ownProperty(record, "error")
      : undefined);
  const code = sanitizeCode(rawCode, `http_${status}`);

  let kind: OvisErrorKind;
  if (status === 401) {
    kind = "unauthorized";
  } else if (status === 403) {
    kind = code === "feature_disabled" ? "unsupported" : "forbidden";
  } else if (status === 404) {
    kind = "not_found";
  } else if (status === 408 || status === 504) {
    kind = "timeout";
  } else if (status === 409) {
    kind = code === "writes_held" ? "writes_held" : "conflict";
  } else if (status === 429) {
    kind = "busy";
  } else if (status === 400 || status === 422) {
    kind = "usage";
  } else if (status === 501) {
    kind = "unsupported";
  } else if (status === 502 || status === 503) {
    kind = code === "busy" ? "busy" : "unreachable";
  } else if (status >= 500) {
    kind = "internal";
  } else {
    kind = "protocol";
  }

  return new OvisError({
    kind,
    code,
    message: fallbackMessage ?? safeHttpErrorMessage(status, kind, code),
    retryable: defaultRetryable(kind),
    details: { status },
    upstream: true,
  });
}

/** Converts a FAP `FapError` payload into a normalized `OvisError` with allowlisted metadata only. */
export function fromFapError(error: FapError, fallbackKind?: OvisErrorKind): OvisError {
  const rawDetails = isPlainRecord(error.details) ? error.details : undefined;
  const rawReason = rawDetails !== undefined ? ownProperty(rawDetails, "reason") : undefined;
  const reason = typeof rawReason === "string" && SAFE_ERROR_CODE_RE.test(rawReason) ? rawReason : undefined;
  const rawLinkInfo = rawDetails !== undefined ? ownProperty(rawDetails, "link") : undefined;
  const linkInfo = isPlainRecord(rawLinkInfo) ? rawLinkInfo : undefined;
  const rawPhase = linkInfo !== undefined ? ownProperty(linkInfo, "phase") : undefined;
  const phase = typeof rawPhase === "string" && ALLOWED_LINK_PHASES.has(rawPhase) ? rawPhase : undefined;
  const rawRoute = linkInfo !== undefined ? ownProperty(linkInfo, "route") : undefined;
  const route = typeof rawRoute === "string" && ALLOWED_LINK_ROUTES.has(rawRoute) ? rawRoute : undefined;

  let kind: OvisErrorKind;
  let retryable: boolean | undefined;

  switch (error.code) {
    case "invalid_arguments":
    case "ambiguous_target":
    case "model_not_found":
    case "model_ambiguous":
    case "thinking_level_unsupported":
    case "message_too_large":
      kind = "usage";
      break;
    case "scope_denied":
      kind = "forbidden";
      break;
    case "not_found":
      kind = "not_found";
      break;
    case "alias_taken":
    case "name_conflict":
    case "cursor_stale":
    case "idempotency_conflict":
    case "expected_turn_mismatch":
    case "driver_changed":
    case "already_answered":
    case "closed":
      kind = "conflict";
      break;
    case "writes_held":
      kind = "writes_held";
      break;
    case "unsupported":
    case "approval_unavailable":
      kind = "unsupported";
      break;
    case "harness_unavailable":
    case "device_unavailable": {
      if (reason === "protocol_error") {
        kind = "protocol";
        retryable = false;
      } else if (phase === "unanswered" && (reason === "aborted" || reason === "link_lost")) {
        kind = "outcome_unknown";
        retryable = false;
      } else if (reason === "busy") {
        kind = "busy";
        retryable = true;
      } else if (reason === "timeout") {
        kind = "timeout";
        retryable = true;
      } else if (reason === "too_large") {
        kind = "usage";
        retryable = false;
      } else if (
        reason === "app_outdated" ||
        reason === "link_version" ||
        reason === "link_serve_missing" ||
        reason === "not_offered"
      ) {
        kind = "unsupported";
        retryable = false;
      } else {
        kind = fallbackKind ?? "unreachable";
        retryable =
          reason !== "not_installed" &&
          reason !== "bad_command" &&
          reason !== "runtime_missing" &&
          reason !== "link_closed";
      }
      break;
    }
  }

  const safeCode = sanitizeCode(error.code, "fap_error");
  const safeDetails: Record<string, unknown> = {};
  if (reason !== undefined) safeDetails["reason"] = reason;
  if (phase !== undefined || route !== undefined) {
    safeDetails["link"] = {
      ...(phase !== undefined ? { phase } : {}),
      ...(route !== undefined ? { route } : {}),
    };
  }

  return new OvisError({
    kind,
    code: safeCode,
    message: safeKindMessage(kind, safeCode),
    retryable,
    details: Object.keys(safeDetails).length > 0 ? safeDetails : undefined,
    upstream: true,
  });
}

/** Normalizes any thrown error into an `OvisError`. */
export function toOvisError(
  error: unknown,
  fallbackKind: OvisErrorKind = "internal",
  fallbackCode = "internal_error",
): OvisError {
  if (error instanceof OvisError) return error;
  if (error instanceof Error) {
    if (error.name === "AbortError" || error.name === "TimeoutError") {
      return new OvisError({
        kind: "timeout",
        code: error.name === "TimeoutError" ? "timeout" : "aborted",
        message: error.name === "TimeoutError" ? "The operation timed out." : "The operation was aborted.",
        retryable: true,
        cause: error,
      });
    }
    return new OvisError({
      kind: fallbackKind,
      code: fallbackCode,
      message: safeKindMessage(fallbackKind, fallbackCode),
      upstream: true,
      cause: error,
    });
  }
  return new OvisError({
    kind: fallbackKind,
    code: fallbackCode,
    message: safeKindMessage(fallbackKind, fallbackCode),
    upstream: true,
    cause: error,
  });
}
