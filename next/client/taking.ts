/**
 * Has what the PC says taken in by a part of the client that is loaded for it, the last word alone. Where that part does not come it
 * is asked for again with the next word, and also without one, as the PC may say nothing more for long; not once it `isGone`,
 * as after an update of the PC.
 */
export function taking<T extends object>(bring: () => Promise<{ take: (told: T) => void }>, isGone: () => Promise<boolean>): (told: T) => void {
  let last: T | undefined, failed = false, asks = 0, again: ReturnType<typeof setTimeout> | undefined;
  const ask = (told: T, ms: number): void => {
    const mine = ++asks;
    clearTimeout(again);
    failed = false;
    bring().then(({ take }) => { if (mine === asks) take(told); }, async () => {
      if (mine !== asks) return;
      failed = true;
      if (!await isGone() && mine === asks) again = setTimeout(() => ask(told, Math.min(2 * ms, 30_000)), ms);
    }).catch((error: unknown) => { console.warn(error); });
  };
  return (told) => { if (told !== last || failed) { last = told; ask(told, 1_000); } };
}
