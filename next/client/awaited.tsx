import type { Later } from "./later.ts";
import { fetch, SERVED } from "./way.ts";
import { t } from "./words.ts";

/** What stands in the place of a large part until it is here, and where it did not come, a way to ask for it again. */
export function Awaited<T>({ part, says = t.opening }: { part: Later<T>; says?: string }) {
  const failed = part.useFailed();
  // after an update the PC has the files of this page no more, while it still answers: then only the new page has the part
  const again = (): void => { part.get().catch(async () => { if (SERVED && await fetch(location.pathname).then(({ ok }) => ok, () => false)) location.reload(); }); };
  return failed ? <p className="py-2 text-center text-sm text-blocked" role="alert">{t.notLoaded} <button type="button" className="min-h-11 px-2 font-medium text-accent" onClick={again}>{t.tryAgain}</button></p>
    : <p className="py-2 text-center text-sm text-dim">{says}</p>;
}
