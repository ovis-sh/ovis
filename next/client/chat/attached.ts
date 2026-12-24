/** A file that went with a message stands after its words, on a line of its own (next/server/talk.ts), several pictures with their numbers: the whole path, by the name it was put there with (next/server/upload.ts). Only a number tells it from a path somebody wrote themselves where it is not in the folder of Ovis. */
const LINE = /^(?:Image \d+: |(?=.*[\\/]\.ovis[\\/][^\\/]+$))((?:[A-Za-z]:)?[\\/](?:.*[\\/])?[\da-f]{8}-[^\\/]+)$/;

/** What somebody wrote, and the files they sent along. */
export function attachedIn(text: string): { words: string; files: string[] } {
  const lines = text.trimEnd().split("\n"), files: string[] = [];
  for (let file; (file = LINE.exec(lines.at(-1)?.trimEnd() ?? "")); lines.pop()) files.unshift(file[1]!);
  return { words: files.length > 0 ? lines.join("\n").trimEnd() : text, files };
}
/** What it was called where it came from. */
export const sentAs = (path: string): string => path.replace(/^.*[\\/][\da-f]{8}-/, "");
