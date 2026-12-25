/** So much of a long file is read and parsed in one go, or one line where that is longer: some 3 ms of the one thread, on a busy PC three times that. */
export const PIECE = 256 * 1024;

let last: Promise<void> = Promise.resolve();

/**
 * Does `work`, a piece of something long, once whoever asked before has had their turn. After it the thread is free for a quarter
 * of the time it took: whoever waits for a page gets on, and whoever waits for all of this (today's list does) not much later.
 * With `rests` whoever asks sees to that itself, and those who stand behind it go on.
 */
export async function piece<T>(work: () => T, rests = false): Promise<T> {
  const before = last;
  let free!: () => void;
  last = new Promise((resolve) => { free = resolve; });
  await before;
  const began = performance.now();
  try { return work(); } finally { if (rests) setImmediate(free); else setTimeout(free, (performance.now() - began) / 4); }
}
