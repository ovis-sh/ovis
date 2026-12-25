import { soon } from "./soon.ts";

/** So long a file may take to be read, as one that comes from elsewhere first. */
const READS_MS = 60_000;
export async function bytesOf(file: File): Promise<ArrayBuffer> {
  const bytes = await soon(file.arrayBuffer(), READS_MS, "read");
  if (!bytes) throw new Error(`${file.name} was not read in time`);
  return bytes;
}

/** How the bytes of a picture begin. */
const BEGINS: readonly [RegExp, string][] = [[/^\xff\xd8\xff/, "image/jpeg"], [/^\x89PNG/, "image/png"], [/^GIF8/, "image/gif"], [/^RIFF.{4}WEBP/s, "image/webp"], [/^.{4}ftyphei[cx]/s, "image/heic"]];

/** `file` with its bytes in this page, and as the picture that they are: Android may hand a photo over without a word of that, as "image:1234". */
export async function whole(file: File): Promise<File> {
  const bytes = await bytesOf(file), begins = String.fromCharCode(...new Uint8Array(bytes.slice(0, 12)));
  const picture = BEGINS.find(([sign]) => sign.test(begins))?.[1], name = picture && !/\.\w+$/.test(file.name) ? file.name + picture.replace("image/", ".") : file.name;
  return new File([bytes], name, { type: picture ?? file.type, lastModified: file.lastModified });
}
