import { lstat, mkdir, open, unlink, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { MOST_BYTES } from "../protocol/v1.ts";

/**
 * Keeps a file that somebody attached and answers its path; null for one that is too large. It lies beside the work of
 * its pane, as agents ask before they read anywhere else, in a folder that Git passes over. OVIS_PASTE_DIR names
 * another one for all.
 */
export async function keep(folder: string, name: string, body: ReadableStream<Uint8Array> | null): Promise<string | null> {
  const own = process.env["OVIS_PASTE_DIR"]?.trim();
  const into = own ? resolve(own.replace(/^~(?=[\\/]|$)/, homedir())) : join(folder || join(tmpdir(), "ovis"), ".ovis");
  await mkdir(into, { recursive: true });
  // not through a link: that is somebody's own folder
  if (!own && !(await lstat(into)).isSymbolicLink()) await writeFile(join(into, ".gitignore"), "*\n", { flag: "wx", mode: 0o600 }).catch(() => { /* there is one */ });
  const clean = name.normalize("NFC").replace(/[^\p{L}\p{N}._-]+/gu, "_").replace(/^[._]+/, "").slice(-80) || "file";
  const path = join(into, `${crypto.randomUUID().slice(0, 8)}-${clean}`);
  const file = await open(path, "wx", 0o600);
  let size = 0;
  try {
    for await (const part of body ?? []) {
      size += part.byteLength;
      if (size > MOST_BYTES) break;
      await file.writeFile(part);
    }
  } catch (error) {
    size = Infinity;
    throw error;
  } finally {
    await file.close();
    if (size > MOST_BYTES) await unlink(path);
  }
  return size > MOST_BYTES ? null : path;
}
