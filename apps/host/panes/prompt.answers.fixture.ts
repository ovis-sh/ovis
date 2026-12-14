import { describe, expect, spyOn, test } from "bun:test";
import * as agy from "./agy-selection.ts";
import * as claudeSessions from "../agents/claude/claude-sessions.ts";
import { forgetAbsentClaudePanes } from "../agents/claude/claude-selection.ts";

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InteractivePrompt } from "../../../packages/protocol/protocol.ts";

import { formsAnswered, promptWaitEnded } from "./prompt-askings.ts";

import { handlePromptRequest } from "./prompt.ts";

import { claudeModelList, codexLevels, codexModels, piThinking } from "./prompt.fixture.ts";


export interface Pane {
  agent: string; status: string; screen: string; sent: string[]; onSent?: ((sent: string) => void) | undefined;
  cwd?: string; rollout?: string;
  readDelay?: number;
  onRead?: (() => void) | undefined;
  nextReadFails?: boolean;
  agentUnanswered?: boolean;
  /** what an ANSI read shows instead of `screen`: the pane's viewport, scrolled off its live screen */
  viewport?: string;
  visibleScreen?: string;
  nextRead?: { text: string; delay: number } | undefined;
  replyLostOn?: string | undefined;
  holdSend?: Promise<unknown> | undefined;
  holdRead?: Promise<unknown> | undefined;
  onReadHeld?: (() => void) | undefined;
  more?: number;
  nextSnapshotDelay?: number | undefined;
  root: string;
  omo?: { pid: number; path: string; live: boolean };
  /** an omp pane's omp is stopped behind its shell: herdr still names the pane omp, its foreground is the shell */
  ompStopped?: boolean;
  /** a pi pane's pi has ended: herdr still names the pane pi, its foreground is the shell */
  piGone?: boolean;
  /** a Hermes pane's Hermes is suspended behind its shell (Ctrl+Z): herdr still names the pane hermes, its foreground is the shell */
  hermesStopped?: boolean;
  hermesArgv?: readonly string[];
  /** told of each look at the pane's foreground (pane.process_info), before it is answered */
  onProcessInfo?: (() => void) | undefined;
}

