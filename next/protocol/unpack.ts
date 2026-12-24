import { Decompress } from "fzstd";

/** All of it in one. */
export function joined(parts: readonly Uint8Array[]): Uint8Array {
  if (parts.length === 1) return parts[0]!;
  const all = new Uint8Array(parts.reduce((sum, { length }) => sum + length, 0));
  let at = 0;
  for (const part of parts) { all.set(part, at); at += part.length; }
  return all;
}

/** What a PC packed as one stream (next/server/pack.ts), part by part as each comes. */
export function unpacker(): (part: Uint8Array) => Uint8Array {
  let blocks: Uint8Array[] = [];
  const stream = new Decompress((block) => { blocks.push(block); });
  return (part) => {
    blocks = [];
    stream.push(part);
    return joined(blocks);
  };
}
