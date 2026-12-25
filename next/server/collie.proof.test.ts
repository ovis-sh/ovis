import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "bun:test";
import type { Entity, Event } from "../protocol/v1.ts";
import type { Reading, Runtime } from "./runtime.ts";
import { collieFiles } from "./collie.ts";
import { createNext } from "./index.ts";

const waitFor = async <T>(read: () => T | Promise<T>, wanted: (value: T) => boolean = Boolean, ms = 5_000): Promise<T> => {
  const end = Date.now() + ms;
  for (;;) {
    const value = await read();
    if (wanted(value)) return value;
    if (Date.now() > end) throw new Error(`Never came: ${JSON.stringify(value)}`);
    await Bun.sleep(20);
  }
};

/** A stream-json Claude stand-in. It writes one answer, then two permission requests, and records responses. */
const STANDIN = `
import { appendFileSync, constants, openSync, readSync } from "node:fs";
const input = openSync(process.env.COLLIE_IN, constants.O_RDONLY), output = process.env.COLLIE_OUT;
let buffer = "", turn = 0;
const put = (value) => appendFileSync(output, JSON.stringify(value) + "\\n");
const answer = (text) => { put({ type: "stream_event", event: { type: "message_start" } }); for (const part of text) put({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: part } } }); put({ type: "result", session_id: "standin-session" }); };
for (;;) { const bytes = Buffer.alloc(4096), count = readSync(input, bytes, 0, bytes.length, null); if (!count) break; buffer += bytes.subarray(0, count).toString(); let end; while ((end = buffer.indexOf("\\n")) >= 0) { const line = buffer.slice(0, end); buffer = buffer.slice(end + 1); const value = JSON.parse(line); if (value.type === "user") { turn += 1; answer(turn === 1 ? "첫 답이 자랍니다" : "다시 이어서 답합니다"); if (turn === 1) put({ type: "control_request", request_id: "permission-1", request: { subtype: "can_use_tool", tool_name: "Bash", description: "run a command", input: { command: "ls" } } }); } else if (value.type === "control_response") { put({ type: "answer_seen", request_id: value.response?.request_id, behavior: value.response?.response?.behavior }); put({ type: "user" }); if (value.response?.request_id === "permission-1") put({ type: "control_request", request_id: "permission-2", request: { subtype: "can_use_tool", tool_name: "Bash", description: "run another command", input: { command: "ls" } } }); else answer("허락 뒤 답"); } } }
`;

function proof(): { next: ReturnType<typeof createNext>; root: string; output: string; runtime: Runtime; close: () => void } {
  const root = mkdtempSync(join(tmpdir(), "ovis-collie-proof-")), files = collieFiles(root), bin = join(root, "bin"), processes = new Map<string, ReturnType<typeof Bun.spawn>>(), state = { pane: null as string | null };
  mkdirSync(bin, { recursive: true }); writeFileSync(join(bin, "claude"), "#!/bin/sh\n[ \"$1\" = auth ] && exit 0\nexit 0\n"); chmodSync(join(bin, "claude"), 0o755);
  const reading = (): Reading => ({ version: "proof", workspaces: state.pane ? [{ kind: "workspace", id: "collie-home", name: "콜리", panes: [state.pane], tabs: ["collie-tab"], folder: files.dot }] : [], tabs: state.pane ? [{ kind: "tab", id: "collie-tab", name: "콜리", shape: { pane: state.pane }, alone: null }] : [], panes: state.pane ? [{ kind: "pane", id: state.pane, agent: { id: "claude", name: "Claude Code" }, status: "idle", given: "콜리", titled: "콜리", terminal: state.pane, folder: files.dot }] : [], marks: new Map([[state.pane ?? "", "proof"]]) });
  const runtime: Runtime = {
    kind: "herdr",
    read: async () => reading(),
    state: async (pane) => pane === state.pane ? { agent: "claude", status: "idle", mark: "proof", since: null } : null,
    screen: async () => "",
    history: async () => "",
    type: async (pane, input) => { if (!("command" in input)) return; state.pane ??= "collie-pane"; mkdirSync(files.dot, { recursive: true }); if (!existsSync(files.input)) Bun.spawnSync(["mkfifo", files.input]); const child = Bun.spawn([process.execPath, "-e", STANDIN], { env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, COLLIE_IN: files.input, COLLIE_OUT: files.output }, stdout: "ignore", stderr: "pipe" }); processes.set(pane, child); },
    running: async (pane) => ({ folder: files.dot, processes: processes.has(pane) ? [{ pid: processes.get(pane)!.pid, argv: ["claude"] }] : [], session: "standin-session" }),
    open: async () => { throw new Error("not used"); }, change: async () => { state.pane = "collie-pane"; return state.pane; }, worktrees: async () => [], watched: async () => false, seen: async () => true,
  };
  const path = process.env.PATH; process.env.PATH = `${bin}:${path ?? ""}`;
  const next = createNext(runtime, root, null, undefined, undefined, undefined, { pane: null, folder: root });
  return { next, root, output: files.output, runtime, close: () => { process.env.PATH = path; for (const process of processes.values()) process.kill(); void next.stop(); rmSync(root, { recursive: true, force: true }); } };
}

