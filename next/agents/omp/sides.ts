import { constants, type Stats } from "node:fs";
import { lstat, open, readdir } from "node:fs/promises";
import { join } from "node:path";
import * as z from "zod/mini";
import type { Side, Sides } from "../../protocol/v1.ts";

/** So many of them are read, the last written first, and no more bytes in all, of one file, and in what is told. */
const MOST = 100, LISTED = 2_000, BYTES = 32 * 1024 * 1024, OF_ONE = 16 * 1024 * 1024, TOLD = 1024 * 1024, FOLLOW_UPS = 200, TITLE = 300;
const ENTRY = /^entry-([a-zA-Z0-9][\w-]{0,127})\.json$/;

const time = z.number().check(z.gte(0), z.lte(8.64e15));
const said = { question: z.string(), images: z.optional(z.array(z.unknown())), answer: z.string(), status: z.enum(["running", "complete", "cancelled", "error", "interrupted"]), createdAt: time, updatedAt: time, error: z.optional(z.string()) };
/** As omp itself takes them: a file with anything else in it is none of its own. */
const Said = z.strictObject(said), Topic = z.strictObject({ ...said, id: z.string(), leafId: z.nullable(z.string()), followUps: z.optional(z.array(Said)) });

const sideOf = ({ question, answer, status, createdAt, error }: z.infer<typeof Said>): Side => ({ question, answer, state: status, at: createdAt, ...error && { error } });

/** A file as it stood, and what it said: read again once it is another. null: none of omp's. */
interface Kept { mark: string; side: Omit<Sides["sides"][number], "title"> | null; cut: boolean }
/** By the folder of a conversation; those looked at last. */
const kept = new Map<string, Map<string, Kept>>(), FOLDERS = 16;

/** The words of a file; null where it is no plain one, or longer than `most`. */
async function wordsOf(path: string, most: number): Promise<string | null> {
  await using file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  const about = await file.stat();
  return about.isFile() && about.size <= most ? file.readFile("utf8") : null;
}
function read(words: string | null, id: string): Pick<Kept, "side" | "cut"> {
  let json: unknown;
  try { json = JSON.parse(words ?? ""); } catch { return { side: null, cut: false }; }
  const { data } = Topic.safeParse(json), all = data?.followUps ?? [];
  return data?.id === id ? { side: { id, ...sideOf(data), more: all.slice(0, FOLLOW_UPS).map(sideOf) }, cut: all.length > FOLLOW_UPS } : { side: null, cut: false };
}

/**
 * What somebody asked beside a conversation with `/btw` and omp answered, the newest first. It keeps that out of the record, in a
 * folder beside it with a file for each, and its title in another one; what a helper was asked so stands further down there and is
 * no part of this. The files are the agent's: no link is followed, and what a file may cost has an end.
 */
export async function sides(record: string): Promise<Sides> {
  const beside = record.replace(/\.jsonl$/, ""), folder = join(beside, "btw-history");
  const isFolder = (path: string): Promise<boolean> => lstat(path).then((about) => about.isDirectory(), () => false);
  if (beside === record || !await isFolder(beside) || !await isFolder(folder)) return { sides: [] };
  const names = (await readdir(folder)).filter((name) => ENTRY.test(name));
  const found = (await Promise.all(names.slice(0, LISTED).map((name) => lstat(join(folder, name)).then((about): [string, Stats][] => about.isFile() ? [[name, about]] : [], () => [])))).flat().sort(([, one], [, other]) => other.mtimeMs - one.mtimeMs);
  const last = kept.get(folder), now = new Map<string, Kept>(), told: Sides["sides"] = [];
  let left = BYTES, more = names.length > LISTED || found.length > MOST;
  for (const [name, { size, mtimeMs, ctimeMs, ino }] of found.slice(0, MOST)) {
    const mark = [size, mtimeMs, ctimeMs, ino].join(), id = ENTRY.exec(name)![1]!;
    let one = last?.get(name);
    if (one?.mark !== mark) {
      if (size > Math.min(OF_ONE, left)) { more = true; continue; }
      left -= size;
      one = { mark, ...read(await wordsOf(join(folder, name), size).catch(() => null), id) };
    }
    now.set(name, one);
    more ||= one.cut;
    if (one.side) told.push({ ...one.side, title: (await wordsOf(join(folder, `entry-${id}.title`), 4_096).catch(() => null))?.trim().slice(0, TITLE) || null });
  }
  kept.delete(folder);
  kept.set(folder, now);
  if (kept.size > FOLDERS) kept.delete(kept.keys().next().value!);
  let bytes = 0;
  const fit = told.sort((one, other) => other.at - one.at || (one.id < other.id ? -1 : 1)).filter((side) => (bytes += Buffer.byteLength(JSON.stringify(side))) <= TOLD);
  return { sides: fit, ...(more || fit.length < told.length) && { more: true } };
}
