/**
 * Checks whether newer releases exist for installed agent CLIs and runs a server-owned update command on demand.
 * Release feeds, install-method checks, and updater guards are adapted from Orca (MIT, see THIRD_PARTY_NOTICES.md).
 */
import { constants, existsSync } from "node:fs";
import { access, readFile, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { locate } from "../agents/homes.ts";
import type { AgentUpdate, AgentUpdates } from "../protocol/v1.ts";

/** Background check cadence: at most once every six hours unless the card is opened. */
export const CHECK_MS = 6 * 3_600_000;
const FRESH_MS = 30_000, FEED_MS = 8_000, VERSION_MS = 5_000, UPDATE_MS = 10 * 60_000, GRACE_MS = 5_000, TAIL_BYTES = 64 * 1024, TAIL_LINES = 12;
const AGY_MANIFESTS = "https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests";
const CLAUDE_RELEASES = "https://downloads.claude.ai/claude-code-releases";
const PROMPT = /Install anyways\?/;
const SEMVER = /(?<![\w.-])v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?![\w+-]|\.\w)/;
export interface DetectedAgent { id: string; executable: string; version: string | null; path?: string | undefined }
export interface CommandOutput { exitCode: number | null; stdout: string; stderr: string; timedOut?: boolean; stopped?: string | null }
export type UpdatePlan = { runnable: true; args: readonly string[] } | { runnable: false; command: string; why: "no_rights" | "managed" };
type Feed = { kind: "claude"; channel: "latest" | "stable" } | { kind: "npm"; pkg: string; tag?: string } | { kind: "brew-cask"; cask: string } | { kind: "brew-formula"; formula: string } | { kind: "github"; repo: string; prefix: string } | { kind: "agy" };
interface Spec { id: string; name: string; bin: string; args: readonly string[]; npm?: string; cask?: readonly string[]; formula?: string; winget?: string; since?: string; formulaSince?: string; cacheOnly?: true; manualOnly?: true; feed(v: string, real: string, ch: "latest" | "stable"): Feed | null }
const isNpm = (p: string): boolean => /[/\\]node_modules[/\\]/.test(p), isManaged = (p: string): boolean => /^\/(?:nix\/store|snap)\//.test(p.replaceAll("\\", "/")), isCodexApp = (p: string): boolean => /\/Codex\.app\/Contents\/Resources\//i.test(p.replaceAll("\\", "/"));
const brewOf = (p: string): { keg: string; cask: boolean } | null => { const m = /\/(Caskroom|Cellar)\/([^/]+)\//.exec(p.replaceAll("\\", "/")); return m ? { keg: m[2]!, cask: m[1] === "Caskroom" } : null; };
const brewCmd = ({ keg, cask }: { keg: string; cask: boolean }): string => `brew upgrade ${cask ? "--cask " : ""}${keg}`;
const wingetOf = (p: string, pkg: string): string | null => p.replaceAll("\\", "/").toLowerCase().includes(`/winget/packages/${pkg.toLowerCase()}_`) ? `winget upgrade --id ${pkg} -e` : null;

export const SPECS: readonly Spec[] = [
  { id: "claude", name: "Claude Code", bin: "claude", args: ["update"], npm: "@anthropic-ai/claude-code", cask: ["claude-code", "claude-code@latest"], winget: "Anthropic.ClaudeCode", feed: (_v, real, ch) => isNpm(real) ? { kind: "npm", pkg: "@anthropic-ai/claude-code", tag: ch } : { kind: "claude", channel: ch } },
  { id: "codex", name: "Codex", bin: "codex", args: ["update"], npm: "@openai/codex", cask: ["codex"], winget: "OpenAI.Codex", since: "0.126.0", feed: (_v, real) => isCodexApp(real) ? null : { kind: "github", repo: "openai/codex", prefix: "rust-v" } },
  { id: "agy", name: "Antigravity", bin: "agy", args: ["update"], feed: () => ({ kind: "agy" }) },
  { id: "opencode", name: "OpenCode", bin: "opencode", args: ["upgrade"], formula: "opencode", formulaSince: "2.0.0", feed: (v) => ({ kind: "npm", pkg: compareVersions(v, "2.0.0") >= 0 ? "@opencode/cli" : "opencode-ai" }) },
  { id: "omp", name: "Oh My Pi", bin: "omp", args: ["update"], npm: "@oh-my-pi/pi-coding-agent", feed: () => ({ kind: "npm", pkg: "@oh-my-pi/pi-coding-agent" }) },
  { id: "copilot", name: "GitHub Copilot", bin: "copilot", args: ["update"], npm: "@github/copilot", cacheOnly: true, feed: () => ({ kind: "npm", pkg: "@github/copilot" }) },
  { id: "qwen", name: "Qwen Code", bin: "qwen", args: ["update"], npm: "@qwen-code/qwen-code", formula: "qwen-code", since: "0.20.0", feed: () => ({ kind: "npm", pkg: "@qwen-code/qwen-code" }) },
  { id: "hermes", name: "Hermes", bin: "hermes", args: ["update"], manualOnly: true, feed: () => ({ kind: "github", repo: "NousResearch/hermes-agent", prefix: "v" }) },
];
const SPEC_BY_ID = new Map(SPECS.map((s) => [s.id, s]));

/** Extracts the first semver from `--version` output (e.g. `"2.1.350 (Claude Code)"`, `"codex-cli 0.179.0"`). */
export function parseVersion(output: string | null | undefined): string | null { const m = output && SEMVER.exec(output); return m ? `${m[1]}.${m[2]}.${m[3]}${m[4] ? `-${m[4]}` : ""}` : null; }
/** Negative if `a < b`, 0 if equal or unparseable, positive if `a > b`. */
export function compareVersions(a: string, b: string): number {
  const l = SEMVER.exec(a.trim()), r = SEMVER.exec(b.trim());
  if (!l || !r) return 0;
  for (const i of [1, 2, 3] as const) if (l[i] !== r[i]) return Number(l[i]) - Number(r[i]);
  const lp = l[4]?.split(".") ?? [], rp = r[4]?.split(".") ?? [];
  if (!lp.length || !rp.length) return rp.length - lp.length;
  for (let i = 0; i < Math.max(lp.length, rp.length); i++) {
    const a1 = lp[i], b1 = rp[i];
    if (a1 === b1) continue;
    if (a1 === undefined) return -1;
    if (b1 === undefined) return 1;
    const an = /^\d+$/.test(a1), bn = /^\d+$/.test(b1);
    return an && bn ? Number(a1) - Number(b1) : an ? -1 : bn ? 1 : a1 < b1 ? -1 : 1;
  }
  return 0;
}
function matchingBrew(spec: Spec, installed: string, realPath: string): { keg: string; cask: boolean } | null {
  const owner = brewOf(realPath);
  if (!owner || (owner.cask ? !spec.cask?.includes(owner.keg) : spec.formula !== owner.keg)) return null;
  return spec.formulaSince && compareVersions(installed, spec.formulaSince) < 0 ? null : owner;
}
/** Decides whether Ovis may run the agent's own update command or show a command to copy instead. */
export function planOf(spec: Spec, installed: string, realPath: string, writable: boolean, platform: NodeJS.Platform = process.platform): UpdatePlan {
  const brew = matchingBrew(spec, installed, realPath);
  if (brew) {
    const runsBrew = spec.id === "opencode" || (spec.id === "codex" && platform === "darwin" && /^\/(?:opt\/homebrew|usr\/local)\//.test(realPath));
    if (!runsBrew || !writable) return { runnable: false, command: brewCmd(brew), why: writable ? "managed" : "no_rights" };
  }
  const winget = spec.winget && wingetOf(realPath, spec.winget);
  if (winget) return { runnable: false, command: winget, why: "managed" };
  const manual = brew ? brewCmd(brew) : isNpm(realPath) && spec.npm ? `npm install -g ${spec.npm}@latest` : `${spec.bin} ${spec.args.join(" ")}`;
  if (spec.manualOnly || (spec.since && compareVersions(installed, spec.since) < 0) || isManaged(realPath)) return { runnable: false, command: manual, why: "managed" };
  return !writable && !spec.cacheOnly ? { runnable: false, command: manual, why: "no_rights" } : { runnable: true, args: spec.args };
}
function agyPlatform(platform: NodeJS.Platform, arch: string): string | null {
  const cpu = arch === "x64" ? "amd64" : arch === "arm64" ? "arm64" : null;
  if (!cpu) return null;
  return platform === "darwin" || platform === "win32" ? `${platform === "darwin" ? "darwin" : "windows"}_${cpu}` : platform === "linux" ? `linux_${cpu}${existsSync("/lib/ld-musl-x86_64.so.1") || existsSync("/lib/ld-musl-aarch64.so.1") ? "_musl" : ""}` : null;
}
async function claudeChannel(): Promise<"latest" | "stable"> {
  try { return (JSON.parse(await readFile(join(process.env["CLAUDE_CONFIG_DIR"] || join(homedir(), ".claude"), "settings.json"), "utf8")) as { autoUpdatesChannel?: unknown })?.autoUpdatesChannel === "stable" ? "stable" : "latest"; } catch { return "latest"; }
}
function killTree(pid: number): void {
  if (process.platform === "win32") Bun.spawn(["taskkill", "/pid", String(pid), "/T", "/F"], { stdin: "ignore", stdout: "ignore", stderr: "ignore", windowsHide: true });
  else try { process.kill(-pid, "SIGKILL"); } catch { /* already gone */ }
}

async function runProcess(executable: string, args: readonly string[], opts: { timeoutMs: number; path?: string | undefined; signal?: AbortSignal; watchPrompt?: boolean }): Promise<CommandOutput> {
  const winBatch = process.platform === "win32" && /\.(?:cmd|bat)$/i.test(executable);
  const cmd = winBatch ? [process.env["ComSpec"] || "cmd.exe", "/d", "/s", "/c", `"${[executable, ...args].map((w) => `"${w.replaceAll('"', '""')}"`).join(" ")}"`] : [executable, ...args];
  const PATH = [dirname(executable), opts.path ?? process.env["PATH"] ?? ""].filter(Boolean).join(delimiter);
  const child = Bun.spawn(cmd, { cwd: homedir(), stdin: "ignore", stdout: "pipe", stderr: "pipe", detached: process.platform !== "win32", windowsVerbatimArguments: winBatch, windowsHide: true, env: { ...process.env, PATH, NO_COLOR: "1", CI: "1" } });
  let timedOut = false, stopped: string | null = null, grace: ReturnType<typeof setTimeout> | undefined, end!: () => void;
  const done = new Promise<void>((resolve) => { end = resolve; });
  const halt = (reason?: string): void => { if (reason) stopped ??= reason; killTree(child.pid); end(); };
  const onAbort = (): void => halt();
  opts.signal?.addEventListener("abort", onAbort, { once: true });
  const timer = setTimeout(() => { timedOut = true; halt(); }, opts.timeoutMs);
  const readTail = async (stream: ReadableStream<Uint8Array>): Promise<string> => {
    const reader = stream.getReader(), decoder = new TextDecoder();
    let text = "";
    try {
      for (;;) {
        const chunk = await Promise.race([reader.read(), done.then(() => ({ done: true as const, value: undefined }))]);
        if (chunk.done) break;
        text += decoder.decode(chunk.value, { stream: true });
        if (opts.watchPrompt && PROMPT.test(text.slice(-256))) halt("Stopped because the updater asked a question.");
        if (text.length > TAIL_BYTES) text = text.slice(-TAIL_BYTES);
      }
    } finally { await reader.cancel().catch(() => {}); }
    return text;
  };
  const exited = child.exited.then((code) => { grace = setTimeout(() => end(), GRACE_MS); return code; });
  try {
    const [stdout, stderr, exitCode] = await Promise.all([readTail(child.stdout), readTail(child.stderr), Promise.race([exited, done.then(() => null)])]);
    return { stdout, stderr, exitCode, timedOut, stopped };
  } finally { opts.signal?.removeEventListener("abort", onAbort); clearTimeout(timer); clearTimeout(grace); if (process.platform !== "win32") killTree(child.pid); }
}
const cleanTail = (stdout: string, stderr: string): string | undefined => Bun.stripANSI(`${stderr}\n${stdout}`).replaceAll("\r", "\n").split("\n").map((l) => l.trimEnd()).filter((l) => l.trim() !== "").slice(-TAIL_LINES).join("\n") || undefined;
export interface UpdatesDeps { detect?: () => Promise<readonly DetectedAgent[]>; fetch?: (url: string, init?: RequestInit) => Promise<Response>; run?: typeof runProcess; real?: (p: string) => Promise<string>; writable?: (d: string) => Promise<boolean>; channel?: () => Promise<"latest" | "stable">; now?: () => number; platform?: NodeJS.Platform; arch?: string }
interface Entry { agent: DetectedAgent; plan: UpdatePlan; update: AgentUpdate }

/** Tracks available updates for installed agent CLIs and runs fixed update commands on demand. */
export class AgentUpdatesService {
  readonly #deps: Required<UpdatesDeps>;
  readonly #stop = new AbortController();
  #checkedAt = 0;
  #checking: Promise<void> | null = null;
  #entries = new Map<string, Entry>();
  #runs = new Map<string, Pick<AgentUpdate, "state" | "installed" | "error" | "tail">>();
  #verified = new Map<string, string>();
  constructor(deps: UpdatesDeps = {}) {
    this.#deps = { detect: deps.detect ?? (() => this.#detectOwn()), fetch: deps.fetch ?? ((u, i) => globalThis.fetch(u, i)), run: deps.run ?? runProcess, real: deps.real ?? ((p) => realpath(p).catch(() => p)), writable: deps.writable ?? ((d) => access(d, constants.W_OK).then(() => true, () => false)), channel: deps.channel ?? claudeChannel, now: deps.now ?? Date.now, platform: deps.platform ?? process.platform, arch: deps.arch ?? process.arch };
  }
  stop(): void { this.#stop.abort(); }

  /** Current updates; refreshes in the background every 6h, or immediately when `fresh` is set. */
  async list(fresh = false): Promise<AgentUpdates> {
    if (fresh) for (const [id, run] of this.#runs) if (run.state === "done") { this.#runs.delete(id); this.#entries.delete(id); }
    const age = this.#deps.now() - this.#checkedAt;
    if (this.#checkedAt === 0 || (fresh && age >= FRESH_MS)) await this.#refresh(fresh);
    else if (age >= CHECK_MS) void this.#refresh(false);
    return this.#snapshot();
  }

  /** Starts the server's fixed update command for `id`; rejects unknown or non-runnable agents. */
  async start(id: string): Promise<{ status: number; body: AgentUpdates | { error: { code: string; message: string } } }> {
    const spec = SPEC_BY_ID.get(id);
    if (!spec) return { status: 404, body: { error: { code: "unknown_agent", message: `Unknown agent: ${id}` } } };
    if (this.#runs.get(id)?.state === "running") return { status: 202, body: this.#snapshot() };
    if (this.#checkedAt === 0 || !this.#entries.has(id)) await this.#refresh(false);
    const entry = this.#entries.get(id);
    if (!entry) return { status: 404, body: { error: { code: "not_found", message: `${spec.name} has no available update` } } };
    if (!entry.plan.runnable) return { status: 409, body: { error: { code: "not_runnable", message: `Run in terminal: ${entry.plan.command}` } } };
    this.#runs.set(id, { state: "running", installed: entry.update.installed });
    void this.#execute(spec, entry.agent, entry.plan.args, entry.update.installed, entry.update.latest);
    return { status: 202, body: this.#snapshot() };
  }

  async #execute(spec: Spec, agent: DetectedAgent, args: readonly string[], before: string, latest: string): Promise<void> {
    const fail = (error: string, tail?: string): void => { this.#runs.set(spec.id, { state: "failed", installed: before, error, tail }); };
    try {
      const result = await this.#deps.run(agent.executable, args, { timeoutMs: UPDATE_MS, path: agent.path, signal: this.#stop.signal, watchPrompt: true });
      const tail = cleanTail(result.stdout, result.stderr);
      if (result.stopped) return fail(result.stopped, tail);
      if (result.timedOut) return fail("The update timed out.", tail);
      if (result.exitCode !== 0) return fail(`Update exited with code ${result.exitCode ?? "unknown"}.`, tail);
      const read = await this.#deps.run(agent.executable, ["--version"], { timeoutMs: VERSION_MS, path: agent.path, signal: this.#stop.signal });
      const after = read.exitCode === 0 ? parseVersion(read.stdout) : null;
      if (!after || (compareVersions(before, after) >= 0 && compareVersions(after, latest) < 0)) return fail("Finished, but the installed version did not change.", tail);
      this.#runs.set(spec.id, { state: "done", installed: after });
      this.#verified.set(spec.id, after);
      this.#checkedAt = 0;
    } catch { fail("Could not start the update command."); }
  }

  #snapshot(): AgentUpdates { return { updates: [...this.#entries.values()].map(({ update }) => { const run = this.#runs.get(update.id); return run ? { ...update, ...run } : update; }) }; }
  #refresh(clearDone: boolean): Promise<void> { return this.#checking ??= this.#check(clearDone).finally(() => { this.#checking = null; }); }

  async #check(clearDone: boolean): Promise<void> {
    const byId = new Map((await this.#deps.detect().catch(() => [] as readonly DetectedAgent[])).map((one) => [one.id, one]));
    const channel = byId.has("claude") ? await this.#deps.channel() : "latest", foundEntries = new Map<string, Entry>();
    await Promise.allSettled(SPECS.map(async (spec) => {
      const found = byId.get(spec.id);
      if (!found) return;
      let raw = found.version;
      const verified = this.#verified.get(spec.id), reported = raw ? parseVersion(raw) : null;
      if (verified) {
        if (reported && compareVersions(reported, verified) >= 0) this.#verified.delete(spec.id);
        else { const r = await this.#deps.run(found.executable, ["--version"], { timeoutMs: VERSION_MS, path: found.path, signal: this.#stop.signal }).catch(() => null); if (r?.exitCode === 0) raw = r.stdout; }
      }
      const installed = raw ? parseVersion(raw) : null;
      if (!installed) return;
      const realPath = await this.#deps.real(found.executable), brew = matchingBrew(spec, installed, realPath);
      const feed: Feed | null = brew ? (brew.cask ? { kind: "brew-cask", cask: brew.keg } : { kind: "brew-formula", formula: brew.keg }) : spec.feed(installed, realPath, channel);
      const latest = feed ? await this.#latest(feed).catch(() => null) : null;
      if (!latest || compareVersions(installed, latest) >= 0) { if (clearDone && this.#runs.get(spec.id)?.state === "done") this.#runs.delete(spec.id); return; }
      const plan = planOf(spec, installed, realPath, await this.#deps.writable(dirname(realPath)), this.#deps.platform);
      foundEntries.set(spec.id, { agent: found, plan, update: { id: spec.id, name: spec.name, installed, latest, ...plan.runnable ? {} : { command: plan.command, why: plan.why } } });
    }));
    const next = new Map<string, Entry>();
    for (const spec of SPECS) {
      const entry = foundEntries.get(spec.id), run = this.#runs.get(spec.id), had = this.#entries.get(spec.id);
      if (entry) next.set(spec.id, entry);
      else if (had && run && (run.state === "running" || (run.state === "done" && !clearDone))) next.set(spec.id, had);
    }
    this.#entries = next;
    this.#checkedAt = this.#deps.now();
  }

  async #latest(feed: Feed): Promise<string | null> {
    const ask = async (url: string, accept = "application/json"): Promise<Response> => {
      const res = await this.#deps.fetch(url, { headers: { Accept: accept, "User-Agent": "ovis" }, signal: AbortSignal.any([this.#stop.signal, AbortSignal.timeout(FEED_MS)]) });
      if (!res.ok) throw new Error(`${res.status}`);
      return res;
    };
    switch (feed.kind) {
      case "claude": return parseVersion((await (await ask(`${CLAUDE_RELEASES}/${feed.channel}`, "text/plain")).text()).trim());
      case "npm": return parseVersion(((await (await ask(`https://registry.npmjs.org/${feed.pkg.replace("/", "%2f")}/${feed.tag ?? "latest"}`)).json()) as { version?: string }).version);
      case "brew-cask": return parseVersion(((await (await ask(`https://formulae.brew.sh/api/cask/${encodeURIComponent(feed.cask)}.json`)).json()) as { version?: string }).version);
      case "brew-formula": return parseVersion(((await (await ask(`https://formulae.brew.sh/api/formula/${encodeURIComponent(feed.formula)}.json`)).json()) as { versions?: { stable?: string } }).versions?.stable);
      case "github": { const tag = ((await (await ask(`https://api.github.com/repos/${feed.repo}/releases/latest`, "application/vnd.github+json")).json()) as { tag_name?: string }).tag_name ?? ""; return tag.startsWith(feed.prefix) ? parseVersion(tag.slice(feed.prefix.length)) : null; }
      case "agy": { const p = agyPlatform(this.#deps.platform, this.#deps.arch); return p ? parseVersion(((await (await ask(`${AGY_MANIFESTS}/${p}.json`)).json()) as { version?: string }).version) : null; }
    }
  }

  async #detectOwn(): Promise<DetectedAgent[]> {
    const found: DetectedAgent[] = [];
    await Promise.allSettled(SPECS.map(async (spec) => {
      const located = await locate(spec.bin);
      if (!located) return;
      const run = await this.#deps.run(located.path, ["--version"], { timeoutMs: VERSION_MS, path: located.env["PATH"], signal: this.#stop.signal });
      if (run.exitCode === 0) found.push({ id: spec.id, executable: located.path, version: parseVersion(run.stdout), path: located.env["PATH"] });
    }));
    return found;
  }
}
