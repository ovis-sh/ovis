// Records what Ovis's server receives from herdr 1 and from herdr-core for the same programs, on throwaway sessions of
// its own (their own config, state and socket folders), and stops both at the end.
//   bun record/record.ts [--only glyphs,screen] [--runtime herdr1|core]
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { userInfo } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { gzipSync } from "node:zlib";
import { CoreAttachSession } from "../../../apps/host/herdr-core/attach-session.ts";
import { HcConnection } from "../../../packages/hc/connection.ts";
import { connectCoreSocket } from "../../../packages/hc/socket-transport.ts";

const here = import.meta.dir;
const { values } = parseArgs({ options: { only: { type: "string" }, runtime: { type: "string" } } });
const DESKTOP = { cols: 120, rows: 36 }, PHONE = { cols: 47, rows: 40 };
type Size = typeof DESKTOP;
type Event = [ms: number, kind: "o" | "r", data: string | [number, number]];
interface Plan { scene: string; sizes: Record<string, Size>; until?: string; ms?: number; resize?: Size[]; claude?: boolean; keys?: string[] }
const both = { desktop: DESKTOP, phone: PHONE };
const PLANS: Plan[] = [
  { scene: "glyphs", sizes: both }, { scene: "screen", sizes: both }, { scene: "links", sizes: both },
  { scene: "wrap", sizes: { desktop: DESKTOP }, resize: [{ cols: 80, rows: 36 }, { cols: 47, rows: 40 }, { cols: 120, rows: 36 }] },
  { scene: "less", sizes: both, keys: [" ", " ", "k", "k", "/Ovis\r"] },
  { scene: "history", sizes: { desktop: DESKTOP }, ms: 2500 },
  { scene: "flood", sizes: both, until: "FLOOD-END", ms: 1000 },
  { scene: "redraw", sizes: both, until: "REDRAW-END" },
  { scene: "pictures", sizes: { desktop: DESKTOP } }, { scene: "password", sizes: { desktop: DESKTOP } },
  { scene: "claude", sizes: both, claude: true },
];

const root = mkdtempSync("/var/tmp/term-trial-");
const work = join(root, "work");
for (const dir of ["config", "state", "run", "data", "cache", "work", "claude"]) mkdirSync(join(root, dir), { recursive: true, mode: 0o700 });
const env: Record<string, string> = {
  HOME: root, USER: "trial", PATH: process.env["PATH"]!, LANG: "C.UTF-8", TERM: "xterm-256color", SHELL: "/bin/sh", PS1: "$ ",
  XDG_CONFIG_HOME: join(root, "config"), XDG_STATE_HOME: join(root, "state"), XDG_RUNTIME_DIR: join(root, "run"),
  XDG_DATA_HOME: join(root, "data"), XDG_CACHE_HOME: join(root, "cache"), HC_SESSION: "trial",
};
// run from a neutral folder: the shell line that starts a scene is recorded too
for (const file of ["scene.mjs", "less.txt"]) copyFileSync(join(here, file), join(root, file));
mkdirSync(join(root, "config/herdr-core"), { recursive: true });
writeFileSync(join(root, "config/herdr-core/config.toml"), "history_mb = 10\nnotes = false\n");

const cli = (bin: string, args: string[]) => {
  const run = spawnSync(bin, args, { env, encoding: "utf8", timeout: 20_000, cwd: work });
  if (run.status !== 0) throw new Error(`${bin} ${args.join(" ")}: ${run.stderr || run.stdout || run.error}`);
  return run.stdout;
};
const herdr = (...args: string[]) => cli("herdr", ["--session", "trial", ...args]);
const hc = (...args: string[]) => cli("hc", args);

