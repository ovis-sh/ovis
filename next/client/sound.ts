import { run } from "./kept.ts";
import { settings } from "./settings.ts";

type Kind = "question" | "done";

/** The old client's two notes: up where somebody is asked, down where work ended. */
const NOTES = { question: [660, 880], done: [880, 660] } as const, GAP_S = .16, LENGTH_S = .3;
/** So long a window waits for one that has it open, and may be told a little later. */
const TURN_MS = 1_000, KEPT_MS = 3_600_000;

let audio: AudioContext | undefined;
/** Until when it sounds, and whether that asks something. */
let ends = 0, asks = false;
/** Whether no other window took this before, by the store they share: what one tells the other may come too late, and the browser's locks are only for a page with https. */
async function take(key: string): Promise<boolean> {
  let isFirst = true;
  await run("readwrite", (all) => {
    const asked: IDBRequest<[key: string, at: number][] | undefined> = all.get("sounded");
    asked.onsuccess = () => {
      const now = Date.now(), before = asked.result?.filter(([, at]) => now - at < KEPT_MS) ?? [];
      isFirst = !before.some(([taken]) => taken === key);
      if (isFirst) all.put([...before, [key, now]], "sounded");
    };
    return asked;
  });
  return isFirst;
}

/** A page may sound only after a press on it, which an iPhone's call or another app undoes. */
if (settings.sound && "AudioContext" in window) for (const kind of ["pointerdown", "pointerup", "keydown"]) window.addEventListener(kind, () => {
  if (!audio || audio.state === "closed") audio = new AudioContext();
  if (audio.state !== "running") void audio.resume().catch(() => {});
}, { capture: true, passive: true });

/** Sounds for what `key` names, in one of the windows that are open; in none where somebody `looks` at it. */
export function sound(kind: Kind, key: string, looks: boolean): void {
  if (!settings.sound || (!looks && audio?.state !== "running")) return;
  if (looks) void take(key);
  else setTimeout(async () => {
    if (audio?.state === "running" && await take(key)) play(audio, kind);
  }, TURN_MS);
}

/** Of several at once one is heard, but a question also after work that ended. */
function play(audio: AudioContext, kind: Kind): void {
  const now = audio.currentTime, busy = ends > now;
  if (busy && (kind === "done" || asks)) return;
  const start = busy ? ends : now;
  NOTES[kind].forEach((frequency, i) => {
    const tone = audio.createOscillator(), loud = audio.createGain(), at = start + i * GAP_S;
    tone.frequency.value = frequency;
    // from near silence and back: a note that begins or ends at once clicks
    loud.gain.setValueAtTime(.0001, at);
    loud.gain.exponentialRampToValueAtTime(.25, at + .015);
    loud.gain.exponentialRampToValueAtTime(.0001, at + LENGTH_S);
    tone.connect(loud).connect(audio.destination);
    tone.start(at);
    tone.stop(at + LENGTH_S);
  });
  [ends, asks] = [start + GAP_S + LENGTH_S, kind === "question"];
}
