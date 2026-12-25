import { type ReactNode, useContext, useEffect, useRef, useState } from "react";
import type { Attached } from "../outbox.ts";
import { isHeic, photo } from "../photo.ts";
import { address, download } from "../way.ts";
import { BoxAddress } from "./linked.tsx";
import { Live } from "./markdown.tsx";
import { more } from "./more-words.ts";
import { Viewer } from "./picture.tsx";
import { t } from "./words.ts";

const isHere = (url: string): boolean => /^(?:data|blob):/.test(url);
/** Where the browser finds the picture at `url`; undefined until that is known, and null where it did not come. One that did not come is asked for again with the next connection. */
function useSource(url: string, live: boolean): string | null | undefined {
  const [made, setMade] = useState<{ url: string; src: string | null } | null>(null), failed = useRef(false), connected = useRef(live);
  const [again, setAgain] = useState(0);
  useEffect(() => { connected.current = live; if (live && failed.current) setAgain((n) => n + 1); }, [live]);
  useEffect(() => {
    if (!address || isHere(url)) return;
    const over = new AbortController(), began = connected.current, show = (src: string | null): void => {
      if (over.signal.aborted) return;
      failed.current = src === null;
      setMade({ url, src });
      // the connection came while it was still being asked for without one
      if (src === null && !began && connected.current) setAgain((n) => n + 1);
    };
    address(url, over.signal).then(show, () => show(null));
    return () => { over.abort(); failed.current = false; setMade(null); };
  }, [url, again]);
  return address && !isHere(url) ? made?.url === url ? made.src : undefined : url;
}

interface Shown { src: string; url: string; label: string }
/** The pictures that stand together, of which one is seen large and leads to the next. */
interface Together { isOpen: boolean; open: () => void; /** What is drawn of it by now, or null. */ tell: (shown: Shown | null) => void }

const Large = ({ of: { src, url, label }, nearby, close }: { of: Shown; nearby?: { n: number; all: number; go: (by: number) => void }; close: () => void }) =>
  <Viewer src={src} name={label || more.picture} {...!(download ? isHere(url) : url.startsWith("blob:")) && { file: url }} {...nearby && { nearby }} close={close} />;

/** One picture; a press shows it over the whole window. `children` stand there where it did not come or the browser cannot draw it, and `sign` upon it. `early` is the same one on this device, drawn until the PC's is here. */
export function Shot({ url, label, look, room = "", sign, early, among, children }: { url: string; label: string; look: string; room?: string; sign?: ReactNode; early?: string | undefined; among?: Together; children?: ReactNode }) {
  const [alone, setAlone] = useState(false), large = among?.isOpen ?? alone, [broken, setBroken] = useState(""), live = useContext(Live), there = useSource(url, live);
  const [first] = useState(early), [isOver, setOver] = useState(false), here = isOver ? undefined : first, src = here ?? there;
  // not under somebody who looks at it large
  useEffect(() => {
    if (!here || !there || large) return;
    const image = new Image();
    image.onload = () => setOver(true);
    image.src = there;
    return () => { image.onload = null; };
  }, [here, there, large]);
  useEffect(() => {
    if (!here) return;
    held.add(here);
    return () => { held.delete(here); drop(here); };
  }, [here]);
  useEffect(() => { if (live) setBroken(""); }, [live]);
  const isThere = src && broken !== url;
  useEffect(() => { among?.tell(isThere ? { src, url, label } : null); });
  if (broken === url || src === null) return <>{children}</>;
  return <>
    <button type="button" aria-label={label || more.picture} aria-busy={!src} className={`${room} relative max-w-full min-w-11 cursor-zoom-in overflow-hidden rounded-md border border-hair-strong bg-raised align-top hover:border-line-strong`}
      onClick={() => { if (among) among.open(); else setAlone(true); }}>
      {src && <img loading={first ? "eager" : "lazy"} decoding={first ? "sync" : "auto"} src={src} alt="" draggable={false} className={look} onError={() => { if (here) setOver(true); else setBroken(url); }} />}{sign}
    </button>
    {alone && src && <Large of={{ src, url, label }} close={() => setAlone(false)} />}
  </>;
}

