import { Piece, Uploaded } from "../protocol/v1.ts";
import { type Attached, PATIENCE_MS, post } from "./outbox.ts";

/**
 * So many bytes go at a time: as many as the line carried in two seconds before, so that a slow one loses little with a cut,
 * and a fast one waits seldom. But no more than so many times as many: a few are through a slow line at once, too.
 */
const LEAST = 16 * 1024, MOST = 1024 * 1024, PIECE_MS = 2_000, GROWS = 4;

/**
 * Sends the files that have no path yet, one after another, and says whether the PC has them all: false where it does not
 * take one, null where it was not reached twice in turn or nobody wants it any more (`wanted`). With the same `id` another
 * try goes on where the last one ended, also one after the page was loaded again. `far` hears which part of all is there.
 */
export async function uploadTo(at: string, files: readonly Attached[], id: string, wanted: () => boolean, far: (part: number) => void): Promise<boolean | null> {
  const bodies = await Promise.all(files.map(async ({ file, path }) => path === undefined ? photo(file) : file)), all = bodies.reduce((sum, { size }) => sum + size, 0) || 1;
  let before = 0;
  for (const [i, attached] of files.entries()) {
    const body = bodies[i]!;
    if (attached.path === undefined) {
      const isDrawn = body !== attached.file;
      // drawn once more, in another tab or after a new start, it may have other bytes, which must not mix
      const path = await inPieces(at, isDrawn ? body.name : attached.name, body, `${id}-${i}-${body.size}${isDrawn ? await sumOf(body) : ""}`, wanted, (there) => far((before + there) / all));
      if (!path) return path === null ? null : false;
      attached.path = path;
    }
    before += body.size;
  }
  return true;
}

/** The same for the same bytes; `crypto.subtle` is only there with https. */
const sumOf = async (file: File): Promise<string> => `-${(new Uint8Array(await file.arrayBuffer()).reduce((sum, byte) => Math.imul(sum ^ byte, 16_777_619), 0) >>> 0).toString(36)}`;

/** Where the PC keeps it; "" where it does not take it, null as above. */
async function inPieces(at: string, name: string, file: File, id: string, wanted: () => boolean, far: (there: number) => void): Promise<string | null> {
  let there = 0, size = LEAST, missed = false;
  while (wanted()) {
    const from = Date.now(), piece = file.slice(there, there + size);
    let answer = await post(`${at}/pieces?${new URLSearchParams({ name, of: id, at: String(there), size: String(file.size) })}`, piece, PATIENCE_MS).catch(() => null);
    if (!answer) {
      if (missed) return null;
      missed = true;
      size = LEAST;
      continue;
    }
    if (answer.status === 404) {
      if (!wanted()) return null;
      // an Ovis from before the pieces takes it as a whole
      answer = await post(`${at}/files?name=${encodeURIComponent(name)}`, file, 10 * PATIENCE_MS).catch(() => null);
      return answer && (Uploaded.safeParse(answer.said).data?.path ?? "");
    }
    const now = Piece.safeParse(answer.said).data;
    if (!now) return "";
    far(there = now.there);
    if (now.path !== undefined) return now.path;
    missed = false;
    size = Math.round(Math.min(MOST, size * GROWS, Math.max(LEAST, piece.size / (Date.now() - from || 1) * PIECE_MS)));
  }
  return null;
}

/** A photo is no longer than this: an agent sees no more, and a phone sends one in a moment. But a long one, as a page that was scrolled, stays wide enough to read. */
const LONG = 2048, WIDE = 1024;
const drawn = new WeakMap<File, Promise<File>>();
let last: Promise<File | void> = Promise.resolve();

/**
 * A photo of a phone as a JPEG: agents open no HEIC, and drawn anew it does not tell any more where it was taken. Any other
 * file, and a photo that this browser cannot draw, as it is. Each is drawn once, and one after the other: so large they
 * would not all fit into a phone's memory.
 */
function photo(file: File): Promise<File> {
  if (!/^image\/(?:jpeg|hei[cf])$/.test(file.type) && !/\.hei[cf]$/i.test(file.name)) return Promise.resolve(file);
  const known = drawn.get(file);
  if (known) return known;
  const now = last.then(() => draw(file));
  last = now;
  drawn.set(file, now);
  return now;
}

async function draw(file: File): Promise<File> {
  const url = URL.createObjectURL(file), image = new Image(), canvas = document.createElement("canvas");
  try {
    // `decode` would wait until somebody looks at the page
    await new Promise((done, failed) => { image.onload = done; image.onerror = failed; image.src = url; });
    const { naturalWidth: width, naturalHeight: height } = image, by = Math.min(1, Math.max(LONG / Math.max(width, height), WIDE / Math.min(width, height)));
    canvas.width = Math.round(width * by);
    canvas.height = Math.round(height * by);
    canvas.getContext("2d")!.drawImage(image, 0, 0, canvas.width, canvas.height);
    const jpeg = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/jpeg", .85));
    return jpeg ? new File([jpeg], `${file.name.replace(/\.\w+$/, "")}.jpg`, { type: jpeg.type }) : file;
  } catch { return file; } finally {
    URL.revokeObjectURL(url);
    // Safari gives the room of a canvas back late, unless it is made small
    canvas.width = canvas.height = 0;
  }
}
