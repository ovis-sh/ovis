import type { Json } from "./jsonl.ts";

/** What a person reads of a call: what the agent says it is for, else the command, the file or the words it is about. */
export const summaryOf = ({ name, input }: { name: string; input: Json }): string =>
  firstLine(input["command"] === undefined && input["prompt"] === undefined ? null : input["description"]) ?? shownOf(input) ?? firstLine(input["description"]) ?? name;

/** What the agent's screen shows of a call. */
export const shownOf = (input: Json): string | null =>
  [input["command"], input["file_path"], input["notebook_path"], input["target_file"], input["path"], input["pattern"], input["query"], input["url"], input["target_directory"], input["skill"], input["questions"]?.[0]?.question ?? input["questions"]?.[0]?.title].map(firstLine).find(Boolean) ?? null;
const firstLine = (value: unknown): string | null => typeof value === "string" && value.trim() ? value.trim().split("\n")[0]! : null;