it("proves the real createNext Collie path with a stream-json stand-in", async () => {
  const { next, output, close } = proof();
  try {
    const events = (await next.fetch(new Request("http://pc/v1/events")))!;
    const reader = events.body!.getReader(), readEvent = async (): Promise<Event> => { for (;;) { const part = await reader.read(); if (part.done) throw new Error("event stream ended"); const line = new TextDecoder().decode(part.value).split("\n\n").find((one) => one.startsWith("data: ")); if (line) return JSON.parse(line.slice(6)) as Event; } }, first = await readEvent();
    expect(first.type).toBe("all");
    expect((first as Extract<Event, { type: "all" }>).entities.some((entity: Entity) => entity.kind === "collie")).toBe(true);
    const request = crypto.randomUUID();
    expect(await (await next.fetch(new Request("http://pc/v1/collie", { method: "POST", body: JSON.stringify({ request, act: "wake", text: "첫 메시지" }) })))!.json()).toMatchObject({ request, result: "delivered" });
    const started = await waitFor(readEvent, (event) => event.type === "change" && event.put.some((entity) => entity.kind === "pane" && entity.id === "collie-pane"));
    expect(started.type === "change" && started.put.some((entity) => entity.kind === "pane" && entity.id === "collie-pane")).toBe(true);
    await waitFor(() => readFileSync(output, "utf8"), (value) => value.includes("permission-1"), 5_000);
    const isQuestion = (entity: unknown, prefix: string): entity is Extract<Entity, { kind: "question" }> => { const item = entity as Entity; return item.kind === "question" && item.id.startsWith(prefix); };
    const cardEvent = await waitFor(readEvent, (event) => event.type === "change" && event.put.some((entity) => isQuestion(entity, "permission-1")), 5_000);
    const card = cardEvent.type === "change" ? cardEvent.put.find((entity) => isQuestion(entity, "permission-1")) : undefined;
    expect(card?.kind).toBe("question");
    const no = crypto.randomUUID();
    expect(await (await next.fetch(new Request("http://pc/v1/panes/collie-pane/answer", { method: "POST", body: JSON.stringify({ request: no, question: card!.id, options: ["no"], text: null }) })))!.json()).toMatchObject({ request: no, result: "delivered" });
    await waitFor(() => readFileSync(output, "utf8"), (value) => value.includes('"request_id":"permission-2"'), 5_000);
    const secondEvent = await waitFor(readEvent, (event) => event.type === "change" && event.put.some((entity) => isQuestion(entity, "permission-2")), 5_000);
    const second = secondEvent.type === "change" ? secondEvent.put.find((entity) => isQuestion(entity, "permission-2")) : undefined;
    const yes = crypto.randomUUID();
    expect(await (await next.fetch(new Request("http://pc/v1/panes/collie-pane/answer", { method: "POST", body: JSON.stringify({ request: yes, question: second!.id, options: ["yes"], text: null }) })))!.json()).toMatchObject({ request: yes, result: "delivered" });
    expect(await waitFor(() => readFileSync(output, "utf8"), (value) => value.includes('"request_id":"permission-2"'), 5_000)).toContain('"request_id":"permission-2"');
  } finally { close(); }
}, 20_000);
