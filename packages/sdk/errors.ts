import type { FapError } from "../fap-link/link.ts";

/** Structured error categories shared across HTTP host APIs, FAP agent links, and local hc connections. */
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
  readonly cause?: unknown;
}

export interface SerializedOvisError {
  readonly kind: OvisErrorKind;
  readonly code: string;
  readonly message: string;
  readonly hint?: string;
  readonly retryable: boolean;
  readonly details?: Readonly<Record<string, unknown>>;
}

function defaultRetryable(kind: OvisErrorKind): boolean {
  return kind === "busy" || kind === "unreachable" || kind === "timeout";
}

/** Typed SDK error carrying stable machine-readable classification, code, hint, and retryability. */
export class OvisError extends Error {
  readonly kind: OvisErrorKind;
  readonly code: string;
  readonly hint: string | undefined;
  readonly retryable: boolean;
  readonly details: Readonly<Record<string, unknown>> | undefined;

  constructor(options: OvisErrorOptions) {
    super(options.message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = "OvisError";
    this.kind = options.kind;
    this.code = options.code;
    this.hint = options.hint;
    this.retryable = options.retryable ?? defaultRetryable(options.kind);
    this.details = options.details;
  }

  toJSON(): SerializedOvisError {
    return {
      kind: this.kind,
      code: this.code,
      message: this.message,
      ...(this.hint !== undefined ? { hint: this.hint } : {}),
      retryable: this.retryable,
      ...(this.details !== undefined ? { details: this.details } : {}),
    };
  }
}

export function isOvisError(error: unknown): error is OvisError {
  return error instanceof OvisError;
}

/** Ensures an options or input object contains only keys from `allowed`; throws a `usage` error listing valid options. */
export function assertKnownKeys(
  obj: Readonly<Record<string, unknown>>,
  allowed: readonly string[] | ReadonlySet<string>,
  context: string,
): void {
  const validSet = allowed instanceof Set ? allowed : new Set(allowed);
  const unknown = Object.keys(obj).filter((key) => !validSet.has(key));
  if (unknown.length === 0) return;
  const validList = [...validSet].sort((a, b) => a.localeCompare(b));
  const validLabel = validList.length > 0 ? validList.join(", ") : "(none)";
  throw new OvisError({
    kind: "usage",
    code: "unknown_option",
    message: `Unknown option${unknown.length > 1 ? "s" : ""} for ${context}: ${unknown.join(", ")}. Valid options: ${validLabel}.`,
    hint: validList.length > 0 ? `Use only supported options: ${validLabel}.` : `${context} accepts no options.`,
    retryable: false,
    details: { context, unknown, allowed: validList },
  });
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Converts an HTTP error response status and parsed body into a normalized `OvisError`. */
export function fromHttpError(status: number, body: unknown, fallbackMessage?: string): OvisError {
  let code = `http_${status}`;
  let message = fallbackMessage ?? `Request failed with HTTP ${status}`;
  let hint: string | undefined;
  let details: Record<string, unknown> = { status };

  if (isPlainRecord(body)) {
    const inner = isPlainRecord(body["error"]) ? body["error"] : body;
    if (typeof inner["code"] === "string" && inner["code"].length > 0) code = inner["code"];
    if (typeof inner["message"] === "string" && inner["message"].length > 0) message = inner["message"];
    if (typeof inner["hint"] === "string" && inner["hint"].length > 0) hint = inner["hint"];
    const extra: Record<string, unknown> = { status };
    for (const [key, value] of Object.entries(inner)) {
      if (key !== "code" && key !== "message" && key !== "hint") extra[key] = value;
    }
    details = extra;
  } else if (typeof body === "string" && body.trim().length > 0) {
    message = body.trim();
  }

  let kind: OvisErrorKind;
  if (code === "writes_held") {
    kind = "writes_held";
  } else if (code === "unsupported" || code === "unsupported_platform" || status === 501) {
    kind = "unsupported";
  } else if (code === "timeout" || status === 408 || status === 504) {
    kind = "timeout";
  } else if (code === "busy" || code === "rate_limited" || status === 429) {
    kind = "busy";
  } else if (status === 401) {
    kind = "unauthorized";
  } else if (status === 403) {
    kind = "forbidden";
  } else if (status === 404) {
    kind = "not_found";
  } else if (status === 409) {
    kind = "conflict";
  } else if (status === 400 || status === 405 || status === 413 || status === 415 || status === 422) {
    kind = "usage";
  } else if (status === 502 || status === 503) {
    kind = code === "conversation_read_pending" ? "busy" : "unreachable";
  } else if (status >= 500) {
    kind = "internal";
  } else {
    kind = "protocol";
  }

  return new OvisError({
    kind,
    code,
    message,
    hint,
    retryable: defaultRetryable(kind),
    details,
  });
}

/** Converts a FAP `FapError` payload into a normalized `OvisError`. */
export function fromFapError(error: FapError, fallbackKind?: OvisErrorKind): OvisError {
  const details = error.details;
  const reason = typeof details?.["reason"] === "string" ? details["reason"] : undefined;
  const linkInfo = isPlainRecord(details?.["link"]) ? details["link"] : undefined;
  const phase = typeof linkInfo?.["phase"] === "string" ? linkInfo["phase"] : undefined;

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
      if (phase === "unanswered" && (reason === "aborted" || reason === "link_lost")) {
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
      } else if (reason === "app_outdated" || reason === "link_version" || reason === "link_serve_missing" || reason === "not_offered") {
        kind = "unsupported";
        retryable = false;
      } else {
        kind = fallbackKind ?? "unreachable";
        retryable = reason !== "not_installed" && reason !== "bad_command" && reason !== "runtime_missing" && reason !== "link_closed";
      }
      break;
    }
  }

  return new OvisError({
    kind,
    code: error.code,
    message: error.message,
    hint: error.next_action,
    retryable,
    details,
  });
}

/** Normalizes any thrown error into an `OvisError`. */
export function toOvisError(error: unknown, fallbackKind: OvisErrorKind = "internal", fallbackCode = "internal_error"): OvisError {
  if (error instanceof OvisError) return error;
  if (error instanceof Error) {
    if (error.name === "AbortError" || error.name === "TimeoutError") {
      return new OvisError({
        kind: "timeout",
        code: error.name === "TimeoutError" ? "timeout" : "aborted",
        message: error.message || "The operation was aborted.",
        retryable: true,
        cause: error,
      });
    }
    return new OvisError({
      kind: fallbackKind,
      code: fallbackCode,
      message: error.message || fallbackCode,
      cause: error,
    });
  }
  return new OvisError({
    kind: fallbackKind,
    code: fallbackCode,
    message: String(error),
    cause: error,
  });
}
