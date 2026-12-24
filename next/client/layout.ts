import { type Change, Changed, Failure } from "../protocol/v1.ts";
import { within } from "./outbox.ts";
import { fetch } from "./way.ts";
import { t } from "./words.ts";

/** What became of a change: the pane it made, or why it was not done. `unsure`: nobody answered, and it may have been done. */
export type Outcome = { pane: string | null } | { failed: string } | { unsure: true };

/** A new terminal may take ten seconds until something can be typed into it. */
const PATIENCE_MS = 30_000;

/** Asks a PC for a change to its workspaces. It is never sent again by itself: the list tells what was done. */
export async function change(address: string, wanted: Change): Promise<Outcome> {
  try {
    const answer = await fetch(`${address}/v1/layout`, { method: "POST", body: JSON.stringify(wanted), signal: within(PATIENCE_MS) });
    // no PC has heard of it
    if (answer.status === 503) return { failed: t.connection.lost };
    const said: unknown = await answer.json();
    if (answer.ok) return Changed.parse(said);
    // what is no answer of the PC's is one of what stands before it, that got none
    return { failed: Failure.parse(said).error.message };
  } catch { return { unsure: true }; }
}