export async function withPane(agent: string, status: string, screen: string, run: (pane: Pane) => Promise<void>): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), "herdr-prompt-answer-"));
  const path = join(root, "herdr.sock");
  const pane: Pane = { agent, status, screen, sent: [], root };
  const owner = agent === "agy" ? spyOn(agy, "agySelection").mockResolvedValue("first") : undefined;
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => undefined);
    let input = "";
    socket.on("data", (chunk) => {
      input += chunk.toString();
      if (!input.includes("\n")) return;
      const request = JSON.parse(input.split("\n")[0]!) as { id: string; method: string; params: { keys?: string[]; text?: string; format?: string; source?: string } };
      const answer = (result: unknown) => socket.end(`${JSON.stringify({ id: request.id, result })}\n`);
      const snapshotDelay = request.method === "session.snapshot" ? pane.nextSnapshotDelay : undefined;
      if (snapshotDelay !== undefined) pane.nextSnapshotDelay = undefined;
      if (request.method === "session.snapshot") return void setTimeout(() => answer({ snapshot: { panes: Array.from({ length: 1 + (pane.more ?? 0) }, (_, index) => ({ pane_id: `p_${index + 1}`, agent: pane.agent, agent_status: pane.status, cwd: pane.cwd, ...(pane.omo ? { agent_session: { agent: "omo", kind: "path", value: pane.omo.path } } : {}) })), layouts: [] } }), snapshotDelay ?? 0);
      if (request.method === "pane.read") {
        pane.onRead?.();
        if (pane.nextReadFails) {
          pane.nextReadFails = false;
          return void socket.destroy();
        }
        const gate = pane.holdRead;
        if (gate) {
          pane.holdRead = undefined;
          const text = request.params.source === "visible" && pane.visibleScreen !== undefined ? pane.visibleScreen : request.params.format === "ansi" ? pane.viewport ?? pane.screen : pane.screen;
          pane.onReadHeld?.();
          return void gate.then(() => answer({ read: { text } }));
        }
        const once = pane.nextRead;
        pane.nextRead = undefined;
        if (once) return void setTimeout(() => answer({ read: { text: once.text } }), once.delay);
        return void setTimeout(() => answer({ read: { text: request.params.source === "visible" && pane.visibleScreen !== undefined ? pane.visibleScreen : request.params.format === "ansi" ? pane.viewport ?? pane.screen : pane.screen } }), pane.readDelay ?? 0);
      }
      if (request.method === "pane.process_info") {
        pane.onProcessInfo?.();
        return answer({ process_info: { foreground_processes: pane.omo?.live ? [{ pid: pane.omo.pid, argv: ["omo"] }]
          : pane.agent === "claude" ? [{ pid: 4321, argv: ["claude"] }]
          : pane.agent === "omp" ? [pane.ompStopped ? { pid: 4100, argv: ["/bin/bash"] } : { pid: 4242, argv: ["omp"] }]
          : pane.agent === "pi" ? [pane.piGone ? { pid: 4100, argv: ["/bin/bash"] } : { pid: 4343, argv: ["node", "/usr/local/bin/pi"] }]
          : pane.agent === "hermes" ? [pane.hermesStopped ? { pid: 4100, argv: ["/bin/zsh"] } : { pid: 4444, argv: pane.hermesArgv ?? ["/usr/local/bin/hermes"] }]
          : pane.agent === "kiro" ? [{ pid: 4545, argv: ["kiro-cli", "chat"] }]
          // a Codex pane runs Codex: its rollout is read only while one does
          : pane.agent === "codex" ? [{ pid: 2147483647, argv: ["/usr/bin/codex"] }] : [] } });
      }
      if (request.method === "pane.get") return answer({ pane: { pane_id: "p_1", agent: pane.agent, agent_status: pane.status } });
      if (request.method === "agent.get" && pane.agentUnanswered) return;
      if (request.method === "agent.get") return answer({ agent: pane.rollout ? { agent_session: { kind: "path", value: pane.rollout } } : {} });
      if (request.method !== "pane.send_keys" && request.method !== "pane.send_text") throw new Error(`unexpected fixture RPC: ${request.method}`);
      let lost = false;
      for (const sent of request.params.keys ?? [`text:${request.params.text}`]) {
        pane.sent.push(sent);
        pane.onSent?.(sent);
        lost ||= sent === pane.replyLostOn;
      }
      if (lost) return void socket.destroy();
      const held = pane.holdSend;
      pane.holdSend = undefined;
      if (held) return void held.then(() => answer({}));
      answer({});
    });
  });
  await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(path, resolve); });
  const previous = process.env["HERDR_SOCKET"];
  process.env["HERDR_SOCKET"] = path;
  formsAnswered.delete("p_1");
  const selection = agent === "claude" ? spyOn(claudeSessions, "claudeForegroundSession").mockResolvedValue(crypto.randomUUID()) : null;
  try { await run(pane); } finally {
    owner?.mockRestore();
    selection?.mockRestore();
    if (selection) forgetAbsentClaudePanes([]);
    if (previous === undefined) delete process.env["HERDR_SOCKET"];
    else process.env["HERDR_SOCKET"] = previous;
    for (const socket of sockets) socket.destroy();
    server.close();
    rmSync(root, { recursive: true, force: true });
  }
}

export async function card(codexHome?: string, paneId = "p_1"): Promise<InteractivePrompt | null> {
  const url = new URL(`http://127.0.0.1/api/pane/prompt?pane_id=${paneId}`);
  return ((await (await handlePromptRequest(new Request(url), url, { codexHome }))!.json()) as { prompt: InteractivePrompt | null }).prompt;
}

export async function answer(promptId: string, choice: { option_index?: number; option_indices?: number[]; custom_text?: string; step_back?: boolean; step_index?: number }, more: { signal?: AbortSignal; codexHome?: string; beforeKey?: () => Promise<void> } = {}): Promise<{ status: number; code?: string | undefined }> {
  const url = new URL("http://127.0.0.1/api/pane/prompt/answer");
  const response = (await handlePromptRequest(new Request(url, { method: "POST", signal: more.signal ?? null, body: JSON.stringify({ pane_id: "p_1", prompt_id: promptId, ...choice }) }), url, { codexHome: more.codexHome, ...(more.beforeKey ? { beforeKey: more.beforeKey } : {}) }))!;
  const body = await response.json() as { error?: { code: string } };
  return { status: response.status, code: body.error?.code };
}



export const omoRule = "─".repeat(100);

export const omoWidget = (box = "❯") => `? Question pending (1 unanswered) · 30m
 QA — Which one?
 [ First ] [ Second ] [ own answer… ]
 enter to answer · /answer · or just type your reply
${omoRule}
${box}
${omoRule}
/tmp/work • main
(😺 OmO Native)
`;

