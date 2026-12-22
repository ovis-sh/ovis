import { describe, expect, it } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { codexScreenParts } from "./codex-screen-match.ts";
import { windowsThreadHolderStatus } from "./codex-held-threads.ts";
import { matchCodexTranscript } from "./codex.ts";

function makeRollout(userText: string, assistantText: string): string {
  return [
    JSON.stringify({
      timestamp: "2026-12-22T12:00:00.000Z",
      type: "response_item",
      payload: { type: "message", role: "user", content: [{ type: "input_text", text: userText }] },
    }),
    JSON.stringify({
      timestamp: "2026-12-22T12:00:05.000Z",
      type: "response_item",
      payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: assistantText }] },
    }),
  ].join("\n");
}

describe("Codex 0.179.0 bulletless reply parsing and Windows matching safety", () => {
  const replyA = "죄송합니다. 처음부터 오비스에서 모델명만 입력하면 실행되고, 키는 자동 저장되고, 설정 이력까지 문서화하는 흐름으로 처리했어야 했습니다.\n\n앞으로는 요청의 최종 목적과 실제 사용 편의성까지 고려해서 한 번에 처리하겠습니다.";
  const replyB = "다른 대화의 충분히 긴 답변입니다. 이 답변은 서로 다른 스레드를 구분하기 위해 완전히 다른 문장으로 구성되어 있으며 최소 길이 기준을 넘깁니다.";
  const indent2 = (text: string) => text.split("\n").map((l) => (l.trim() ? `  ${l}` : "")).join("\n");

  it("splits 0.179.0 two-space indented replies after a blank line as indentedReply", () => {
    const screen = [
      "› 뭐이리 여러번 이야기하게하냐",
      "",
      indent2(replyA),
      "",
      "────────────────────────────────────────",
      "› Ask Codex to do anything",
    ].join("\n");

    const parts = codexScreenParts(screen);
    expect(parts[0]?.prompt).toBe(true);
    expect(parts[1]?.prompt).toBe(false);
    expect(parts[1]?.indentedReply).toBe(true);
  });

  it("keeps wrapped prompt continuation lines (without blank line) inside the prompt", () => {
    const screen = [
      "› 첫 번째 줄이 길어서 자동으로 다음 줄로 넘어간",
      "  사용자 질문의 두 번째 줄입니다",
      "",
      "• 기존 불릿 형식의 답변입니다",
    ].join("\n");

    const parts = codexScreenParts(screen);
    expect(parts[0]?.prompt).toBe(true);
    expect(parts[0]?.text).toContain("두 번째 줄입니다");
    expect(parts[1]?.prompt).toBe(false);
    expect(parts[1]?.indentedReply).toBeUndefined();
  });

  it("matches a 0.179.0 bulletless reply uniquely among multiple rollouts", () => {
    const candidates = [
      { path: "/store/a.jsonl", text: makeRollout("질문 A", replyA) },
      { path: "/store/b.jsonl", text: makeRollout("질문 B", replyB) },
    ];
    const screen = `› 질문 A\n\n${indent2(replyA)}\n\n────────────────────────────────────────\n› Ask Codex to do anything`;

    expect(matchCodexTranscript(screen, candidates, new Set(), new Map(), false, new Set(["/store/a.jsonl", "/store/b.jsonl"]))).toBe("/store/a.jsonl");
  });

  it("matches a 0.179.0 bulletless reply appearing after folded tool output", () => {
    const candidates = [{ path: "/store/a.jsonl", text: makeRollout("질문 A", replyA) }];
    const screen = `› 질문 A\n\n    ▸ Ran 5 commands\n\n${indent2(replyA)}\n\n────────────────────────────────────────\n› Ask Codex to do anything`;

    expect(matchCodexTranscript(screen, candidates)).toBe("/store/a.jsonl");
  });

  it("rejects quoting another conversation's reply inside a multi-paragraph prompt", () => {
    const candidates = [{ path: "/store/a.jsonl", text: makeRollout("질문 A", replyA) }];
    const quotedInPrompt = `› 다른 질문에서 인용합니다\n\n${indent2(replyA)}\n\n────────────────────────────────────────\n› Ask Codex to do anything`;

    expect(matchCodexTranscript(quotedInPrompt, candidates)).toBeNull();
  });

  it("rejects clipped screen showing only 2-space indented reply without preceding prompt (including leading blank lines)", () => {
    const candidates = [{ path: "/store/a.jsonl", text: makeRollout("질문 A", replyA) }];
    const clipped = `${indent2(replyA)}\n\n────────────────────────────────────────\n› Ask Codex to do anything`;
    const clippedWithLeadingBlank = `\n\n${clipped}`;

    expect(matchCodexTranscript(clipped, candidates)).toBeNull();
    expect(matchCodexTranscript(clippedWithLeadingBlank, candidates)).toBeNull();
  });

  it("rejects an unsent multi-paragraph composer draft even if it matches a prompt and reply", () => {
    const candidates = [{ path: "/store/a.jsonl", text: makeRollout("질문 A", replyA) }];
    const unsentDraft = `› 질문 A\n\n${indent2(replyA)}`;
    const unsentDraftWithQueuedNote = `${unsentDraft}\n  ↳ note`;

    expect(matchCodexTranscript(unsentDraft, candidates)).toBeNull();
    expect(matchCodexTranscript(unsentDraftWithQueuedNote, candidates)).toBeNull();
  });

  it("handles CRLF line endings cleanly", () => {
    const candidates = [{ path: "/store/a.jsonl", text: makeRollout("질문 A", replyA) }];
    const indented = replyA.split("\n").map((l) => (l.trim() ? `  ${l}` : "")).join("\r\n");
    const screen = `› 질문 A\r\n\r\n${indented}\r\n\r\n────────────────────────────────────────\r\n› Ask Codex to do anything`;

    expect(matchCodexTranscript(screen, candidates)).toBe("/store/a.jsonl");
  });

  it("never matches an unused start screen or short common reply", () => {
    const candidates = [{ path: "/store/a.jsonl", text: makeRollout("질문 A", replyA) }];
    const startScreen = [
      "╭──────────────────────────────────────────╮",
      "│ >_ OpenAI Codex (v0.179.0)               │",
      "│ model:     gpt-6.3-astra low             │",
      "╰──────────────────────────────────────────╯",
      "",
      "› Ask Codex to do anything",
    ].join("\n");
    expect(matchCodexTranscript(startScreen, candidates)).toBeNull();

    const shortCandidates = [{ path: "/store/short.jsonl", text: makeRollout("확인?", "네, 완료했습니다.") }];
    expect(matchCodexTranscript("› 확인?\n\n  네, 완료했습니다.\n\n› Ask Codex to do anything", shortCandidates)).toBeNull();
  });

  it("classifies Windows writer lock holders, dead locks, RM failures, and table ENOENT accurately", async () => {
    const root = mkdtempSync(join(tmpdir(), "ovis-codex-locks-"));
    try {
      const locksDir = join(root, "thread-writer-locks");
      mkdirSync(locksDir, { recursive: true });
      const id = "01a29dd0-eccd-7f33-ab38-82009dd59fba";
      writeFileSync(join(locksDir, `${id}.lock`), "");

      const unixMs = 1_700_000_000_000;
      const filetime = BigInt(unixMs + 11_644_473_600_000) * 10_000n;
      const daemonRow = {
        pid: 25720,
        parent: 31148,
        path: "C:\\Users\\admin\\.codex\\bin\\codex.exe",
        commandLine: "\"C:\\Users\\admin\\.codex\\bin\\codex.exe\" app-server --managed-daemon",
        started: unixMs,
      };

      // Valid app-server holder
      const ok = await windowsThreadHolderStatus(root, id, async () => [daemonRow], () => [{ pid: 25720, started: filetime }]);
      expect(ok.kind).toBe("holder");

      // Dead/stale lock file (no holders) -> unused
      const dead = await windowsThreadHolderStatus(root, id, async () => [daemonRow], () => []);
      expect(dead.kind).toBe("unused");

      // Missing lock file -> unused
      const missing = await windowsThreadHolderStatus(root, "00000000-0000-0000-0000-000000000000", async () => [daemonRow], () => []);
      expect(missing.kind).toBe("unused");

      // Restart Manager failure -> unverified
      const rmFail = await windowsThreadHolderStatus(root, id, async () => [daemonRow], () => null);
      expect(rmFail.kind).toBe("unverified");

      // Multiple users -> unverified
      const multi = await windowsThreadHolderStatus(root, id, async () => [daemonRow], () => [
        { pid: 25720, started: filetime },
        { pid: 99999, started: filetime },
      ]);
      expect(multi.kind).toBe("unverified");

      // ENOENT thrown by process table lookup must NOT be treated as unused
      const tableEnoent = await windowsThreadHolderStatus(
        root,
        id,
        async () => {
          const err = Object.assign(new Error("table missing"), { code: "ENOENT" });
          throw err;
        },
        () => [{ pid: 25720, started: filetime }],
      );
      expect(tableEnoent.kind).toBe("unverified");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
