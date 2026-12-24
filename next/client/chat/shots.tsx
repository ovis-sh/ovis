import { type ReactNode, useContext, useEffect, useMemo, useRef, useState } from "react";
import { isPhoto, photo } from "../photo.ts";
import { address } from "../way.ts";
import { Live } from "./markdown.tsx";
import { more } from "./more-words.ts";
import { type Point, Viewer } from "./picture.tsx";

const isHere = (url: string): boolean => /^(?:data|blob):/.test(url);
/** Where the browser finds the picture at `url`; null until that is known. One that did not come is asked for again with the next connection. */
function useSource(url: string, live: boolean): string | null {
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
  return address && !isHere(url) ? made?.url === url ? made.src : null : url;
}

/** One picture; a press shows it over the whole window. `children` stand there where the browser cannot draw it. */
export function Shot({ url, label, look, room = "", children }: { url: string; label: string; look: string; room?: string; children?: ReactNode }) {
  const [at, setAt] = useState<Point | null>(null), [broken, setBroken] = useState(""), live = useContext(Live), src = useSource(url, live);
  useEffect(() => { if (live) setBroken(""); }, [live]);
  if (broken === url) return <>{children}</>;
  return <>
    <button type="button" aria-label={label || more.picture} className={`${room} max-w-full min-w-11 cursor-zoom-in overflow-hidden rounded-md border border-hair-strong bg-raised align-top hover:border-line-strong`}
      onClick={({ clientX, clientY, currentTarget }) => { const { left, top, width, height } = currentTarget.getBoundingClientRect(); setAt(clientX ? { x: (clientX - left) / width, y: (clientY - top) / height } : { x: .5, y: 0 }); }}>
      {src && <img loading="lazy" src={src} alt="" draggable={false} className={look} onError={() => setBroken(url)} />}
    </button>
    {at && src && <Viewer src={src} name={label || more.picture} at={at} close={setAt} />}
  </>;
}

/** The pictures of a message, or those a tool answered with. `tiles`: several are of one size, so their room is there before anybody knows how wide they are. */
export function Shots({ urls, names = [], tiles = false }: { urls: readonly string[]; names?: readonly string[]; tiles?: boolean }) {
  const even = tiles && urls.length > 1;
  return <>{urls.map((url, i) => {
    const label = names[i] ?? more.pictureOf(i + 1, urls.length);
    return <Shot key={i} url={url} label={label} room={even ? "size-36" : ""} look={even ? "size-full object-cover" : "h-36 w-auto min-w-11 max-w-full object-cover object-top"}><span className="self-end rounded-sm bg-raised px-2 py-px text-xs text-dim">{label}</span></Shot>;
  })}</>;
}

/** Addresses of files that are still on this device, as long as they are shown. */
function useUrls(files: readonly Blob[]): readonly string[] {
  const [urls, setUrls] = useState<readonly string[]>([]);
  useEffect(() => {
    const made = files.map((file) => URL.createObjectURL(file));
    setUrls(made);
    return () => made.forEach((url) => URL.revokeObjectURL(url));
  }, [files]);
  return urls;
}
/** The pictures of a message that is on its way. */
export const Leaving = ({ files }: { files: readonly { name: string; file: Blob }[] }) => <Shots urls={useUrls(useMemo(() => files.map(({ file }) => file), [files]))} names={files.map(({ name }) => name)} tiles />;
/** One that waits in the box to be sent. */
export const Thumb = ({ file }: { file: Blob }) => <img src={useUrls(useMemo(() => [file], [file]))[0]} alt="" className="-ml-1 size-8 flex-none rounded-sm object-cover" />;
/** Which of the photos in the box go as they are, since this browser cannot draw them: so an iPhone's outside Safari. */
export function Unchanged({ files }: { files: readonly File[] }) {
  const [names, setNames] = useState("");
  useEffect(() => {
    let over = false;
    void Promise.all(files.filter(isPhoto).map(async (file) => await photo(file) === file ? [file.name] : [])).then((all) => { if (!over) setNames(all.flat().join(", ")); });
    return () => { over = true; };
  }, [files]);
  return names === "" ? null : <p className="px-4 pt-2 text-xs text-dim" role="status">{more.unchanged(names)}</p>;
}
