import { fapCallName, isRecord } from "../shared/harness-tool.ts";
import { homedir } from "node:os";
import { join } from "node:path";
import { mergeEnvLayers } from "../server/legacy-env.ts";
import { callAsPane, callHarness, streamEvents } from "../server/agent-tools/mcp.ts";
import { defaultStateDir } from "../server/update-state.ts";
import { readPluginSettings } from "./plugin-settings.ts";

/**
 * This command has no fallback to the owner's HTTP door or another run. With a launch's token (OVIS_AGENT_SOCKET and
 * OVIS_AGENT_TOKEN_FILE, even one alone) it uses that run only; with neither it asks as the hc pane it runs in, which
 * the server proves on every call while local starts are enabled (docs/harness-tool.md).
 * `ovis agent call <name> [--params '<json>']` makes one native FAP call (thread_create, thread_send, ..., and
 * `events`), with its parameters as JSON on stdin or in --params, and prints the JSON answer (docs/fap.md).
 * `ovis agent events [...]` streams native FAP event lines until the stream ends.
 */
export async function runAgent(words: readonly string[]): Promise<number> {
  const [verb, ...rest] = words;
  const bad = () => {
    console.log(JSON.stringify({ kind: "error", error: { code: "invalid_arguments", message: "Invalid command. See ovis agent --help." } }));
    return 2;
  };
  if (verb === "call") return call(rest);
  if (verb === "events") return events(rest, bad);
  return bad();
}

/** The socket and authority this shell calls with: its launch's token, or the hc pane it runs in. */
function door(): { door: { socket: string; tokenFile: string } } | { pane: string; hint: string | undefined } | null {
  const socket = process.env["OVIS_AGENT_SOCKET"], tokenFile = process.env["OVIS_AGENT_TOKEN_FILE"];
  if (socket !== undefined || tokenFile !== undefined) return socket && tokenFile ? { door: { socket, tokenFile } } : null;
  // the state folder the running Ovis uses: a settings file may set OVIS_STATE_DIR over the environment, as plugin.ts reads it
  return { pane: join(defaultStateDir(mergeEnvLayers([process.env, readPluginSettings(process.env, homedir())])), "agent-tools", "hub.sock"), hint: process.env["HC_TERMINAL_ID"] };
}

/** `ovis agent call <name> [--params '<json>']`: one FAP call; `events` prints one line per event until its stream ends. */
async function call(words: readonly string[]): Promise<number> {
  const [name, flag, text, ...extra] = words;
  const error = (message: string) => { console.log(JSON.stringify({ kind: "error", error: { code: "invalid_arguments", message } })); return 2; };
  if (!name || extra.length > 0 || flag !== undefined && (flag !== "--params" || text === undefined)) return error("Usage: ovis agent call <name> [--params '<json>'] (or the JSON on stdin).");
  if (name !== "events" && name !== "scope" && !fapCallName(name)) {
    console.log(JSON.stringify({ kind: "error", error: { code: "unsupported", message: `Ovis does not offer ${name}.`, next_action: "Call one of the calls scope lists.", details: { op: name } } }));
    return 1;
  }
  let params: unknown;
  try { params = JSON.parse(text ?? (process.stdin.isTTY ? "{}" : (await Bun.stdin.text()).trim() || "{}")); } catch { return error("The parameters are not JSON."); }
  if (!isRecord(params)) return error("The parameters are not a JSON object.");
  const to = door();
  const refused = { kind: "error", error: { code: "scope_denied", message: "This shell has no Ovis agent run.", details: { ovis_code: "not_granted" } } };
  if (name === "events") {
    let failed = false;
    const print = (line: Record<string, unknown>) => { if (line.kind === "error") failed = true; console.log(JSON.stringify(line)); };
    if (!to) print(refused);
    else await streamEvents(to, params, print);
    return failed ? 1 : 0;
  }
  const value = await callFace(name, params);
  console.log(JSON.stringify(value));
  return value.kind === "error" ? 1 : 0;
}

/** One FAP call (`ovis agent call`, `ovis browser`) with this shell's authority: its launch's token, or the hc pane it runs in. */
export async function callFace(name: string, params: Record<string, unknown>): Promise<Record<string, unknown>> {
  const to = door();
  if (!to) return { kind: "error", error: { code: "scope_denied", message: "This shell has no Ovis agent run.", details: { ovis_code: "not_granted" } } };
  return "door" in to ? await callHarness(to.door, name, params) : await callAsPane(to.pane, name, params, to.hint);
}

/** `ovis agent events [--thread t] [--until-idle] [--replay] [--from-turn id] [--from-seq n]`: one JSON line per event until the stream ends. */
async function events(words: readonly string[], bad: () => number): Promise<number> {
  const args: Record<string, unknown> = {};
  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    if (word === "--json") continue;
    if (word === "--until-idle") { args.until_idle = true; continue; }
    if (word === "--replay") { args.replay = true; continue; }
    const value = words[++i];
    if (value === undefined) return bad();
    if (word === "--thread") args.thread = value;
    else if (word === "--from-turn") args.from_turn = value;
    else if (word === "--from-seq" && /^\d+$/.test(value)) args.from_seq = Number(value);
    else return bad();
  }
  const to = door();
  let failed = false;
  const print = (line: Record<string, unknown>) => { if (line.kind === "error") failed = true; console.log(JSON.stringify(line)); };
  if (!to) {
    print({ kind: "error", error: { code: "scope_denied", message: "This shell has no Ovis agent run.", details: { ovis_code: "not_granted" } } });
    return 1;
  }
  await streamEvents(to, args, print);
  return failed ? 1 : 0;
}
