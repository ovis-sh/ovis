import * as z from "zod/mini";

/**
 * How the Ovis of a machine that herdr-core reaches is asked for a file: `ovis read-file <Asked as JSON>` is run there. It
 * asks the Ovis that runs there, which decides by its own rules, and prints a `Told` as one line of JSON, and then the bytes.
 */
export interface Asked {
  /** What stands behind `/v1/files?`. */
  query: string;
  /** Its `Range`, and as `If-None-Match` the tag of what is known already. */
  range?: string;
  known?: string;
  /** So many bytes of the answer are here already. */
  skip: number;
}

/** `off`: an Ovis is installed there, and none runs that is known to be this person's. `more`: the answer goes on behind these bytes. Each part is asked for anew, and the `etag` among the headers tells that it is of the same answer. `clock`: the one that a chat says, which goes on between two parts and so is not in their bytes. */
export type Told = { off: true } | { status: number; headers: Record<string, string>; more: boolean; clock?: number | undefined };

/** herdr-core carries 8 MB of what a program says: what stands before the bytes has room in the rest. */
export const MOST_AT_ONCE = 7_000_000;

/**
 * The same of a conversation: `ovis read-chat` reads an `AskedChat` as JSON from its input, as others there can see what a
 * program is started with. It answers `/v1/panes/:pane/chat`, an entry of it, or the picture `n` of that, and prints a
 * `Told`. The record stays on that machine: only what somebody looks at leaves it.
 */
export interface AskedChat { pane: string; entry?: string; n?: number; query: string; skip: number; left?: AskedLeft }

/** Asks instead, with `POST`, whether the pane is in another conversation by now: `{ left }`. `said`: words of ours that stand in its line for messages. `conversation`: null for one that has no name yet, as nothing is said in it. */
export const AskedLeft = z.object({ conversation: z.nullable(z.string().check(z.minLength(1))), said: z.string(), program: z.optional(z.string()), stopping: z.optional(z.literal(true)) });
export type AskedLeft = z.infer<typeof AskedLeft>;