export const omoFormScreen = (at = 0, question = "Which one?", options = ["First", "Second"]) => `${omoRule}
 Ask user · 30m
 → QA    Submit
 ${question}
${options.map((label, i) => ` ${at === i ? "→" : " "} ${i + 1}. ${label}`).join("\n")}
 ${at === options.length ? "→" : " "} Type your own answer...
 Submit (0/1 answered) — Enter advances
 ↑↓ move  1-9 select  space select  enter next  tab next question  c comment  esc cancel
${omoRule}
/tmp/work • main
(😺 OmO Native)
`;

export const omoTypingScreen = (screen: string, text = "") => screen
    .replace(/^.*Type your own answer\.\.\.$/m, () => `   Type your own answer...\n Your answer (enter to save, ↑↓ back to options, esc to discard)\n> ${text}`)
    .replace(/^ ↑↓ move .* esc cancel$/m, " enter save and next  ↑↓ back to options  tab next question  esc discard");

export const omoCall = (id: string, options: { label: string }[] | undefined = [{ label: "First" }, { label: "Second" }]) => JSON.stringify({ type: "message", message: { role: "assistant", stopReason: "toolUse", content: [{ type: "toolCall", id, name: "ask_user_question", arguments: { waitForAnswer: false, questions: [{ header: "QA", question: "Which one?", ...(options ? { options } : {}) }] } }] } }) + "\n";

export async function withOmo(run: (pane: Pane) => Promise<void>, options?: { label: string }[]): Promise<void> {
    await withPane("claude", "working", omoWidget(), async (pane) => {
      const agentDir = join(pane.root, "agent");
      const dir = join(agentDir, "sessions");
      mkdirSync(dir, { recursive: true });
      pane.cwd = pane.root;
      const path = join(dir, "2026-10-06T00-00-00_qa-session-488.jsonl");
      writeFileSync(path, JSON.stringify({ type: "session", id: "qa-session-488", cwd: pane.cwd, timestamp: new Date().toISOString() }) + "\n" + omoCall("q1", options));
      // An inert child supplies a real process environment; all RPCs and session files are fixtures.
      // it says so once it runs: until its exec, /proc shows the parent's environment, without OMO_CODING_AGENT_DIR,
      // and the route would take the pane for pi
      const child = Bun.spawn([process.execPath, "-e", "process.stdout.write('ready\\n'); process.stdin.resume()"], { cwd: pane.cwd, stdin: "pipe", stdout: "pipe", stderr: "ignore", env: { ...process.env, OMO_CODING_AGENT_DIR: agentDir } });
      await child.stdout.getReader().read();
      pane.omo = { pid: child.pid, path, live: true };
      promptWaitEnded("p_1");
      try { await run(pane); }
      finally { child.kill(); await child.exited; }
    });
  }

export const heldRule = "─".repeat(80);

export const heldScreen = (box: string, over = `${" ".repeat(40)}Removed 1 invisible character · review and press Enter to send`) => `
 ▐▛███▜▌   Claude Code v2.1.294
${over}
${heldRule}
${box}
${heldRule}
  [Haiku 4.5] │ project
`;

export const sharedCall = (id: string, questions: { header: string; question: string }[]) => JSON.stringify({ type: "message", message: { role: "assistant", stopReason: "toolUse",
    content: [{ type: "toolCall", id, name: "ask_user_question", arguments: { waitForAnswer: false,
      questions: questions.map((question) => ({ ...question, options: [{ label: "Continue" }, { label: "Cancel" }] })) } }] } }) + "\n";

export const twoShared = sharedCall("actual", [{ header: "QA", question: "Proceed with the build?" }, { header: "QB", question: "Proceed with the deploy?" }]);

export const decoyShared = sharedCall("decoy", [{ header: "Deploy", question: "Deploy now?" }]);

export const clippedSharedForm = `${omoRule}
 \u2192 1. Continue
   2. Cancel
   Type your own answer...
 Submit (0/2 answered) \u2014 Enter advances
 \u2191\u2193 move  1-9 select  space select  enter next  tab next question  c comment  esc cancel
${omoRule}
/tmp/work \u2022 main
(\ud83d\ude3a OmO Native)
`;

export const menu = (rows: string[], at = 0, above = "Conversation interrupted") =>
    `${above}\n\n${rows.map((row, index) => `${index === at ? "›" : " "} ${index + 1}. ${row}`).join("\n")}\n\nPress enter to continue\n`;

export const RESUME = ["Resume the task", "Start over", "Quit"];

export const DELETE = ["Keep the branch", "Delete the branch", "Quit"];

