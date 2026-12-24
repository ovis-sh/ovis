import { Database } from "bun:sqlite";
import { existsSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";
import type { Records, Running } from "../agent.ts";
import { type Home, homesFor } from "../homes.ts";
import { modelOf } from "./models.ts";
import { type Json, jsonlRecords, patched, pictureOf, picturesOf, planOf, titled, type Told, unescaped } from "../jsonl.ts";

/** Codex's own list of its conversations in this home; null where there is none yet. */
function threads(home: string): Database | null {
  const list = (existsSync(home) ? readdirSync(home) : []).filter((name) => /^state_\d+\.sqlite$/.test(name)).sort().at(-1);
  return list ? new Database(join(home, list), { readonly: true }) : null;
}

interface Row { path: string; named: number; here: number; at: number }
/** The conversation herdr names, then this folder's, the one its command names among them as `/new` leaves that, and all others by Codex's own list: one goes on in any folder. An old one is compressed. */
async function newest({ folder, processes, session, past }: Running): Promise<string[]> {
  const words = processes.flatMap(({ argv }) => argv);
  const named = [session ?? "", words[words.indexOf("resume") + 1] ?? ""].map((name) => /[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}/.exec(name)?.[0] ?? "");
  const found = (await homesFor({ processes, past }, ".codex", "CODEX_HOME")).flatMap(({ at }) => {
    try {
      using list = threads(at);
      // the rest is what programs and Codex's own helpers said to it
      return list?.query<Row, string[]>(`SELECT rollout_path AS path, id = ?1 AS named, id = ?2 OR cwd IN (?3, '\\\\?\\' || ?3) AS here, updated_at AS at FROM threads
        WHERE id IN (?1, ?2) OR (source IN ('cli', 'vscode') AND archived = 0)
        ORDER BY id IN (?1, ?2) DESC, here DESC, at DESC LIMIT 40`).all(...named as [string, string], folder) ?? [];
    } catch { return []; /* a copy, or an older Codex's */ }
  });
  return found.sort((a, b) => b.named - a.named || b.here - a.here || b.at - a.at).map(({ path }) => path).filter((path) => existsSync(path) || (past && existsSync(`${path}.zst`)));
}

/** What a home's list says of a conversation. */
function listed(home: string, record: string): Json | null | undefined {
  using list = threads(home);
  // most files end with their conversation's id, which the list finds at once
  const at = (where: string, ...values: string[]): Json | null | undefined => list?.query<Json, string[]>(`SELECT * FROM threads WHERE ${where}rollout_path = ?`).get(...values, record);
  return at("id = ? AND ", basename(record, ".jsonl").slice(-36)) ?? at("");
}
/** The home of these processes: where several may be it, the one that conversation went on in last. One that began as a copy of another lists the same. */
export async function homeOf(processes: Running["processes"], record?: string): Promise<Home> {
  const homes = await homesFor({ processes }, ".codex", "CODEX_HOME");
  if (!record || homes.length === 1) return homes[0]!;
  const last = homes.map(({ at }): number => { try { return listed(at, record)?.["updated_at"] ?? 0; } catch { return 0; } });
  return homes[last.indexOf(Math.max(...last))]!;
}

const about: Records["about"] = (record) => {
  // an older Codex has no names
  const row = listed(/^(.*)[\\/](?:archived_)?sessions[\\/]/s.exec(record)?.[1] ?? "", record), title: string | undefined = row?.["name"] || row?.["title"] || row?.["first_user_message"];
  return Promise.resolve(row && title ? { resume: row["id"], folder: row["cwd"].replace(/^\\\\\?\\(?=[a-z]:\\)/i, ""), title: titled(title), at: row["updated_at"] * 1000 } : null);
};

/** What stands around a picture. */
const LABEL = /^\s*<(?:image\b[^>]*|\/image)>\s*$/;
/**
 * What Codex tells the model in the person's place, as it knows that itself (codex-rs/core/src/context): by all of a part,
 * for somebody may write of such words or paste them into their own.
 */
const CONTEXT = new RegExp(`^\\s*(?:# AGENTS\\.md instructions[^]*</INSTRUCTIONS>|<(${[
  "environment_context", "permissions instructions", "user_instructions", "turn_aborted", "subagent_notification", "agent_message_board_notification", "skill", "codex_internal_context", "goal_context",
  "recommended_plugins", "hook_prompt", "external_\\w+",
  // of a review, which stands in the answer after it once more
  "user_action",
].join("|")})\\b[^>]*>[^]*</\\1>)\\s*$`, "i");
/** What somebody did with their goal, in words of Codex's own. */
const GOAL = /^<codex_internal_context source="user_goal">\s*(?:User set the goal: (.*)|User set goal status: "(paused|active)"|User (cleared) the goal)/;
/** What a schedule says for somebody, or they said to its voice. */
const SPOKEN = /^<(heartbeat|realtime_delegation)>[^]*?<(instructions|input)>\s*([^]*?)\s*<\/\2>[^]*<\/\1>$/;

/** The command that somebody gave, where Codex tells the model only what came of it. */
function goalOf(text: string): string | null {
  const [, set, status, cleared] = GOAL.exec(text) ?? [];
  if (!set) return cleared ? "/goal clear" : status ? `/goal ${status === "paused" ? "pause" : "resume"}` : null;
  // one that is too long is left out, and no JSON stands there
  try { return `/goal ${JSON.parse(set) as string}`; } catch { return "/goal …"; }
}

const ASIDE = "request_user_input_async";
const editedBy = (changes: Record<string, Json>): Told[] => [{ type: "edited", edits: Object.entries(changes).flatMap(([path, { type, move_path }]) => patched(type, path, move_path)) }];

const planning = (mode: unknown): Told[] => typeof mode === "string" ? [{ type: "runs", runs: { plans: mode === "plan" } }] : [];

/** Which of its memories an answer used is for itself, and its own screen leaves that out; in code it is somebody's word. */
const MEMORIES = /(`+)[^]*?\1(?!`)|<oai-mem-citation>[^]*?(?:<\/oai-mem-citation>|$)/g;
const withoutMemories = (text: string): string => text.includes("<oai-mem-citation>") ? text.replace(MEMORIES, (part) => part.startsWith("`") ? part : "") : text;

function tell(line: Json): Told[] {
  const at = Date.parse(line["timestamp"]) || null, payload: Json = line["payload"] ?? {};
  const note = (text: unknown): Told[] => typeof text === "string" && text ? [{ type: "note", at, text }] : [];
  const text = (type: "text" | "thinking", words: string, update = false): Told[] => words.trim() ? [type === "text" && update ? { type, at, text: words.trim(), update } : { type, at, text: words.trim() }] : [];
  if (line["type"] === "compacted") return [{ type: "note", at, text: "", of: "summary" }];
  // going back to an earlier message goes on in a new file, which begins there
  if (line["type"] === "session_meta") return payload["history_base"] ? note("Conversation reverted to this point") : [];
  if (line["type"] === "turn_context") return [{ type: "runs", runs: { model: modelOf(payload["model"]), effort: payload["effort"] ?? null } }];
  switch (payload["type"]) {
    case "token_count": {
      const { last_token_usage: last, model_context_window: window }: Json = payload["info"] ?? {};
      return last?.total_tokens > 0 && window > 0 ? [{ type: "runs", runs: { context: { used: last.total_tokens, window } } }] : [];
    }
    case "task_started": return planning(payload["collaboration_mode_kind"]);
    case "thread_settings_applied": return planning(payload["thread_settings"]?.collaboration_mode?.mode);
    case "turn_aborted": return [...note(payload["reason"] === "interrupted" ? "Conversation interrupted" : null).map((told) => ({ ...told, of: "stop" as const })), { type: "over" }];
    case "task_complete": return [...note(payload["error"]?.message).map((told) => ({ ...told, failed: true as const })), { type: "over" }];
    case "reasoning": return text("thinking", textOf(payload["summary"]));
    case "message": return payload["role"] === "user" ? said(payload["content"], at, payload["internal_chat_message_metadata_passthrough"]?.content_item_kinds)
      : payload["role"] === "assistant" ? text(payload["channel"] === "analysis" ? "thinking" : "text", withoutMemories(textOf(payload["content"])), payload["phase"] === "commentary") : [];
    case "item_completed": {
      const item: Json = payload["item"] ?? {};
      if (item["type"] === "EnteredReviewMode") {
        const { type, instructions } = item["target"] ?? {};
        return [{ type: "user", at, text: type === "custom" ? `/review ${instructions}` : "/review", files: [] }, ...type === "custom" ? [] : note(item["user_facing_hint"])];
      }
      if (item["type"] === "FileChange" && item["status"] === "completed") return editedBy(item["changes"]);
      // what it says while its turn goes on. What it asks then is told with the call
      return item["delivery"] === "async" && !item["questions"] ? text("text", textOf(item["content"]), true) : [];
    }
    // the same in a conversation that an older Codex began
    case "patch_apply_end": return payload["success"] ? editedBy(payload["changes"]) : [];
    case "image_generation_call": { const drawn = pictureOf(payload["result"]); return drawn.pictures ? [{ type: "text", at, text: "", update: true, ...drawn }] : []; }
    case "function_call": case "custom_tool_call": {
      const input = inputOf(payload["arguments"] ?? payload["input"]);
      // a question it goes on without: a message answers it
      if (payload["name"] === ASIDE) return text("text", ((input["questions"] ?? []) as Json[]).map(({ title, options }) => [title, ...(options ?? []).map((option: string) => `- ${option}`)].join("\n")).join("\n\n")).map((told) => ({ ...told, call: payload["call_id"] }));
      return [{ type: "call", at, call: payload["call_id"], name: payload["name"], input }, ...payload["name"] === "update_plan" ? planOf(at, input["plan"], "step") : []];
    }
    case "function_call_output": case "custom_tool_call_output": {
      const answer = textOf(payload["output"]);
      return [{ type: "answer", call: payload["call_id"], ok: !failed(answer), text: answer, ...picturesOf(payload["output"]) }];
    }
    default: return [];
  }
}

/** `kinds`: what each part is, as a newer Codex says it beside them. */
function said(content: unknown, at: number | null, kinds: unknown): Told[] {
  const all = (Array.isArray(content) ? content : []).map((part) => String(part.text ?? "")), whole = all.join("\n").trim(), spoken = SPOKEN.exec(whole)?.[3];
  const words = goalOf(whole) ?? (spoken === undefined ? all.filter((part, i) => !LABEL.test(part) && (!CONTEXT.test(part) || (Array.isArray(kinds) && kinds[i] === "user.text"))).join("\n").trim() : unescaped(spoken));
  const [, command, result] = /^<user_shell_command>\s*<command>\n([\s\S]*?)\n<\/command>\s*<result>\n([\s\S]*?)\s*<\/result>/.exec(words) ?? [];
  if (command) return [{ type: "user", at, text: `! ${command}`, files: [] }, { type: "note", at, text: result!.replace(/^Exit code: 0\nDuration: [^\n]*\nOutput:\n/, ""), of: "output" }];
  const [, reply] = /^<send_user_message_question_reply>\s*([\s\S]*?)\s*<\/send_user_message_question_reply>$/.exec(words) ?? [];
  let answers = words;
  try {
    if (reply) answers = (JSON.parse(reply) as { answer?: string }[]).map(({ answer }) => answer ?? "").join("\n");
  } catch { /* somebody's own words after all */ }
  // the answer to what it asked by the way begins no turn
  const held = picturesOf(content);
  return answers || held.pictures ? [{ type: "user", at, text: answers, files: [], ...held, ...reply && { during: true } }] : [];
}

/** The patches in a script, out of the quotes they are written in, and what stands around them; none where the end of one is missing. */
function patchesIn(script: string): { patches: string[]; around: string } {
  const patches: string[] = [];
  let around = "", at = 0;
  for (let from; (from = script.indexOf("*** Begin Patch", at)) >= 0;) {
    const quote = script[from - 1];
    if (quote !== '"' && quote !== "`" && quote !== "'") return { patches: [...patches, script.slice(from)], around: around + script.slice(at, from) };
    let end = from;
    while (end < script.length && script[end] !== quote) end += script[end] === "\\" ? 2 : 1;
    if (end >= script.length) return { patches: [], around: script };
    const inside = script.slice(from, end);
    patches.push(/String\.raw`$/.test(script.slice(0, from)) ? inside : unquoted(inside));
    around += `${script.slice(at, from)}…`;
    at = end;
  }
  return { patches, around: around + script.slice(at) };
}
const unquoted = (text: string): string => text.replace(/\\(u[\da-f]{4}|[^])/gi, (_, sign: string) => sign.length > 1 ? String.fromCharCode(parseInt(sign.slice(1), 16)) : ({ n: "\n", t: "\t", r: "\r" })[sign] ?? sign);

/** What a tool was given: JSON, or a script or a patch as it is. */
function inputOf(given: unknown): Json {
  if (typeof given !== "string") return {};
  try {
    const { cmd, ...rest } = JSON.parse(given);
    return cmd === undefined ? rest : { command: cmd, ...rest };
  } catch {
    const { patches, around } = patchesIn(given), patch = patches.length > 0 ? patches.join("\n") : given, files = [...patch.matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm)].map(([, file]) => file);
    // a script is known by the first command it runs
    const [, , cmd] = /\bcmd["']?\s*:\s*(["'`])((?:\\[^]|(?!\1)[^\\])*)\1/.exec(given) ?? [];
    const command = cmd?.replace(/\\([^])/g, (_, char: string) => ({ n: "\n", t: "\t" })[char] ?? char);
    return files.length > 0 ? { path: files.join(", "), patch, ...patches.length > 0 && /\btools(?:\.|\[["'`])(?!apply_patch\b)/.test(around) && { script: around } } : { ...command ? { command } : {}, script: given };
  }
}

const textOf = (content: unknown): string => typeof content === "string" ? content
  : Array.isArray(content) ? content.map((part) => part.text ?? `[${part.type}]`).join("\n") : "";

/** Codex keeps no sign of a failure but the words its runner puts first. */
const failed = (answer: string): boolean => /^(?:Script failed\b|(?:Process exited with code|Exit code:) [1-9]|apply_patch verification failed)/m.test(answer.slice(0, 2000)) && !/^Script completed\b/m.test(answer.slice(0, 2000));

export const records: Records = { ...jsonlRecords({ of: newest, tell }), about, anywhere: true };
