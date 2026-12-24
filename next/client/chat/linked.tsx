import { createContext, type ReactNode, useContext } from "react";
import { addressIn } from "../address.ts";
import { isLocalPage } from "../box/pages.ts";
import type { Token } from "./code.tsx";
import { Drawing, isDrawing } from "./drawing.tsx";

/** The address of the box that shows a file or a local page of the PC, as the text names it; null where it has none. `whole`: all of it is the name of a file, also `notes:12`. */
export const BoxAddress = createContext<(named: string, whole?: boolean) => string | null>(() => null);

const WRITTEN = /(?<![\w/.@-])(?:https?:\/\/(?=[\p{L}\d[])|www\.(?=[\w-]+\.[a-z]))[^\s<>"'`|\\^{}\p{Cc}]+/giu;

/** The addresses in code or in what a command printed, and where each begins. One that a program fills in, `https://${host}/`, is none yet. */
export function addressesIn(text: string): { at: number; address: string }[] {
  return Array.from(text.matchAll(WRITTEN), ({ 0: written, index: at }) => {
    if (text[at + written.length] === "{") return [];
    let address = addressIn(written);
    // what closes the sentence, the call or the list around it
    for (let last; last !== address;) {
      last = address;
      address = address.replace(/[.,:;!?*_~$]+$/, "");
      for (const [open, shut] of ["()", "[]"]) if (address.endsWith(shut!) && address.split(open!).length < address.split(shut!).length) address = address.slice(0, -1);
    }
    return URL.canParse(address.replace(/^www\./i, "https://$&")) ? [{ at, address }] : [];
  }).flat();
}

/** Text as it is, in its colours where it has some, whose addresses can be pressed. */
export function Linked({ text, tokens = [{ text, type: undefined }] }: { text: string; tokens?: readonly Token[] }) {
  const box = useContext(BoxAddress), drawn = isDrawing(text), all: ReactNode[] = [];
  let at = 0, inside: ReactNode[] = [];
  const links = addressesIn(text);
  for (const { text: whole, type } of tokens) {
    for (let rest = whole; rest;) {
      const link = links[0], end = link ? at < link.at ? link.at : link.at + link.address.length : Infinity, part = rest.slice(0, end - at), key = at;
      const shown = type ? <span key={key} className={`c-${type}`}>{part}</span> : <Drawing key={key} text={part} drawn={drawn} />;
      (link && at >= link.at ? inside : all).push(shown);
      at += part.length;
      rest = rest.slice(part.length);
      if (!link || at < end || end === link.at) continue;
      const href = link.address.replace(/^www\./i, "https://$&"), here = isLocalPage(href) ? box(href) : null;
      all.push(<a key={`a${link.at}`} className="linked" href={here ?? href} {...here ? {} : { target: "_blank", rel: "noreferrer" }}>{inside}</a>);
      inside = [];
      links.shift();
    }
  }
  return <>{all}</>;
}
