import { settings } from "./settings.ts";

type Kind = "question" | "done";

/** The old client's two notes: up where somebody is asked, down where work ended. */
const NOTES = { question: [660, 880], done: [880, 660] } as const, GAP_S = .16, LENGTH_S = .3;
/** So long a window waits for what the others say of the same thing. */
const TURN_MS = 200, KEPT_MS = 60_000;

let audio: AudioContext | undefined;
/** Until when it sounds, and whether that asks something. */
let ends = 0, asks = false;
/** By what is told, the least number a window named for it: that window sounds. Below them all is one where it sounded or somebody looks at it. */
const least = new Map<string, number>(), DONE = -1;
const windows = settings.sound && "BroadcastChannel" in window ? new BroadcastChannel("ovis-next-sound") : null;
const hear = ([key, number]: readonly [string, number]): void => {
  if (!least.has(key)) setTimeout(() => least.delete(key), KEPT_MS);
  least.set(key, Math.min(number, least.get(key) ?? 1));
};
if (windows) windows.onmessage = ({ data }: MessageEvent<[string, number]>) => { hear(data); };

/** A page may sound only after a press on it, which an iPhone's call or another app undoes. */
if (settings.sound && "AudioContext" in window) for (const kind of ["pointerdown", "pointerup", "keydown"]) window.addEventListener(kind, () => {
  if (!audio || audio.state === "closed") audio = new AudioContext();
  if (audio.state !== "running") void audio.resume().catch(() => {});
}, { capture: true, passive: true });

/** Sounds for what `key` names, in one of the windows that are open; in none where somebody `looks` at it. */
export function sound(kind: Kind, key: string, looks: boolean): void {
  if (!settings.sound || (!looks && audio?.state !== "running")) return;
  const say = (number: number): void => { hear([key, number]); windows?.postMessage([key, number]); };
  const mine = looks ? DONE : Math.random();
  say(mine);
  if (!looks) setTimeout(() => {
    if (least.get(key) !== mine || audio?.state !== "running") return;
    say(DONE);
    play(audio, kind);
  }, windows ? TURN_MS : 0);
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
