import type { Aside } from "../agent.ts";
import { run } from "../homes.ts";
import { jsonOf } from "../models.ts";

export const aside: Aside = {
  copies: true,
  run: async (record, folder, words) => {
    // a server of the person's works outside the sandbox, and only by its name is it left out
    const servers = (JSON.parse(await run(["codex", "mcp", "list", "--json"], 10_000, folder) ?? "") as { name: string }[]).flatMap(({ name }) => ["-c", `mcp_servers.${name}.enabled=false`]);
    const thread = /[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}(?=\.jsonl$)/.exec(record)![0];
    return { argv: ["codex", "exec", "--json", "--ephemeral", "--skip-git-repo-check", "-s", "read-only", ...["hooks", "plugins", "apps"].flatMap((feature) => ["--disable", feature]), ...servers, "fork", thread, "-"], input: words, folder };
  },
  // `error` is also said of a connection that it then mends
  read: jsonOf(({ type, item }) => type === "turn.failed" ? { failed: true as const } : type === "item.completed" && item.type === "agent_message" && typeof item.text === "string" ? { text: item.text as string } : undefined),
};