/** Answers what a real viewer's terminal answers, so the runtime and the program do not wait. */
const answers = (text: string): string => (text.includes("\x1b]10;?") ? "\x1b]10;rgb:d4d4/d4d4/d4d4\x1b\\" : "") + (text.includes("\x1b]11;?") ? "\x1b]11;rgb:1e1e/1e1e/1e1e\x1b\\" : "")
  + (text.includes("\x1b[16t") ? "\x1b[6;17;8t" : "") + (/\x1b\[0?c/.test(text) ? "\x1b[?62;4;22c" : "");

// Claude Code's answers come from here: no account, no tokens, the same words every time.
const encoder = new TextEncoder();
const answer = readFileSync(join(here, "answer.md"), "utf8");
const stub = Bun.serve({ port: 0, hostname: "127.0.0.1", idleTimeout: 0, async fetch(request) {
  const path = new URL(request.url).pathname;
  if (path.endsWith("/count_tokens")) return Response.json({ input_tokens: 1 });
  if (!path.endsWith("/messages")) return new Response("not found", { status: 404 });
  const body = await request.json() as { model?: string; stream?: boolean; tools?: unknown[] };
  const text = body.tools?.length ? answer : "ok";
  const usage = { input_tokens: 1, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
  const message = { id: "msg_1", type: "message", role: "assistant", model: body.model, content: [] as unknown[], stop_reason: null as string | null, stop_sequence: null, usage };
  if (!body.stream) return Response.json({ ...message, content: [{ type: "text", text }], stop_reason: "end_turn" });
  const send = (type: string, data: object) => encoder.encode(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  return new Response(new ReadableStream({ async start(out) {
    out.enqueue(send("message_start", { message }));
    out.enqueue(send("content_block_start", { index: 0, content_block: { type: "text", text: "" } }));
    const words = text.match(/[\s\S]{1,6}/gu) ?? [];
    for (const word of words) { out.enqueue(send("content_block_delta", { index: 0, delta: { type: "text_delta", text: word } })); await Bun.sleep(20); }
    out.enqueue(send("content_block_stop", { index: 0 }));
    out.enqueue(send("message_delta", { delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 1 } }));
    out.enqueue(send("message_stop", {}));
    out.close();
  } }), { headers: { "content-type": "text/event-stream" } });
} });
const KEY = "sk-ant-stub-0000000000000000000000000000";
writeFileSync(join(root, "claude/.claude.json"), JSON.stringify({
  hasCompletedOnboarding: true, theme: "dark", autoUpdates: false, customApiKeyResponses: { approved: [KEY.slice(-20)], rejected: [] },
  projects: { [work]: { hasTrustDialogAccepted: true, hasCompletedProjectOnboarding: true, projectOnboardingSeenCount: 1 } },
}));
const claudeEnv = { CLAUDE_CONFIG_DIR: join(root, "claude"), ANTHROPIC_BASE_URL: `http://127.0.0.1:${stub.port}`, ANTHROPIC_API_KEY: KEY, DISABLE_AUTOUPDATER: "1", DISABLE_TELEMETRY: "1", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" };

interface Live { write(text: string): void; resize(size: Size): void; close(): Promise<void>; screen(): string }
type OnData = (data: string) => void;

async function openCore(argv: string[], size: Size, onData: OnData, line: HcConnection): Promise<Live> {
  const id = (JSON.parse(hc("run", "--json", "--bg", "--no-parent", "--cwd", work, ...argv)) as { address?: string; terminal?: string; id?: string });
  const terminal = id.address ?? id.terminal ?? id.id;
  if (!terminal) throw new Error(`hc run answered ${JSON.stringify(id)}`);
  const painted = Promise.withResolvers<void>();
  const session = new CoreAttachSession({ hc: line, terminal, ...size, onData, onPaintEnd: () => painted.resolve(), onExit: () => painted.resolve() });
  await Promise.race([painted.promise, Bun.sleep(5000)]);
  return {
    write: (text) => void session.write(text), resize: ({ cols, rows }) => session.resize(cols, rows),
    screen: () => (JSON.parse(hc("read", "--json", terminal)) as { text?: string; screen?: string }).text ?? "",
    close: async () => { session.kill(); await session.exited; hc("kill", terminal); },
  };
}

async function openHerdr(argv: string[], size: Size, onData: OnData): Promise<Live> {
  const made = JSON.parse(herdr("workspace", "create", "--cwd", work, "--label", "trial")) as { result: { workspace: { workspace_id: string }; root_pane: { pane_id: string; terminal_id: string } } };
  const { pane_id: pane, terminal_id: terminal } = made.result.root_pane;
  const decoder = new TextDecoder();
  const attach = Bun.spawn(["herdr", "--session", "trial", "terminal", "attach", terminal], { env, cwd: work, terminal: { ...size, data: (_t: unknown, data: Uint8Array) => onData(decoder.decode(data, { stream: true })) } });
  await Bun.sleep(700);
  herdr("pane", "run", pane, `exec ${argv.map((arg) => `'${arg}'`).join(" ")}`);
  await Bun.sleep(500);
  return {
    write: (text) => void attach.terminal!.write(text), resize: ({ cols, rows }) => attach.terminal!.resize(cols, rows),
    screen: () => herdr("pane", "read", pane, "--source", "visible", "--format", "text"),
    close: async () => { attach.kill(); await attach.exited; herdr("workspace", "close", made.result.workspace.workspace_id); },
  };
}

const outDir = resolve(here, "../recordings");
mkdirSync(outDir, { recursive: true });
let gates = 0;
async function record(runtime: "herdr1" | "core", plan: Plan, form: string, size: Size, line: HcConnection | null): Promise<void> {
  const gate = join(root, `gate-${++gates}`);
  const events: Event[] = [];
  let started = 0, seen = "", last = 0;
  let live: Live | null = null;
  let over = false;
  const onData = (data: string): void => {
    if (over) return;
    const now = performance.now();
    if (started === 0) started = now;
    last = now;
    events.push([Math.round(now - started), "o", data]);
    seen = (seen + data).slice(-4000);
    const reply = answers(data);
    if (reply) live?.write(reply);
  };
  const quiet = async (ms: number, limit = 30_000): Promise<void> => { const end = performance.now() + limit; while (performance.now() - last < ms && performance.now() < end) await Bun.sleep(20); };
  const argv = plan.claude ? ["env", ...Object.entries(claudeEnv).map(([k, v]) => `${k}=${v}`), "claude", "--model", "claude-haiku-4-5"] : ["node", join(root, "scene.mjs"), plan.scene, gate];
  live = runtime === "core" ? await openCore(argv, size, onData, line!) : await openHerdr(argv, size, onData);
  const from = events.length;
  writeFileSync(gate, "");
  if (plan.claude) {
    await quiet(1500);
    for (const part of ["터미널 화면을 ", "확인해줘 (check it)"]) { live.write(part); await Bun.sleep(250); }
    live.write("\r");
    await Bun.sleep(1500);
    await quiet(2500);
    live.write("/");
    await quiet(1200);
  } else if (plan.until) {
    const end = performance.now() + 60_000;
    while (!seen.includes(plan.until) && performance.now() < end) await Bun.sleep(20);
    if (!seen.includes(plan.until)) throw new Error(`${runtime} ${plan.scene}: ${plan.until} never came`);
    await quiet(plan.ms ?? 500);
  } else await quiet(plan.ms ?? 900);
  for (const key of plan.keys ?? []) { live.write(key); await Bun.sleep(150); await quiet(250, 3000); }
  for (const next of plan.resize ?? []) {
    events.push([Math.round(performance.now() - started), "r", [next.cols, next.rows]]);
    live.resize(next);
    await Bun.sleep(100);
    await quiet(700);
  }
  const screen = live.screen();
  // herdr's attach clears the screen as it leaves: not part of the scene
  over = true;
  await live.close();
  const end = plan.resize?.at(-1) ?? size;
  const bytes = events.reduce((sum, event) => sum + (event[1] === "o" ? Buffer.byteLength(event[2] as string) : 0), 0);
  const name = `${plan.scene}-${form}-${runtime}`;
  // the home folder of this machine never goes into a recording
  const text = JSON.stringify({ name, scene: plan.scene, runtime, form, size, end, live: from, bytes, screen, events });
  if (text.includes(userInfo().username)) throw new Error(`${name} holds a name of this PC`);
  writeFileSync(join(outDir, `${name}.json.gz`), gzipSync(text, { level: 9 }));
  console.log(`${name}: ${events.length} events, ${bytes} bytes, ${Math.round(last - started)} ms`);
}

const plans = PLANS.filter((plan) => !values.only || values.only.split(",").includes(plan.scene));
const wanted = (runtime: string) => !values.runtime || values.runtime === runtime;
let server: ReturnType<typeof Bun.spawn> | null = null;
let line: HcConnection | null = null;
let coreUp = false;
try {
  if (wanted("herdr1")) {
    server = Bun.spawn(["herdr", "--session", "trial", "server"], { env, cwd: work, stdout: "ignore", stderr: "ignore" });
    for (let i = 0; i < 100; i++) { try { herdr("workspace", "list"); break; } catch { await Bun.sleep(100); } }
  }
  if (wanted("core")) {
    hc("server", "start");
    coreUp = true;
    const socket = join(root, "run/herdr-core/trial.sock");
    if (!existsSync(socket)) throw new Error("hc's own session has no socket where it should be");
    const transport = await connectCoreSocket(socket);
    line = new HcConnection(() => transport);
    await line.hello();
  }
  for (const plan of plans) for (const [form, size] of Object.entries(plan.sizes)) {
    // the two runtimes side by side: they share nothing
    const runs = [...(server ? [record("herdr1", plan, form, size, null)] : []), ...(line ? [record("core", plan, form, size, line)] : [])];
    for (const result of await Promise.allSettled(runs)) if (result.status === "rejected") console.error(`FAILED ${plan.scene} ${form}:`, result.reason);
  }
} finally {
  if (server) { try { herdr("server", "stop"); } catch (error) { console.error(error); } await Promise.race([server.exited, Bun.sleep(5000)]); }
  if (coreUp) { try { hc("server", "stop"); } catch (error) { console.error(error); } }
  await stub.stop(true);
  if (process.env["KEEP"]) console.log(`kept ${root}`); else rmSync(root, { recursive: true, force: true });
}
process.exit(0);
