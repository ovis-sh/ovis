/** What browsers show as a picture by its name, though not each of them all: Safari alone has HEIC and TIFF. */
export const PICTURE = /\.(?:png|jpe?g|jfif|gif|webp|avif|bmp|tiff?|hei[cf]|ico|svg)$/i;

/**
 * A file that went with a message stands after its words, on a line of its own (next/server/talk.ts), several pictures with
 * their numbers: the whole path, by the name it was put there with (next/server/upload.ts). With anything else on the line,
 * before the path or behind it, these are somebody's words, `/review shop/.ovis/…` too: a folder may have blanks in its name,
 * but none at the very top of a disk without a letter.
 */
const LINE = /^(?:Image \d+: )?(?!.*[\s"'][\\/])((?:[A-Za-z]:|[\\/]{1,2}[^\s\\/]+)[\\/](?:.*[\\/])?\.ovis[\\/][\da-f]{8}-[\p{L}\p{N}._-]+)$/u;

/** What somebody wrote, and the files they sent along. */
export function attachedIn(text: string): { words: string; files: string[] } {
  const lines = text.trimEnd().split("\n"), files: string[] = [];
  for (let file; (file = LINE.exec(lines.at(-1)?.trimEnd() ?? "")); lines.pop()) files.unshift(file[1]!);
  return { words: files.length > 0 ? lines.join("\n").trimEnd() : text, files };
}
/** What it was called where it came from. */
export const sentAs = (path: string): string => path.replace(/^.*[\\/][\da-f]{8}-/, "");
