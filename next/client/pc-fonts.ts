import { fetch, PAGE } from "./way.ts";

/** What GET /api/fonts lists: the font files somebody put on the PC for its devices (packages/protocol/user-fonts.ts). */
interface Font { file: string; family: string; weight: number; style: string; version: string }

const LIST_MS = 10_000, FILE_MS = 120_000;
/** Where today's page keeps them too; its worker clears away what it does not know. */
const KEPT = "ovis-files-v1";

const plain = (name: string): string => name.trim().replace(/^(["'])(.*)\1$/, "$2").normalize("NFC").toLowerCase();

/** A font is megabytes: only this device's own cache spares them at each start, as a way through the relay has none. */
async function bytesOf({ file, version }: Font): Promise<ArrayBuffer> {
  const path = `/api/fonts/${encodeURIComponent(file)}`, url = `${path}?v=${encodeURIComponent(version)}`;
  // every PC's page on app.ovis.sh shares that address
  const place = `${PAGE === null ? "" : `/${encodeURIComponent(PAGE)}`}${path}`, key = `${place}?v=${encodeURIComponent(version)}`;
  // there is none without https
  const cache = typeof caches === "undefined" ? null : await caches.open(KEPT).catch(() => null), kept = await cache?.match(key).catch(() => undefined);
  if (kept) return kept.arrayBuffer();
  const answer = await fetch(url, { signal: AbortSignal.timeout(FILE_MS) });
  if (!answer.ok) throw new Error(`${path} answered ${answer.status}`);
  const bytes = await answer.arrayBuffer();
  try {
    for (const old of await cache?.keys() ?? []) if (new URL(old.url).pathname === new URL(place, location.href).pathname) await cache!.delete(old);
    await cache?.put(key, new Response(bytes));
  } catch (error) { console.warn(error); }
  return bytes;
}

let listed: Promise<readonly Font[]> | undefined;
const list = (): Promise<readonly Font[]> => listed ??= fetch("/api/fonts", { signal: AbortSignal.timeout(LIST_MS) }).then(async (answer) => {
  // an Ovis from before has none
  if (answer.status === 404) return [];
  if (!answer.ok) throw new Error(`/api/fonts answered ${answer.status}`);
  return ((await answer.json()) as { fonts: Font[] }).fonts;
}).catch((error: unknown) => { listed = undefined; throw error; });

const faces = new Map<string, Promise<boolean>>();
const add = (font: Font): Promise<boolean> => {
  const key = `${font.file} ${font.version}`, coming = faces.get(key) ?? bytesOf(font).then(async (bytes) => {
    const face = new FontFace(font.family, bytes, { weight: String(font.weight), style: font.style });
    await face.load();
    document.fonts.add(face);
    return true;
  }).catch((error: unknown) => { faces.delete(key); console.warn(error); return false; });
  faces.set(key, coming);
  return coming;
};

/** The fonts among `wanted`, as a style names them, that the PC of this page has for its devices: a phone has none of a PC's own. true: at least one is here now. */
export async function fontsOfPc(wanted: string): Promise<boolean> {
  const names = new Set(wanted.split(",").map(plain));
  const fonts = (await list().catch((error: unknown) => { console.warn(error); return []; })).filter(({ family }) => names.has(plain(family)));
  return (await Promise.all(fonts.map(add))).some(Boolean);
}