export const gjcSelector = (at = 0, rows = ["OpenAI-compatible", "Anthropic-compatible"]) =>
    `Step 1: Compatibility\n\n${rows.map((row, index) => `${index === at ? "❯" : " "} ${row}`).join("\n")}\n[↑↓ to navigate, Enter to select, Esc to cancel]\n`;

export function moving(pane: Pane, rows: string[], draw: (at: number) => string = (at) => menu(rows, at), start = 0): void {
    let at = start;
    pane.onSent = (sent) => {
      if (sent === "down") at = Math.min(rows.length - 1, at + 1);
      if (sent === "up") at = Math.max(0, at - 1);
      pane.screen = draw(at) + (sent.startsWith("text:") ? `\n${sent.slice(5)}\n` : "");
    };
  }

export const gjcCustomScreen = (at = 0, draft: string | null = null, question = "Which scope?") =>
    `──────────────\n\n${question}\n\n──────────────\n${["Read only", "Other (type your own)", "Ask about these choices"].map((label, index) => `│${at === index ? "" : " "} ${label} │`).join("\n")}\n──────────────\n\n${draft === null ? "↑/↓ select enter esc PgUp/PgDn/Ctrl+u/d: question · Wheel: transcript" : `> ${draft}\n\nenter submit esc back to options ctrl+g external editor PgUp/PgDn: question · Wheel: transcript`}\n\n──────────────\n`;

export async function pastSettle(run: (advance: (ms: number) => void) => Promise<void>): Promise<void> {
    let now = Date.now() + 60_000;
    const clock = spyOn(Date, "now").mockImplementation(() => now);
    try {
      await run((ms) => { now += ms; });
    } finally {
      clock.mockRestore();
    }
  }

export const previewQuestion = (at: number): string => {
    const rows = ["Grid", "List"];
    const box = ["┌──────────────────┐", `│ ${rows[at]!.padEnd(16)} │`, "└──────────────────┘"];
    const option = (row: string, index: number) => `${index === at ? "❯" : " "} ${index + 1}. ${row.padEnd(20)}${box[index] ?? ""}`;
    return `${"─".repeat(80)}\n←  ☐ Layout  ✔ Submit  →\n\nWhich layout?\n\n${rows.map(option).join("\n")}\n${" ".repeat(25)}${box[2]}\n\n${" ".repeat(25)}Notes: press n to add notes\n\n${"─".repeat(80)}\n  Chat about this\n\nEnter to select · ↑/↓ to navigate · n to add notes · Tab to switch questions · Esc to cancel\n`;
  };

export const QUESTION = (rows: string[], at: number) => `
☐ Dataset

Which evaluation dataset should we use?

${rows.map((row, index) => `${index === at ? "❯" : " "} ${index + 1}. ${row}`).join("\n")}
────────────────────────────
  ${rows.length + 1}. Chat about this

Enter to select · ↑/↓ to navigate · Esc to cancel
`;

export const DATASETS = ["LM-O", "YCB-V", "Type something."];

export const editorCases = [
    ["the typed answer is unchanged", (screen: string) => screen, 200],
    ["words were added to the editor", (screen: string) => screen.replace("card words", "card words AND MINE"), 409],
    ["the question closed", () => "❯ an unsent composer draft", 409],
  ] as const;

  describe.each(["q1", "review"] as const)("OmO %s editor", (part) => {
    const recorded = (name: string) => readFileSync(new URL(`../fixtures/question-steps-omo-5.1.51-${name}.txt`, import.meta.url), "utf8");
    const initial = recorded(part);
    const editing = part === "q1" ? recorded("q1-typing").replace("> x\n", ">\n") : initial;
    test.each(editorCases)("verifies typed Enter when %s", async (_, change, status) => {
      await withPane("omo", "blocked", initial, async (pane) => {
        const prompt = (await card())!;
        const open = part === "q1" ? ["backspace", "down", "down", "enter"] : [];
        pane.onSent = (sent) => {
          if (sent === "enter" && pane.sent.length === open.length) pane.screen = editing;
          if (sent === "text:card words") pane.screen = change(editing.replace(/^>$/m, "> card words"));
          if (sent === "enter" && pane.sent.length > open.length) pane.screen = "❯";
        };
        const result = await answer(prompt.id, { custom_text: "card words" });
        expect([result, pane.sent]).toEqual(status === 200
          ? [{ status: 200, code: undefined }, [...open, "text:card words", "enter"]]
          : [{ status: 409, code: "prompt_changed" }, [...open, "text:card words"]]);
      });
    });
  });

export const openCodeWrapped = "a".repeat(108);

