import type { Aside } from "../agent.ts";
import { jsonOf } from "../models.ts";

export const aside: Aside = {
  copies: true,
  run: (record, folder, words) => ({ argv: ["codex", "exec", "--json", "--ephemeral", "--skip-git-repo-check", "-s", "read-only", "fork", record.slice(-"01a2a4a9-8c15-7513-a7d9-d563ed5008e1.jsonl".length, -".jsonl".length), "-"], input: words, folder }),
  read: jsonOf(({ type, item }) => type === "turn.failed" || type === "error" ? { failed: true as const } : type === "item.completed" && item.type === "agent_message" ? { text: String(item.text) } : undefined),
};
