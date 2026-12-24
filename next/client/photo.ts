import { MOST_BYTES } from "../protocol/v1.ts";
import { PICTURE } from "./chat/attached.ts";

/** Those of `files` that can be sent, and the others with how large they are, in words; "" where there is none. */
export function fitting(files: readonly File[]): { fit: File[]; large: string } {
  const fits = ({ size }: File): boolean => size <= MOST_BYTES;
  return { fit: files.filter(fits), large: files.filter((file) => !fits(file)).map(({ name, size }) => `${name} (${Math.ceil(size / 2 ** 20)} MB)`).join(", ") };
}

/** By `names`, the number of each picture where there are several, else null: the box shows it and the agent is told it, so both know the second one. */
export function numberedPictures(names: readonly string[]): (number | null)[] {
  const pictures = names.filter((name) => PICTURE.test(name)).length;
  let n = 0;
  return names.map((name) => pictures > 1 && PICTURE.test(name) ? n += 1 : null);
}

/** What an iPhone takes. Safari alone can draw it. */
export const isHeic = ({ type, name }: File): boolean => /^image\/hei[cf]$/.test(type) || /\.hei[cf]$/i.test(name);
/** A photo is no longer than this: an agent sees no more, and a phone sends one in a moment. But a long one, as a page that was scrolled, stays wide enough to read. */
const LONG = 2048, WIDE = 1024;
const drawn = new WeakMap<File, Promise<File>>();
let last: Promise<File | void> = Promise.resolve();

/**
 * A photo of a phone as a JPEG: agents open no HEIC, and drawn anew it does not tell any more where it was taken. Any other
 * file, and a photo that this browser cannot draw, as it is. Each is drawn once, and one after the other: so large they
 * would not all fit into a phone's memory.
 */
export function photo(file: File): Promise<File> {
  if (file.type !== "image/jpeg" && !isHeic(file)) return Promise.resolve(file);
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
