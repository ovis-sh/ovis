import { endedOf, type Json, type Told } from "../jsonl.ts";
import { note, piRecords, tell, textOf, timeOf, user } from "../pi/records.ts";

/** OmO wakes itself with lines it hides, as they are written for the model. What they tell of its tasks and its goal is told. */
function own(line: Json): Told[] {
  if (line["type"] === "custom_message") switch (line["customType"]) {
    case "goal-continuation": {
      const goal = /<untrusted_objective>([^]*?)<\/untrusted_objective>/.exec(textOf(line["content"]))?.[1] ?? "";
      return note(line, `Goal continues: ${goal.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&quot;", '"').replaceAll("&#39;", "'").replaceAll("&amp;", "&").trim()}`);
    }
    case "omo-senpi:wake": {
      const { details } = line, groups: Json[] = Array.isArray(details) ? details : details?.producerDetails ?? [];
      return groups.filter(({ customType }) => customType === "senpi-task.completion").flatMap(({ details }) => (details as Json[]).flatMap((task) =>
        [{ type: "note", at: timeOf(line), text: String(task["final_response"] ?? task["error"] ?? "").trim(), of: "task", title: String(task["name"] ?? task["task_id"]), ...endedOf(task["status"]) }]));
    }
    case "extension-user-message": return answered(line, line["content"]) ?? tell(line);
  }
  return (line["message"]?.role === "user" ? answered(line, line["message"].content) : null) ?? tell(line);
}

/** An answer that came while the agent went on stands in a frame, and words of the person's own under it, each behind its name. */
function answered(line: Json, content: unknown): Told[] | null {
  const [first = "", ...words] = typeof content === "string" ? [content] : (content as Json[]).map((block) => textOf([block]));
  const framed = /^\[Answer to question \S+\]\n([^]*)$/.exec(first)?.[1];
  if (framed === undefined || line["inputSource"] === "interactive") return null;
  if (framed.startsWith("The user did not answer")) return note(line, framed.split("\n")[0]);
  return user(line, words.reduce((text, word, at) => at % 2 === 0 ? text.replace(`(see ${word} below)`, () => words[at + 1] ?? "") : text, framed));
}

export const records = piRecords(".omo", own);