const NAME = "min-w-0 truncate rounded-sm bg-raised px-2 py-px text-xs text-dim";
/** The pictures of a message, or those a tool answered with. Those somebody sent, by their `names`, are of one size where they are several, so their room is there before anybody knows how wide they are, and have the numbers that the agent knows them by. `paths`: where they lie on the PC. */
export function Shots({ urls, names, paths }: { urls: readonly string[]; names?: readonly string[]; paths?: readonly string[] }) {
  const several = names !== undefined && urls.length > 1, address = useContext(BoxAddress), room = several ? "size-36" : "";
  const drawn = useRef(new Map<number, Shown>()), [open, setOpen] = useState<number | null>(null), shown = open === null ? undefined : drawn.current.get(open);
  // those that did not come are passed over
  const there = [...drawn.current.keys()].filter((i) => i < urls.length).sort((a, b) => a - b), at = there.indexOf(open ?? -1);
  return <>{urls.map((url, i) => {
    const label = !names ? more.pictureOf(i + 1, urls.length) : several ? `${t.image(i + 1)}: ${names[i]!}` : names[i]!, file = paths && address(paths[i]!, true);
    return <Shot key={i} url={url} label={label} room={room} among={{ isOpen: open === i, open: () => setOpen(i), tell: (now) => { if (now) drawn.current.set(i, now); else drawn.current.delete(i); } }} early={paths && [...lately].findLast(([, { path }]) => path === paths[i])?.[0]} look={several ? "size-full object-cover" : "h-35.5 w-auto min-w-11 max-w-full object-cover object-top"}
      sign={several && <b className="absolute bottom-1 left-1 rounded-sm bg-raised px-1.5 text-xs font-medium text-strong">{t.image(i + 1)}</b>}>
      <span className={`flex max-w-full items-end self-end ${room}`}>{file ? <a className={`${NAME} hover:text-strong hover:underline touch:py-3`} href={file} title={paths![i]}>{label}</a> : <span className={NAME}>{label}</span>}</span>
    </Shot>;
  })}{shown && <Large of={shown} {...there.length > 1 && { nearby: { n: at + 1, all: there.length, go: (by: number) => setOpen(there[(at + by + there.length) % there.length]!) } }} close={() => setOpen(null)} />}</>;
}

/** The pictures that went from here a moment ago, by their addresses on this device, and which of those a row of the record draws. */
const lately = new Map<string, Attached>(), held = new Set<string>(), LATELY_MS = 30_000;
const drop = (url: string): void => { URL.revokeObjectURL(url); lately.delete(url); };
/** The pictures of a message that is on its way. */
export function Leaving({ files }: { files: readonly Attached[] }) {
  const [urls, setUrls] = useState<readonly string[]>([]);
  useEffect(() => {
    const made = files.map((one) => { const url = URL.createObjectURL(one.file); lately.set(url, one); return url; });
    setUrls(made);
    return () => { setTimeout(() => { for (const url of made) if (!held.has(url)) drop(url); }, LATELY_MS); };
  }, [files]);
  return <Shots urls={urls} names={files.map(({ name }) => name)} />;
}
/** One that waits in the box to be sent. */
export function Thumb({ file }: { file: Blob }) {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    const made = URL.createObjectURL(file);
    setUrl(made);
    return () => URL.revokeObjectURL(made);
  }, [file]);
  return <img src={url} alt="" className="-ml-1 size-8 flex-none rounded-sm object-cover" />;
}
/** Which photos in the box go as they are, since this browser cannot draw them. */
export function Unchanged({ files }: { files: readonly File[] }) {
  const [names, setNames] = useState<readonly string[]>([]);
  useEffect(() => {
    let over = false;
    setNames([]);
    for (const file of files) if (isHeic(file)) void photo(file).then((drawn) => { if (drawn === file && !over) setNames((all) => [...all, file.name]); });
    return () => { over = true; };
  }, [files]);
  return names.length === 0 ? null : <p className="px-4 pt-2 text-xs text-dim" role="status">{more.unchanged(names.join(", "))}</p>;
}
