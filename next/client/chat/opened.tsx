/** That the pane's agent opened a page, or uses a browser, in one line, until somebody has opened that page here too or put the line away. */
import { Globe, X } from "lucide-react";
import { useState } from "react";
import type { Pane } from "../../protocol/v1.ts";
import { addressOf } from "../box/files.ts";
import { isLocalPage } from "../box/pages.ts";
import { useNarrow } from "../parts.tsx";
import type { PcView } from "../pc.ts";
import { recall, remember } from "../remember.ts";
import { today } from "../way.ts";
import { more } from "./more-words.ts";

/** The openings that are no news on this device, the last ones. */
const SEEN = "ovis:next-pages-seen", MOST = 100;
function seen(): readonly string[] {
  try { const kept: unknown = JSON.parse(recall(SEEN) ?? "[]"); return Array.isArray(kept) ? kept.filter((one) => typeof one === "string") : []; } catch { return []; }
}

export function Opened({ pc, pane, own = pane, page: { url, at, driven } }: { pc: PcView; pane: string; own?: string | undefined; page: NonNullable<Pane["page"]> }) {
  const mark = `${pc.address}|${pane}|${at}`, [past, setPast] = useState(() => seen().includes(mark)), narrow = useNarrow();
  const pass = (): void => { remember(SEEN, JSON.stringify([mark, ...seen().filter((one) => one !== mark)].slice(0, MOST))); setPast(true); };
  if (past || !/^https?:\/\//i.test(url)) return null;
  return <div className="opened mx-auto w-full max-w-[calc(var(--chat-width)+1.5rem)] flex-none px-safe-3 pb-2"><p className="flex min-h-9 items-center gap-2 rounded-md border border-hair bg-panel pl-3 text-sm text-dim touch:min-h-11">
    <Globe size={14} className="flex-none" aria-hidden />
    <span className="flex-none">{driven ? more.usesBrowser : more.openedPage}</span>
    {/* what it presses and types there is shown by today's Ovis alone, beside its pane, for which a phone has no room. The line stays for whoever comes back while it does so */}
    {driven && !narrow ? <a className="mr-auto flex-none py-1.5 text-accent touch:py-3" title={url} href={today(pc.address, own, "chat")}>{more.showInOld}</a>
      // a site goes to the browser of this device: what the agent has of it is in one of its own
      : <a className="min-w-0 flex-1 truncate py-1.5 font-mono text-xs text-accent touch:py-3" title={url} onClick={pass} {...isLocalPage(url) ? { href: addressOf(pc, pane, url) } : { href: url, target: "_blank", rel: "noreferrer" }}>{url.replace(/^https?:\/\//i, "").replace(/\/$/, "")}</a>}
    <button type="button" className="grid size-9 flex-none place-items-center rounded-md hover:bg-hover hover:text-text touch:size-11" aria-label={more.putAway} title={more.putAway} onClick={pass}><X size={14} /></button>
  </p></div>;
}
