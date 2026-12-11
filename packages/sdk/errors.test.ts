import { describe, expect, it } from "bun:test";
import {
  OvisError,
  assertKnownKeys,
  fromFapError,
  fromHttpError,
  isOvisError,
  toOvisError,
} from "./errors.ts";

describe("OvisError", () => {
  it("sets structured fields, default retryability, and JSON serialization", () => {
    const busy = new OvisError({
      kind: "busy",
      code: "rate_limited",
      message: "Try again shortly.",
      hint: "Wait 5s",
      details: { retryAfter: 5 },
    });
    expect(isOvisError(busy)).toBe(true);
    expect(isOvisError(new Error("plain"))).toBe(false);
    expect(busy.name).toBe("OvisError");
    expect(busy.retryable).toBe(true);
    expect(busy.toJSON()).toEqual({
      kind: "busy",
      code: "rate_limited",
      message: "Try again shortly.",
      hint: "Wait 5s",
      retryable: true,
      details: { retryAfter: 5 },
    });

    const usage = new OvisError({ kind: "usage", code: "bad_arg", message: "Missing value." });
    expect(usage.retryable).toBe(false);
    expect(usage.toJSON()).toEqual({
      kind: "usage",
      code: "bad_arg",
      message: "Missing value.",
      retryable: false,
    });
  });

  it("assertKnownKeys rejects unknown options and names valid options", () => {
    expect(() => assertKnownKeys({ a: 1, b: 2 }, ["a", "b", "c"], "demo")).not.toThrow();
    try {
      assertKnownKeys({ a: 1, bogus: true, extra: 2 }, ["a", "b"], "demo.call");
      throw new Error("expected assertKnownKeys to throw");
    } catch (error) {
      expect(isOvisError(error)).toBe(true);
      if (!isOvisError(error)) return;
      expect(error.kind).toBe("usage");
      expect(error.code).toBe("unknown_option");
      expect(error.message).toContain("bogus");
      expect(error.message).toContain("extra");
      expect(error.message).toContain("a, b");
      expect(error.retryable).toBe(false);
    }
  });

  it("fromHttpError maps HTTP status codes and Ovis error bodies cleanly", () => {
    const unauthorized = fromHttpError(401, { error: { code: "unauthorized", message: "Token required" } });
    expect(unauthorized.kind).toBe("unauthorized");
    expect(unauthorized.code).toBe("unauthorized");
    expect(unauthorized.message).toBe("Token required");
    expect(unauthorized.retryable).toBe(false);

    const forbidden = fromHttpError(403, { error: { code: "read_only", message: "Watch only" } });
    expect(forbidden.kind).toBe("forbidden");
    expect(forbidden.code).toBe("read_only");

    const notFound = fromHttpError(404, { error: { code: "not_found", message: "No such pane" } });
    expect(notFound.kind).toBe("not_found");

    const conflict = fromHttpError(409, { error: { code: "stale_revision", message: "Changed", revision: "abc" } });
    expect(conflict.kind).toBe("conflict");
    expect(conflict.details).toEqual({ status: 409, revision: "abc" });

    const held = fromHttpError(409, { error: { code: "writes_held", message: "Writes held by terminal" } });
    expect(held.kind).toBe("writes_held");

    const unsupported = fromHttpError(501, { error: { code: "unsupported_platform", message: "Linux only" } });
    expect(unsupported.kind).toBe("unsupported");

    const badReq = fromHttpError(400, { error: { code: "invalid_lines", message: "Bad lines" } });
    expect(badReq.kind).toBe("usage");

    const timeout = fromHttpError(504, "Gateway Timeout");
    expect(timeout.kind).toBe("timeout");
    expect(timeout.retryable).toBe(true);

    const busy = fromHttpError(503, { error: { code: "busy", message: "Too many sockets" } });
    expect(busy.kind).toBe("busy");
    expect(busy.retryable).toBe(true);

    const unreachable = fromHttpError(502, { error: { code: "bridge_down", message: "Offline" } });
    expect(unreachable.kind).toBe("unreachable");
    expect(unreachable.retryable).toBe(true);

    const internal = fromHttpError(500, null);
    expect(internal.kind).toBe("internal");
    expect(internal.retryable).toBe(false);
  });

  it("fromFapError maps FAP error codes, next_action hints, and unanswered phases", () => {
    const usage = fromFapError({ code: "model_not_found", message: "No such model", next_action: "Call models" });
    expect(usage.kind).toBe("usage");
    expect(usage.hint).toBe("Call models");

    expect(fromFapError({ code: "scope_denied", message: "Denied" }).kind).toBe("forbidden");
    expect(fromFapError({ code: "not_found", message: "Missing" }).kind).toBe("not_found");
    expect(fromFapError({ code: "cursor_stale", message: "Stale" }).kind).toBe("conflict");
    expect(fromFapError({ code: "writes_held", message: "Held" }).kind).toBe("writes_held");
    expect(fromFapError({ code: "unsupported", message: "Nope" }).kind).toBe("unsupported");

    const outcomeUnknown = fromFapError({
      code: "device_unavailable",
      message: "Lost before reply",
      details: { reason: "link_lost", link: { phase: "unanswered", route: "socket" } },
    });
    expect(outcomeUnknown.kind).toBe("outcome_unknown");
    expect(outcomeUnknown.retryable).toBe(false);

    const busy = fromFapError({
      code: "device_unavailable",
      message: "Busy",
      details: { reason: "busy" },
    });
    expect(busy.kind).toBe("busy");
    expect(busy.retryable).toBe(true);

    const outdated = fromFapError({
      code: "device_unavailable",
      message: "Update app",
      details: { reason: "app_outdated" },
    });
    expect(outdated.kind).toBe("unsupported");
    expect(outdated.retryable).toBe(false);
  });

  it("toOvisError preserves OvisError and normalizes AbortError", () => {
    const existing = new OvisError({ kind: "not_found", code: "x", message: "missing" });
    expect(toOvisError(existing)).toBe(existing);

    const abort = new Error("Aborted");
    abort.name = "AbortError";
    const normalized = toOvisError(abort);
    expect(normalized.kind).toBe("timeout");
    expect(normalized.code).toBe("aborted");
  });
});
