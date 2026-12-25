/** The screen of this device stays lit while somebody looks at the page: a browser takes that back by itself once nobody does. One that saves its battery may refuse. */
export function stayAwake(): () => void {
  const { wakeLock } = navigator as { wakeLock?: WakeLock };
  if (!wakeLock) return () => {};
  let over = false, held: WakeLockSentinel | undefined;
  const ask = (): void => {
    if (!document.hidden) wakeLock.request("screen").then((lock) => { if (over) void lock.release(); else held = lock; }, () => {});
  };
  ask();
  document.addEventListener("visibilitychange", ask);
  return () => { over = true; document.removeEventListener("visibilitychange", ask); void held?.release(); };
}
