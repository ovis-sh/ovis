import { rm } from "node:fs/promises";
import { join } from "node:path";
import type { Aside } from "../agent.ts";
import { run } from "../homes.ts";
import { jsonOf } from "../models.ts";
import { BRAIN } from "./records.ts";

/** It has no copy to give, and its own `/btw` leaves a card open in the terminal: another conversation is asked, and taken away. */
export const aside: Aside = {
  // it ends by itself before anybody loses patience, or nobody would know what to take away
  run: (_, folder, words) => ({ argv: ["agy", "--output-format", "json", "--disable-slash-commands", "--print-timeout", "140s", "-p", words], folder }),
  read: jsonOf(({ status, response, conversation_id: left }) => ({ ...typeof left === "string" && /^[\da-f-]{36}$/.test(left) && { left }, ...status === "SUCCESS" ? { text: String(response) } : { failed: true as const } })),
  // its command leaves the folder there
  clear: async (left) => { if (await run(["agy", "conversations", "clean", "-y", left], 30_000) !== null) await rm(join(BRAIN, left), { recursive: true, force: true }); },
};
