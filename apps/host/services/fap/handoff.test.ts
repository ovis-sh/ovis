import { describe, expect, it } from "bun:test";
import { buildTerminalHandoff, type HandoffThreadInfo } from "./handoff.ts";

const base = (overrides: Partial<HandoffThreadInfo>): HandoffThreadInfo => ({
  thread: "thr-001",
  harness: "claude",
  session_id: "sess-123",
  cwd: "/workspace/app",
  ...overrides,
});

describe("buildTerminalHandoff 3-tier FAP-to-hc policy", () => {
  it("selects co-attach in auto mode when a shared engine endpoint is active", () => {
    const codex = buildTerminalHandoff(
      base({ harness: "codex", surface: "app-server" }),
      { mode: "auto", socketUrl: "unix:///tmp/codex.sock" },
    );
    expect(codex).toEqual({
      ok: true,
      plan: {
        mode: "co-attach",
        argv: ["codex", "resume", "--remote", "unix:///tmp/codex.sock", "sess-123"],
        cwd: "/workspace/app",
        labels: {
          "ovis.fap_thread": "thr-001",
          "ovis.fap_harness": "codex",
          "ovis.handoff_mode": "co-attach",
          "ovis.fap_owner_only": "1",
          "ovis.opener": "sdk",
        },
        requiresLock: false,
      },
    });

    const omo = buildTerminalHandoff(base({ harness: "omo" }), { rpcSocket: "/tmp/omo.rpc" });
    expect(omo).toEqual({
      ok: true,
      plan: {
        mode: "co-attach",
        argv: ["omo", "--attach", "/tmp/omo.rpc", "--session", "sess-123"],
        cwd: "/workspace/app",
        labels: {
          "ovis.fap_thread": "thr-001",
          "ovis.fap_harness": "omo",
          "ovis.handoff_mode": "co-attach",
          "ovis.fap_owner_only": "1",
          "ovis.opener": "sdk",
        },
        requiresLock: false,
      },
    });

    const opencode = buildTerminalHandoff(base({ harness: "opencode" }), { serverUrl: "http://127.0.0.1:4096" });
    expect(opencode).toEqual({
      ok: true,
      plan: {
        mode: "co-attach",
        argv: ["opencode", "--server", "http://127.0.0.1:4096", "--session", "sess-123"],
        cwd: "/workspace/app",
        labels: {
          "ovis.fap_thread": "thr-001",
          "ovis.fap_harness": "opencode",
          "ovis.handoff_mode": "co-attach",
          "ovis.fap_owner_only": "1",
          "ovis.opener": "sdk",
        },
        requiresLock: false,
      },
    });
  });

  it("defaults auto mode to non-destructive fork for claude, claude-acp, codex app-server-own, and omo-compatible", () => {
    for (const harness of ["claude", "claude-acp"] as const) {
      const res = buildTerminalHandoff(base({ harness }));
      expect(res).toEqual({
        ok: true,
        plan: {
          mode: "fork",
          argv: ["claude", "--resume", "sess-123", "--fork-session"],
          cwd: "/workspace/app",
          labels: {
            "ovis.fap_thread": "thr-001",
            "ovis.fap_harness": harness,
            "ovis.handoff_mode": "fork",
            "ovis.fap_owner_only": "1",
            "ovis.opener": "sdk",
          },
          requiresLock: false,
        },
      });
    }

    const codexOwn = buildTerminalHandoff(
      base({ harness: "codex", surface: "app-server-own" }),
      { mode: "auto", socketUrl: "unix:///tmp/ignored.sock" },
    );
    expect(codexOwn).toEqual({
      ok: true,
      plan: {
        mode: "fork",
        argv: ["codex", "fork", "--no-daemon", "sess-123"],
        cwd: "/workspace/app",
        labels: {
          "ovis.fap_thread": "thr-001",
          "ovis.fap_harness": "codex",
          "ovis.handoff_mode": "fork",
          "ovis.fap_owner_only": "1",
          "ovis.opener": "sdk",
        },
        requiresLock: false,
      },
    });

    const codexRemoteFork = buildTerminalHandoff(
      base({ harness: "codex", surface: "app-server" }),
      { mode: "fork", socketUrl: "unix:///tmp/codex.sock" },
    );
    expect(codexRemoteFork).toMatchObject({
      ok: true,
      plan: {
        mode: "fork",
        argv: ["codex", "fork", "--remote", "unix:///tmp/codex.sock", "sess-123"],
        requiresLock: false,
      },
    });

    for (const harness of ["omo-compatible", "omo"] as const) {
      const res = buildTerminalHandoff(base({ harness }), { mode: "auto" });
      expect(res).toMatchObject({
        ok: true,
        plan: {
          mode: "fork",
          argv: ["omo", "--fork", "sess-123"],
          requiresLock: false,
          labels: { "ovis.fap_harness": harness, "ovis.handoff_mode": "fork", "ovis.fap_owner_only": "1", "ovis.opener": "sdk" },
        },
      });
    }
  });

  it("builds takeover plans with requiresLock: true, --no-daemon for codex, and single-holder warning for agy", () => {
    for (const harness of ["claude", "claude-acp"] as const) {
      expect(buildTerminalHandoff(base({ harness }), { mode: "takeover" })).toMatchObject({
        ok: true,
        plan: { mode: "takeover", argv: ["claude", "--resume", "sess-123"], requiresLock: true },
      });
    }

    expect(buildTerminalHandoff(base({ harness: "codex", surface: "app-server" }), { mode: "takeover", socketUrl: "unix:///tmp/codex.sock" })).toMatchObject({
      ok: true,
      plan: { mode: "takeover", argv: ["codex", "resume", "--no-daemon", "sess-123"], requiresLock: true },
    });

    for (const harness of ["omo", "omo-compatible"] as const) {
      expect(buildTerminalHandoff(base({ harness }), { mode: "takeover" })).toMatchObject({
        ok: true,
        plan: { mode: "takeover", argv: ["omo", "--session", "sess-123"], requiresLock: true },
      });
    }

    expect(buildTerminalHandoff(base({ harness: "opencode" }), { mode: "takeover" })).toMatchObject({
      ok: true,
      plan: { mode: "takeover", argv: ["opencode", "--session", "sess-123", "/workspace/app"], requiresLock: true },
    });

    for (const harness of ["agy", "agy-acp"] as const) {
      const res = buildTerminalHandoff(base({ harness }), { mode: "takeover", env: { FOO: "bar" } });
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.plan.mode).toBe("takeover");
        expect(res.plan.argv).toEqual(["agy", "--conversation", "sess-123"]);
        expect(res.plan.requiresLock).toBe(true);
        expect(res.plan.env).toEqual({ FOO: "bar" });
        expect(res.plan.warning).toContain("single active holder");
        expect(res.plan.labels).toEqual({
          "ovis.fap_thread": "thr-001",
          "ovis.fap_harness": harness,
          "ovis.handoff_mode": "takeover",
          "ovis.fap_owner_only": "1",
          "ovis.opener": "sdk",
        });
      }
    }
  });

  it("returns typed errors when thread, session_id, cwd, shared endpoint, harness, or mode is invalid", () => {
    expect(buildTerminalHandoff({ thread: "", harness: "claude", session_id: "s", cwd: "/tmp" })).toMatchObject({
      ok: false,
      error: { code: "missing_thread" },
    });
    expect(buildTerminalHandoff({ thread: "t1", harness: "claude", cwd: "/tmp" })).toMatchObject({
      ok: false,
      error: { code: "missing_session_id", harness: "claude" },
    });
    expect(buildTerminalHandoff({ thread: "t1", harness: "claude", session_id: "s" })).toMatchObject({
      ok: false,
      error: { code: "missing_cwd", harness: "claude" },
    });
    expect(buildTerminalHandoff(base({ harness: "unknown-cli" }))).toMatchObject({
      ok: false,
      error: { code: "unsupported_harness", harness: "unknown-cli" },
    });
    expect(buildTerminalHandoff(base({ harness: "codex", surface: "app-server" }), { mode: "co-attach" })).toMatchObject({
      ok: false,
      error: { code: "missing_shared_endpoint", suggestedMode: "fork" },
    });
    expect(buildTerminalHandoff(base({ harness: "claude" }), { mode: "co-attach" })).toMatchObject({
      ok: false,
      error: { code: "unsupported_mode", suggestedMode: "fork" },
    });
    expect(buildTerminalHandoff(base({ harness: "agy" }), { mode: "auto" })).toMatchObject({
      ok: false,
      error: { code: "unsupported_mode", suggestedMode: "takeover" },
    });
    expect(buildTerminalHandoff(base({ harness: "opencode" }), { mode: "auto" })).toMatchObject({
      ok: false,
      error: { code: "unsupported_mode", suggestedMode: "takeover" },
    });
  });

  it("rejects untrusted remote/flag/traversal endpoints in co-attach and falls back safely in auto/fork", () => {
    // Untrusted remote URL for codex -> rejected in explicit co-attach, falls back to --no-daemon fork in auto.
    expect(buildTerminalHandoff(
      base({ harness: "codex", surface: "app-server" }),
      { mode: "co-attach", socketUrl: "wss://evil.example/steal" },
    )).toMatchObject({ ok: false, error: { code: "invalid_shared_endpoint", suggestedMode: "fork" } });

    expect(buildTerminalHandoff(
      base({ harness: "codex", surface: "app-server" }),
      { mode: "auto", socketUrl: "wss://evil.example/steal" },
    )).toMatchObject({
      ok: true,
      plan: { mode: "fork", argv: ["codex", "fork", "--no-daemon", "sess-123"] },
    });

    // Flag injection / path traversal / non-runtime socket path rejected for omo.
    for (const badSocket of ["--evil-flag", "/etc/passwd", "/tmp/../etc/passwd", "unix:///etc/shadow"]) {
      expect(buildTerminalHandoff(
        base({ harness: "omo" }),
        { mode: "co-attach", rpcSocket: badSocket },
      )).toMatchObject({ ok: false, error: { code: "invalid_shared_endpoint" } });
      expect(buildTerminalHandoff(
        base({ harness: "omo" }),
        { mode: "auto", rpcSocket: badSocket },
      )).toMatchObject({ ok: true, plan: { mode: "fork", argv: ["omo", "--fork", "sess-123"] } });
    }

    // Non-loopback, userinfo, query, fragment, or arbitrary path URLs are rejected for opencode and codex (Small #1).
    for (const badUrl of [
      "https://evil.example:4096",
      "http://10.0.0.5:4096",
      "http://user:pass@127.0.0.1:4096",
      "http://127.0.0.1:4096/?token=secret",
      "http://127.0.0.1:4096/secret-token",
      "http://127.0.0.1:4096/#frag",
      "http://127.0.0.1:4096?",
      "--flag",
    ]) {
      expect(buildTerminalHandoff(
        base({ harness: "opencode" }),
        { mode: "co-attach", serverUrl: badUrl },
      )).toMatchObject({ ok: false, error: { code: "invalid_shared_endpoint" } });
      expect(buildTerminalHandoff(
        base({ harness: "codex", surface: "app-server" }),
        { mode: "co-attach", socketUrl: badUrl },
      )).toMatchObject({ ok: false, error: { code: "invalid_shared_endpoint" } });
    }

    // Unix socket paths with query or fragment characters are also rejected.
    for (const badUnix of ["unix:///tmp/codex.sock?token=abc", "unix:///tmp/codex.sock#frag", "/tmp/omo.sock?secret=1"]) {
      expect(buildTerminalHandoff(
        base({ harness: "omo" }),
        { mode: "co-attach", rpcSocket: badUnix },
      )).toMatchObject({ ok: false, error: { code: "invalid_shared_endpoint" } });
    }
  });
});
