import { MOST_BYTES } from "../protocol/v1.ts";

/** Those of `files` that can be sent, and the others with how large they are, in words; "" where there is none. */
export function fitting(files: readonly File[]): { fit: File[]; large: string } {
  const fits = ({ size }: File): boolean => size <= MOST_BYTES;
  return { fit: files.filter(fits), large: files.filter((file) => !fits(file)).map(({ name, size }) => `${name} (${Math.ceil(size / 2 ** 20)} MB)`).join(", ") };
}

const PICTURE = /\.(?:png|jpe?g|jfif|gif|webp|avif|bmp|tiff?|hei[cf]|ico|svg)$/i;

/** By `names`, the number of each picture where there are several, else null: the box shows it and the agent is told it, so both know the second one. */
export function numberedPictures(names: readonly string[]): (number | null)[] {
  const pictures = names.filter((name) => PICTURE.test(name)).length;
  let n = 0;
  return names.map((name) => pictures > 1 && PICTURE.test(name) ? n += 1 : null);
}