export const openCodeEditorCases = [
    ...editorCases.map(([name, change, status]) => [name, change, status, "card words"] as const),
    ["the editor wraps at a dropped space", (screen: string) => screen.replace(`${openCodeWrapped} words`, `${openCodeWrapped} \n  ┃     words`), 200, `${openCodeWrapped} words`],
    ["a wrap splits a word", (screen: string) => screen.replace(`${openCodeWrapped}words`, `${openCodeWrapped}\n  ┃     words`), 200, `${openCodeWrapped}words`],
    ["the textarea shows only its placeholder", (screen: string) => screen, 409, "Type your own answer"],
    ["a different question shows the same typed answer", (screen: string) => screen.replace("Which color do you prefer?", "Which color should I avoid?"), 409, "card words"],
  ] as const;

export const FOOTER = "\n────────────────────────────────────────\n/tmp/app\n0.0%/215k (auto)                                        some-model • medium\n";

export const dialog = (title: string, rows: string[], at: number) =>
    `────────────────────────────────────────\n\n ${title}\n\n${rows.map((row, index) => `${index === at ? " → " : "   "}${row}`).join("\n")}\n ↑↓ navigate  enter select  escape/ctrl+c cancel\n────────────────────────────────────────${FOOTER}`;

export const ALLOW = ["Allow once", "Always allow", "Block"];

  test.skipIf(process.platform === "win32")("refuses a stale Yes when branch output follows OmO usage", async () => {
    const screen = dialog("Allow upload?", ["Yes", "No"], 0) + "TPS 129.5 tok/s. Cache hit 96.8%, 615.2s\n";
    for (const output of ["branch: [--help]", "branch: [deleted]", "branch: ???", "worktree: --help", "branch: dev"]) {
      await withPane("pi", "idle", screen, async (pane) => {
        const prompt = (await card())!;
        expect(prompt.kind).toBe("approval");
        pane.screen += output + "\n";
        expect(await answer(prompt.id, { option_index: 0 })).toEqual({ status: 409, code: "prompt_changed" });
        expect(pane.sent).toEqual([]);
      });
    }
  });

  test.skipIf(process.platform === "win32")("sends Yes for OmO's usage and team rows in order", async () => {
    const select = dialog("Allow upload?", ["Yes", "No"], 0);
    const compact = select.replace(FOOTER, "\n~/project • 7.8K/200K (3.9%) (auto) ...\n");
    const team = "TPS 129.5 tok/s. Cache hit 96.8%, 615.2s\nteam:abc123:omo-\n";
    for (const screen of [select, compact]) {
      await withPane("pi", "idle", screen + team, async (pane) => {
        const prompt = (await card())!;
        expect(prompt.kind).toBe("approval");
        expect(prompt.options.map(option => option.label)).toEqual(["Yes", "No"]);
        expect(await answer(prompt.id, { option_index: 0 })).toMatchObject({ status: 200 });
        expect(pane.sent).toEqual(["enter"]);
      });
    }
  });

export const OMP = (rows: string[], at: number, question = "Which target?") => `
╭─ Ask ───────────────────╮
│ ${question}
├─────────────────────────┤
${rows.map((row, index) => `│${index === at ? "❯" : " "} ○ ${row}`).join("\n")}
├─────────────────────────┤
│ Enter select · n note · ↑/↓ move · Esc cancel
╰─────────────────────────╯
`;

export const TARGETS = ["Jetson Orin", "RK3588", "Other (type your own)"];

export const input = (question: string, typed = "") => `────────────────────────────────────────\n\n ${question}\n\n> ${typed}\n enter submit  escape/ctrl+c cancel\n────────────────────────────────────────${FOOTER}`;

export const CHECKS = (rows: string[], at: number, ticked: number[] = [], question = "Which checks should run?") => `
☐ Checks

${question}

${rows.map((row, index) => `${index === at ? "❯" : " "} ${index + 1}. ${index < rows.length - 1 ? `[${ticked.includes(index) ? "✓" : " "}] ` : ""}${row}`).join("\n")}
────────────────────────────
  ${rows.length + 1}. Chat about this

Enter to select · ↑/↓ to navigate · Esc to cancel
`;

export const KINDS = ["Lint", "Tests", "Type something."];

