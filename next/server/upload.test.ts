import { expect, it } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { keep } from "./upload.ts";

const body = (...parts: Uint8Array[]): ReadableStream<Uint8Array> => new ReadableStream({ start(stream) { for (const part of parts) stream.enqueue(part); stream.close(); } });

it("keeps an attached file beside the work, under a name of its own that cannot leave the folder", async () => {
  delete process.env["OVIS_PASTE_DIR"];
  const folder = mkdtempSync(join(tmpdir(), "upload-"));
  try {
    const bytes = new TextEncoder().encode("one");
    const paths = [await keep(folder, "../../나의 그림.png", body(bytes)), await keep(folder, "../../나의 그림.png", body(bytes))];
    for (const path of paths) {
      expect(path!.slice(folder.length)).toMatch(/^\/\.ovis\/[\da-f]{8}-나의_그림\.png$/);
      expect(readFileSync(path!, "utf8")).toBe("one");
    }
    expect(paths[0]).not.toBe(paths[1]);
    expect(readFileSync(join(folder, ".ovis/.gitignore"), "utf8")).toBe("*\n");
    // too large: nothing of it stays
    expect(await keep(folder, "big", body(new Uint8Array(20 << 20), new Uint8Array(13 << 20)))).toBeNull();
    expect(readdirSync(join(folder, ".ovis"))).toHaveLength(3);
    // where .ovis is a link to a folder of somebody's, that one is not hidden from Git
    const other = join(folder, "other"), linked = join(folder, "linked");
    for (const path of [other, linked]) await Bun.write(join(path, "there"), "");
    symlinkSync(other, join(linked, ".ovis"));
    await keep(linked, "a", body(bytes));
    expect(readdirSync(other).filter((name) => name === ".gitignore")).toEqual([]);
  } finally { rmSync(folder, { recursive: true, force: true }); }
});
