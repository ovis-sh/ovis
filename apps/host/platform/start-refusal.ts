/**
 * A start this server refuses, in its own words. They go to its console, and to the launcher that started it
 * (`start-refused` over its channel: supervisor.ts, crates/ovis-launcher), which says them in the app where an update's
 * failure shows. A launcher of 0.5.18 or before does not know the message, and says only that the start failed.
 */
const MESSAGE = "start-refused";
/** how long the words may take to leave: a launcher that does not read holds no process that is about to end */
const TELL_MS = 1_000;
/** a reason is a sentence or two: anything longer is cut, as the launcher keeps it and every device shows it */
const REASON_LIMIT = 600;

/** What the server gave as its reason, or null for any other message. */
export function readStartRefusal(message: unknown): string | null {
  if (typeof message !== "object" || message === null) return null;
  const { type, reason } = message as { type?: unknown; reason?: unknown };
  return type === MESSAGE && typeof reason === "string" && reason.trim() !== "" ? reason.trim().slice(0, REASON_LIMIT) : null;
}

const sentence = (words: string): string => /[.!?]$/.test(words) ? words : `${words}.`;

/** Says why this server does not start. `said`: the words the console's line opens with, which a launcher has no use for. */
export async function tellRefusal(reason: unknown, said = ""): Promise<void> {
  const words = sentence(reason instanceof Error ? reason.message : String(reason));
  console.error(`${said}${words}`);
  if (typeof process.send !== "function") return;
  const { promise: sent, resolve } = Promise.withResolvers<void>();
  const timer = setTimeout(resolve, TELL_MS);
  try { process.send({ type: MESSAGE, reason: words }, undefined, undefined, () => resolve()); }
  catch { resolve(); } // the launcher is gone
  await sent;
  clearTimeout(timer);
}

/** tellRefusal, and the end of this process. */
export async function refuseStart(reason: unknown, said = ""): Promise<never> {
  await tellRefusal(reason, said);
  process.exit(1);
}
