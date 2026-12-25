import { closeSync, fsyncSync, openSync, renameSync, writeSync } from "node:fs";

/** Writes a file that only its owner reads, whole or not at all. `lasts`: also through a power cut a moment later, for what nobody can make again. */
export function writePrivate(path: string, text: string, lasts = false): void {
  const beside = `${path}.${process.pid}.tmp`, file = openSync(beside, "w", 0o600);
  try {
    for (let left = Buffer.from(text); left.length;) left = left.subarray(writeSync(file, left));
    if (lasts) fsyncSync(file);
  } finally { closeSync(file); }
  renameSync(beside, path);
}
