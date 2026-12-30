type Field = { readonly number: number; readonly integer?: number; readonly bytes: Uint8Array | null };
import { BinaryReader } from "@bufbuild/protobuf/wire";

/** A protobuf message's fields, the length-delimited ones with their bytes; null for bytes that are no message. */
export function fields(bytes: Uint8Array): Field[] | null {
  const found: Field[] = [];
  try {
    const reader = new BinaryReader(bytes);
    while (reader.pos < reader.len) {
      if (found.length >= 100_000) return null;
      const [number, wire] = reader.tag();
      if (wire === 0) found.push({ number, bytes: null, integer: Number(reader.uint64()) });
      else if (wire === 1 || wire === 5) { reader.skip(wire); found.push({ number, bytes: null }); }
      else if (wire === 2) found.push({ number, bytes: reader.bytes() });
      else return null;
    }
  } catch {
    return null;
  }
  return found;
}

export const text = (bytes: Uint8Array | null | undefined): string | null => bytes ? new TextDecoder("utf-8", { fatal: true }).decode(bytes) : null;

export function first(bytes: Uint8Array | null | undefined, ...path: number[]): Uint8Array | null {
  let at = bytes ?? null;
  for (const number of path) at = (at && fields(at)?.find((field) => field.number === number)?.bytes) ?? null;
  return at;
}
