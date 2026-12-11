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

/** Structured error categories shared across FAP agent links. */
export type OvisErrorKind =
  | "usage"
  | "unauthorized"
  | "forbidden"
  | "not_found"
  | "conflict"
  | "busy"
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
    case "writes_held":
      kind = "conflict";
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
