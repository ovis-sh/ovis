import { readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Records } from "../agent.ts";
import { type Json, jsonlRecords, type Told } from "../jsonl.ts";

/** A file's folder is named after the one pi ran in, `/` as `-`: whole in pi's own, from the home folder on in omp's. */
const inFolder = (name: string, folder: string): boolean =>
  folder.replace(/[/\\:]/g, "-").endsWith(`-${name.replace(/^-+|-+$/g, "")}`);

/** The one herdr names, then those of this folder, then all others, the newest first. */
const of = (sessions: string): Records["of"] => async ({ folder, session }) => {
  const files = await Promise.all((await readdir(sessions).catch(() => [])).map(async (name) =>
    (await readdir(join(sessions, name)).catch(() => [])).filter((file) => file.endsWith(".jsonl"))
      .map((file) => ({ path: join(sessions, name, file), rank: session && join(sessions, name, file).includes(session) ? 2 : inFolder(name, folder) ? 1 : 0 }))));
  const found = await Promise.all(files.flat().map(async (file) => await stat(file.path).then(({ mtimeMs }) => ({ ...file, at: mtimeMs }), () => null)));
  return found.flatMap((file) => file ?? []).sort((a, b) => b.rank - a.rank || b.at - a.at).slice(0, 40).map(({ path }) => path);
};

export const note = (line: Json, text: unknown): Told[] =>
  typeof text === "string" && text.trim() ? [{ type: "note", at: timeOf(line), text: text.trim() }] : [];
export const user = (line: Json, text: string): Told[] => text.trim() ? [{ type: "user", at: timeOf(line), text: text.trim(), files: [] }] : [];
const timeOf = (line: Json): number | null => Date.parse(line["timestamp"]) || null;

export const textOf = (content: unknown): string => typeof content === "string" ? content
  : Array.isArray(content) ? content.map((block) => block.type === "text" ? block.text : `[${block.type}]`).join("\n") : "";

/** A skill somebody asked for stands before their words, all of it; on the screen it is one line. */
const SKILL = /^(?:The user explicitly invoked the "([^"]+)" skill\.[^\n]*\n\n<skill-instruction [^>]*>\n[^]*?\n<\/skill-instruction>|<skill name="([^"]+)"[^>]*>\n[^]*?\n<\/skill>)\s*/;
function asked(text: string): string {
  const [skill, name, other] = SKILL.exec(text) ?? [];
  if (!skill) return text;
  const rest = asked(text.slice(skill.length)).replace(/^<user-request>\n([^]*)\n<\/user-request>$/, "$1");
  return `/skill:${name ?? other} ${rest}`;
}

/** What a line of pi, and of the programs made from it, says to a person. */
export function tell(line: Json): Told[] {
  const at = timeOf(line), message: Json = line["message"] ?? {};
  switch (line["type"]) {
    case "compaction": return note(line, `Conversation summarized\n\n${line["summary"] ?? ""}`);
    case "branch_summary": return note(line, line["summary"]);
    // what an extension says, or wakes the agent with
    case "custom_message": return line["display"] === false ? []
      : line["customType"] === "skill-prompt" ? user(line, `/skill:${line["details"]?.name} ${line["details"]?.args ?? ""}`)
      : note(line, textOf(line["content"]).replace(/^<system-(?:notice|reminder)>\s*([^]*?)\s*<\/system-(?:notice|reminder)>$/, "$1"));
    case "message": break;
    default: return [];
  }
  switch (message["role"]) {
    // omp writes in the person's place too, and says so
    case "user": return message["attribution"] === "agent" ? note(line, textOf(message["content"])) : user(line, asked(textOf(message["content"])));
    case "assistant": return [
      ...((message["content"] ?? []) as Json[]).flatMap((block): Told[] => {
        if (block["type"] === "toolCall") {
          const { i, summary, task_summary, ...input }: Json = block["arguments"] ?? {};
          const tasks = Array.isArray(input["tasks"]) ? (input["tasks"] as Json[]).flatMap((task) => task["task_summary"] ?? task["description"] ?? []) : [];
          const purpose = i ?? summary ?? task_summary ?? (tasks.join(" · ") || undefined);
          return [{ type: "call", at, call: block["id"], name: block["name"], input: { ...input, ...purpose === undefined ? {} : { description: purpose } } }];
        }
        const text = block["type"] === "text" ? block["text"] : block["type"] === "thinking" ? block["thinking"] : "";
        return text?.trim() ? [{ type: block["type"], at, text }] : [];
      }),
      ...note(line, message["errorMessage"]),
    ];
    case "toolResult": return [{ type: "answer", call: message["toolCallId"], ok: message["isError"] !== true, text: textOf(message["content"]) }];
    // a command somebody ran with `!`
    case "bashExecution": return [
      ...user(line, `! ${message["command"]}`),
      ...note(line, message["output"]),
    ];
    default: return [];
  }
}

/** Each line names the one it follows. What works beside the conversation writes lines that nothing follows. */
const place = (line: Json) => typeof line["id"] !== "string" || line["type"] === "model_usage" ? null : line["type"] === "session" ? { id: "", parent: null, prompt: false } : {
  id: line["id"], parent: line["parentId"] ?? "",
  prompt: ["user", "bashExecution"].includes(line["message"]?.role) || ["branch_summary", "model_change", "thinking_level_change", "session_info", "label"].includes(line["type"]),
};

export const piRecords = (home: string, own: (line: Json) => Told[] = tell): Records =>
  jsonlRecords({ of: of(join(homedir(), home, "agent", "sessions")), tell: own, place });

export const records = piRecords(".pi");
