import { expect, it } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { keep, Pieces } from "./upload.ts";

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

it("puts the pieces of a file together, whatever comes twice, too early or after this PC has begun anew", async () => {
  const folder = mkdtempSync(join(tmpdir(), "pieces-")), name = "of-one-file", whole = Buffer.from("one two three");
  const kept: string[] = [], keeps = async (all: ReadableStream<Uint8Array>): Promise<string> => { kept.push(await new Response(all).text()); return "/kept"; };
  try {
    let pieces = new Pieces(folder);
    const add = (at: number, to: number) => pieces.add(name, at, whole.length, whole.subarray(at, to), keeps);
    expect(await add(0, 4)).toBe(4);
    // one before it is missing
    expect(await add(8, 13)).toBe(4);
    pieces = new Pieces(folder);
    // the first one tells how much there is
    expect(await add(0, 3)).toBe(4);
    expect(await add(4, 8)).toBe(8);
    expect(await Promise.all([add(8, 13), add(8, 13)])).toEqual(["/kept", "/kept"]);
    expect(await add(8, 13)).toBe("/kept");
    expect(kept).toEqual([whole.toString()]);
    // nobody went on with it
    await pieces.add("left-over", 0, 9, whole.subarray(0, 4), keeps);
    utimesSync(join(folder, "left-over"), 0, 0);
    await pieces.add("another", 0, 9, whole.subarray(0, 4), keeps);
    expect(readdirSync(folder)).toEqual(["another"]);
  } finally { rmSync(folder, { recursive: true, force: true }); }
});