export const ompPicker = (at: number) => {
    const box = (text: string) => `│ ${text.padEnd(86)} │`;
    const row = (index: number, name: string) => box(`${at === index ? "❯" : " "} ${name}`);
    return [
      `\n╭─ Switch Model ${"─".repeat(73)}╮`, box(" Session-only switch — role models stay unchanged"), box(" 🔍 >"), box(""),
      row(0, "litellm/claude-opus-5-5 ●          1m ◫  $4/20"), box(`  ${"─".repeat(80)}`),
      row(1, "litellm/gpt-6-sol                1.1m ◫  $2/10"), row(2, "litellm/gpt-5.6-sol              1.1m ◫  $4/20"), box(""),
      box("  GPT 6 Sol (LiteLLM) · 1.1m ctx · 128k out"), box(""),
      box("↑/↓ models · ⏎ use for this session · type to search · @ quick roles · ⎋ close"), `╰${"─".repeat(88)}╯\n`,
    ].join("\n");
  };

  describe("moves to a row that is not the cursor's and answers it", () => {
    const rule = "─".repeat(120);
    const omoFooter = `${rule}\n/private/tmp/omo-ask${" ".repeat(74)}[----------] 42K/1M (4.2%)\n${" ".repeat(86)}claude-opus-5-5 · high · OmO 5.1.7\n`;
    const mark = (at: number, row: number, on = "❯") => at === row ? on : " ";
    const cases: { name: string; agent: string; status?: string; rows: number; start?: number; draw: (at: number, ticked: number[]) => string; choice: Parameters<typeof answer>[1]; sent: string[] }[] = [
      {
        name: "omp's permission: Deny", agent: "omp", rows: 2, choice: { option_index: 1 }, sent: ["down", "enter"],
        draw: (at) => `\n╭─ Permission ────────────╮\n│ Allow tool: bash        │\n│ curl -I example.com     │\n│${mark(at, 0)} Approve               │\n│${mark(at, 1)} Deny                  │\n╰─────────────────────────╯\n`,
      },
      {
        name: "omp's question", agent: "omp", rows: 3, choice: { option_index: 1 }, sent: ["down", "enter"],
        draw: (at) => OMP(TARGETS, at),
      },
      {
        name: "omp's multiple choice", agent: "omp", rows: 4, choice: { option_indices: [0, 2] }, sent: ["space", "down", "down", "space", "tab", "enter"],
        draw: (at, ticked) => `\n╭─ Ask ───────────────────╮\n│ Which checks?           │\n├─────────────────────────┤\n${["Lint", "Tests", "Build", "Other (type your own)"].map((row, index) => `│${mark(at, index)} ${ticked.includes(index) ? "☑" : "☐"} ${row}`).join("\n")}\n├─────────────────────────┤\n│ Space/Enter toggle · n note · ↑/↓ move · Tab/←/→ · Esc cancel\n╰─────────────────────────╯\n`,
      },
      {
        name: "Codex's approval", agent: "codex", rows: 3, choice: { option_index: 1 }, sent: ["down", "enter"],
        draw: (at) => `\nWould you like to run the following command?\necho first\n${mark(at, 0, "›")} 1. Yes, proceed\n${mark(at, 1, "›")} 2. Yes, and don't ask again for this command\n${mark(at, 2, "›")} 3. No, cancel\nPress enter to confirm or esc to cancel\n`,
      },
      {
        name: "Codex's question", agent: "codex", rows: 3, choice: { option_index: 1 }, sent: ["down", "enter"],
        draw: (at) => `\nWhich backend?\n\n${mark(at, 0, "›")} 1. CUDA\n${mark(at, 1, "›")} 2. CPU\n${mark(at, 2, "›")} 3. None of the above  Add details in notes (tab).\n\ntab to add notes | enter to submit answer | esc to interrupt\n`,
      },
      {
        name: "Claude's approval, to its last row", agent: "claude", rows: 3, choice: { option_index: 2 }, sent: ["down", "down", "enter"],
        draw: (at) => `\nBash command\n\n  curl -I https://example.com\n  Fetch HTTP headers.\n\nThis command requires approval\n\nDo you want to proceed?\n${mark(at, 0)} 1. Yes\n${mark(at, 1)} 2. Yes, and don’t ask again for: curl *\n${mark(at, 2)} 3. No\n\nEsc to cancel · Tab to amend · ctrl+e to explain\n`,
      },
      {
        name: "Claude's plan", agent: "claude", rows: 4, choice: { option_index: 1 }, sent: ["down", "enter"],
        draw: (at) => `\nReady to code?\n\nHere is Claude's plan:\nAdd a heading to the README file.\n\nClaude has written up a plan and is ready to execute. Would you like to proceed?\n\n${mark(at, 0)} 1. Yes, auto-accept edits\n${mark(at, 1)} 2. Yes, manually approve edits\n${mark(at, 2)} 3. No, refine with Ultraplan on Claude Code on the web\n${mark(at, 3)} 4. Tell Claude what to change\n     shift+tab to approve with this feedback\n`,
      },
      {
        name: "Claude's review of its answers: Cancel", agent: "claude", rows: 2, choice: { option_index: 1 }, sent: ["down", "enter"],
        draw: (at) => `\n←  ☒ Route  ☒ Author  ✔ Submit  →\nReview your answers\n ● Which way should the PR go?\n   → Log in as owner\n ● Who should author the commits?\n   → Repo owner\nReady to submit your answers?\n${mark(at, 0)} 1. Submit answers\n${mark(at, 1)} 2. Cancel\n`,
      },
      {
        name: "Claude's folder-trust check", agent: "claude", rows: 2, choice: { option_index: 1 }, sent: ["down", "enter"],
        draw: (at) => `\n Accessing workspace:\n\n /home/user/projects/new-app\n\n Quick safety check: Is this a project you created or one you trust?\n\n ${mark(at, 0)} No, exit\n ${mark(at, 1)} Yes, I trust this folder\n\n Enter to confirm · Esc to cancel\n`,
      },
      {
        name: "Antigravity's folder trust: Cancel (exit)", agent: "agy", rows: 2, choice: { option_index: 1 }, sent: ["down", "enter"],
        draw: (at) => readFileSync(join(import.meta.dir, "../fixtures/agy-1.5.20-trust.txt"), "utf8")
          .replace("> Yes, I trust this folder\n  No, exit", `${mark(at, 0, ">")} Yes, I trust this folder\n${mark(at, 1, ">")} No, exit`),
      },
      {
        name: "Devin's folder trust at rest: Cancel (exit)", agent: "devin", status: "idle", rows: 2, choice: { option_index: 1 }, sent: ["down", "enter"],
        draw: (at) => readFileSync(join(import.meta.dir, "../fixtures/devin-3000.12.43-trust.txt"), "utf8")
          .replace(" ❭ 1 Yes, trust\n   2 No, exit", ` ${mark(at, 0, "❭")} 1 Yes, trust\n ${mark(at, 1, "❭")} 2 No, exit`),
      },
      {
        name: "pi's confirmation: No", agent: "pi", status: "idle", rows: 2, choice: { option_index: 1 }, sent: ["down", "enter"],
        draw: (at) => `────────────────────────────────────────\n\n Clear session?\n All messages will be lost.\n\n${[" Yes", " No"].map((row, index) => `${at === index ? " →" : "  "}${row}`).join("\n")}\n ↑↓ navigate  enter select  escape/ctrl+c cancel\n────────────────────────────────────────${FOOTER}`,
      },
      {
        name: "pi's model list", agent: "pi", status: "idle", rows: 2, choice: { option_index: 1 }, sent: ["down", "enter"],
        draw: (at) => `────────────────────────────────────────\n\nOnly showing models from configured providers. Use /login to add providers.\n>\n\n${at === 0 ? "→" : " "} ✓ vllm/Qwen/Qwen3.8-27B [lwsa-platform] · default\n${at === 1 ? "→" : " "}   vllm-flash/Qwen3.8-Flash-Next [lwsa-platform]\n Enter to select · Ctrl+S to set as default · Escape/Ctrl+C to cancel\n────────────────────────────────────────${FOOTER}`,
      },
      {
        name: "pi's thinking level, reread at a narrower width", agent: "pi", status: "idle", rows: 3, start: 2,
        choice: { option_index: 0 }, sent: ["up", "up", "enter"], draw: (at) => piThinking(at, at === 0),
      },
      {
        name: "OmO's model list", agent: "omo", status: "idle", rows: 3, choice: { option_index: 2 }, sent: ["down", "down", "enter"],
        draw: (at) => `Only showing models from configured providers. Use /login to add providers.\nenter select  ctrl+s select as default  ctrl+f favorite\n>\n${["claude-opus-4-8 [anthropic] ✓", "claude-fable-5 [anthropic]", "gpt-5.5 [chatgpt-subscription]"].map((row, index) => `${at === index ? "→" : " "}   ${row}`).join("\n")}\n  Model Name: Claude Opus 4.8\n${"─".repeat(40)}\n/tmp/app • $0.000 (sub) • 0/1M (0.0%) (auto)  (anthropic) claude-opus-4-8 • effort medium\n(😺 OmO Native)\n`,
      },
      {
        name: "omp's model picker, over the rule between its recent model and the rest", agent: "omp", status: "idle", rows: 3, choice: { option_index: 2 },
        sent: ["down", "down", "enter"],
        draw: (at) => ompPicker(at),
      },
      {
        // the last row drawn carries the cursor where it carried `↓`, under another effort line
        name: "Claude's model list, to the last row it draws", agent: "claude", status: "idle", rows: 10, start: 1, choice: { option_index: 9 },
        sent: [...Array.from({ length: 8 }, () => "down"), "text:s"],
        draw: (at) => claudeModelList(at),
      },
      {
        name: "Codex's model list: Enter, which there only opens the model's levels", agent: "codex", status: "done", rows: 7, start: 1, choice: { option_index: 4 },
        sent: ["down", "down", "down", "enter"],
        draw: (at) => codexModels(at),
      },
      {
        name: "Codex's reasoning levels: s, for this session", agent: "codex", status: "done", rows: 5, start: 1, choice: { option_index: 3 },
        sent: ["down", "down", "text:s"],
        draw: (at) => codexLevels(at),
      },
      {
        name: "Codex's reasoning levels, from the row that opens the advanced ones up to a level: s", agent: "codex", status: "done", rows: 5, start: 4, choice: { option_index: 0 },
        sent: ["up", "up", "up", "up", "text:s"],
        draw: (at) => codexLevels(at),
      },
      {
        name: "omo's review, from its comment up to an answer", agent: "pi", rows: 3, start: 2, choice: { option_index: 2 }, sent: ["up", "enter"],
        draw: (at) => `\n [표시 위치] [월 한도] wait for answer\n\n${rule}\n\n Ask user · 30m\n   표시 위치 ✓    월 한도 ✓  → Submit\n Review your answers\n ${at === 0 ? "→" : " "} 표시 위치: 설정 > 음성 입력 (추천)\n ${at === 1 ? "→" : " "} 월 한도: 월 $5 한도\n\n Comment (optional; unanswered questions are reported)\n>\n Submit (2/2 answered)\n ${at === 2 ? "enter submit  ↑ review answers  shift+tab back  tab next question  esc back" : "enter edit answer  ↑↓ move  tab next question  esc back"}\n${omoFooter}`,
      },
      {
        name: "Hermes's clarify question: Blue", agent: "hermes", rows: 3, choice: { option_index: 1 }, sent: ["down", "enter"],
        draw: (at) => `\n ask 1 question\n ▸ Pick a colour\n${["Red (Recommended)", "Blue", "Other (type your answer)"].map((row, index) => `   ${at === index ? "▸" : " "} ${index + 1}. ${row}`).join("\n")}\n 0/1 answered · ↑/↓ select · Enter confirm and continue · Tab/Shift+Tab switch question · Esc/Ctrl+C cancel\n ─ (⌐■_■) deliberating…  · 10s │ opus 5.5\n`,
      },
      {
        name: "Hermes's multi-select question: Red and Blue", agent: "hermes", rows: 4, choice: { option_indices: [0, 1] }, sent: ["space", "down", "space", "enter"],
        draw: (at, ticked) => `\n ask 1 question\n ▸ Pick colours\n${["Red", "Blue", "Green"].map((row, index) => `   ${at === index ? "▸" : " "} ${ticked.includes(index) ? "[x]" : "[ ]"} ${index + 1}. ${row}`).join("\n")}\n   ${at === 3 ? "▸" : " "} 4. Other (type your answer)\n 0/1 answered · Space toggle · ↑/↓ select · Enter confirm and continue · Tab/Shift+Tab switch question · Esc/Ctrl+C cancel\n ─ (⌐■_■) deliberating…  · 10s │ opus 5.5\n`,
      },
    ];
    for (const { name, agent, status = "blocked", rows, start = 0, draw, choice, sent } of cases) {
      test(name, async () => {
        await withPane(agent, status, draw(start, []), async (pane) => {
          let at = start;
          const ticked: number[] = [];
          pane.onSent = (key) => {
            if (key === "down") at = Math.min(rows - 1, at + 1);
            if (key === "up") at = Math.max(0, at - 1);
            if (key === "space") ticked.push(at);
            pane.screen = draw(at, ticked);
          };
          const prompt = (await card())!;
          expect(prompt).not.toBeNull();
          expect(await answer(prompt.id, choice)).toEqual({ status: 200, code: undefined });
          expect(pane.sent).toEqual(sent);
        });
      });
    }
  });

export const rows = (labels: string[], at: number, numbered: boolean, indent = " ") => labels.map((label, index) => `${indent}${index === at ? "❯" : " "} ${numbered ? `${index + 1}. ` : ""}${label}`).join("\n");
