import { open, readdir, readFile, realpath, stat } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import type { Claim, Records, Running, Stretch } from "../agent.ts";
import { type Home, homesFor } from "../homes.ts";
import { beside, type Json, type Line, PAGE, rowsBefore, stretch, titled } from "../jsonl.ts";
import { others, type Program, programOf } from "./program.ts";
import { follow, goesOn, type Sent, type Session, tell } from "./session.ts";

/** Where Gemini keeps all it has: `GEMINI_CLI_HOME` stands for the person's folder. */
export const geminiHomes = async (running: Pick<Running, "processes" | "past">): Promise<string[]> =>
  (await homesFor(running, ".gemini", "GEMINI_CLI_HOME")).map(({ at, given }: Home) => given === undefined ? at : join(at, ".gemini"));

const same = (folder: string): string => process.platform === "win32" ? resolve(folder).toLowerCase() : resolve(folder);
const inJson = (path: string): Promise<Json> => beside(path).then(JSON.parse).then(Object, () => ({}));
/** What it keeps of a project has a short name, which its list has, or the folder itself where that was lost. */
async function placesOf(home: string, folder: string): Promise<string[]> {
  const wanted = new Set([same(folder), same(await realpath(folder).catch(() => folder))]), all = join(home, "tmp"), { projects } = await inJson(join(home, "projects.json"));
  const named = Object.entries(Object(projects) as Json).flatMap(([at, name]) => wanted.has(same(at)) && typeof name === "string" && /^[\w-]+$/.test(name) ? [name] : []);
  if (named.length > 0) return named.map((name) => join(all, name));
  const names = await readdir(all).catch(() => []);
  return (await Promise.all(names.map(async (name) => wanted.has(same((await readFile(join(all, name, ".project_root"), "utf8").catch(() => "")).trim() || "/")) ? [join(all, name)] : []))).flat();
}

/** `id`: as much of its name as stands in that of the file. It began between `began` and `until`, which are one where the file says when. */
interface File { path: string; id: string; began: number; until: number; changed: number }
/** Another Gemini that starts in the same folder removes each file in which nobody has said anything yet, also of one that runs: that writes on without the first line, and its name alone tells the minute. */
const NAME = /^session-(\d{4}-\d\d-\d\dT\d\d)-(\d\d)-(?:\d+-)?([\w-]{1,8})\.jsonl?$/;
type Head = Pick<File, "id" | "began" | "until">;
const heads = new Map<string, { ino: number; head: Head | null }>();
async function headOf(path: string, ino: number): Promise<Head | null> {
  const known = heads.get(path), [, hour, minute, id] = NAME.exec(basename(path)) ?? [];
  if (known?.ino === ino || !id) return known?.head ?? null;
  await using file = await open(path);
  const { buffer, bytesRead } = await file.read(Buffer.alloc(16_384), 0, 16_384, 0), text = buffer.toString("utf8", 0, bytesRead), end = text.indexOf("\n");
  // it is being written
  if (end < 0 && bytesRead < 16_384 && path.endsWith("l")) return null;
  const said = (name: string): string => new RegExp(`"${name}":\\s*"([^"]*)"`).exec(end < 0 ? text : text.slice(0, end))?.[1] ?? "", at = Date.parse(`${hour}:${minute}:00Z`), began = said("sessionId") ? Date.parse(said("startTime")) : NaN;
  const head = said("kind") === "subagent" ? null : { id, began: began || at, until: began || at + 60_000 };
  if (heads.size > 5_000) heads.clear();
  heads.set(path, { ino, head });
  return head;
}
/** The conversations of a project, the one that was written to last first. Before it wrote line by line Gemini had each in a `.json`, which it leaves where it goes on in the other. */
async function filesIn(place: string): Promise<File[]> {
  const chats = join(place, "chats"), names = (await readdir(chats).catch(() => [])).filter((name) => NAME.test(name));
  const files = await Promise.all(names.filter((name) => !names.includes(`${name}l`)).map(async (name): Promise<File[]> => {
    const path = join(chats, name), now = await stat(path).catch(() => null), head = now && await headOf(path, now.ino).catch(() => null);
    return head ? [{ ...head, path, changed: now.mtimeMs }] : [];
  }));
  return files.flat().sort((a, b) => b.changed - a.changed);
}

/** The conversation that its command names. */
const namedIn = (argv: readonly string[]): string | undefined => argv.flatMap((word, at) => /^(?:-r|--resume|--session-id)$/.test(word) ? [argv[at + 1] ?? ""] : /^--(?:resume|session-id)=(.*)$/.exec(word)?.[1] ?? []).find((id) => /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id))?.slice(0, 8);
const goesBack = (argv: readonly string[]): boolean => argv.some((word) => /^(?:-r|--resume(?:=.*)?|--session-file(?:=.*)?)$/.test(word));

/** The one its command names, then those of its folder, the newest first: none that was written to last before the program began, as that writes there when it begins one or goes back to it. */
const of: Records["of"] = async ({ folder, processes, past }) => {
  const homes = await geminiHomes({ processes, ...past && { past } }), program = past ? null : await programOf({ processes });
  const files = (await Promise.all(homes.map(async (home) => (await Promise.all((await placesOf(home, folder)).map(filesIn))).flat()))).flat();
  const id = program ? namedIn(program.argv) : undefined, since = program ? program.began - SLACK_MS : 0;
  return files.filter(({ changed }) => changed >= since).sort((a, b) => Number(b.id === id) - Number(a.id === id) || b.changed - a.changed).slice(0, past ? 100 : 20).map(({ path }) => path);
};

/** A time that `ps` tells has no parts of a second. */
const SLACK_MS = process.platform === "linux" ? 100 : 1_000;
/** So long after it was started Gemini has a file for its conversation, and so long after `/clear`. */
const BEGINS_MS = 30_000, CLEARS_MS = 10_000;
/** So long a message takes from the list of what was typed into the conversation, where hooks and files are read on the way. */
const SENT_MS = 15_000;
/** The time of a file is that of the last tick, which is some ms behind the clock that a program reads. */
const TICK_MS = 50;

interface Typed { id: string; at: number; text: string }
const typedIn = new Map<string, { mark: string; all: Typed[] }>(), MOST_TYPED = 20_000_000;
/** All that people typed in a project, under the conversation that their Gemini began with, whichever it is in by now. null where that cannot be read: then nobody knows of a `/clear`. */
async function typed(place: string): Promise<Typed[] | null> {
  const path = join(place, "logs.json"), now = await stat(path).catch(() => null), last = typedIn.get(path);
  if (!now) return last?.all ?? [];
  const { size, mtimeMs } = now, mark = `${size}.${mtimeMs}`;
  if (last?.mark === mark) return last.all;
  if (size > MOST_TYPED) return null;
  try {
    const all = (JSON.parse(await readFile(path, "utf8")) as Json[]).map((one) => ({ id: String(one["sessionId"]).slice(0, 8), at: Date.parse(one["timestamp"]), text: String(one["message"]).trim() }));
    if (typedIn.size > 100) typedIn.clear();
    typedIn.set(path, { mark, all });
    return all;
  } catch { return last?.all ?? null; /* it is written anew each time, and may be half there */ }
}

const isExact = ({ began, until }: File): boolean => began === until;
/** All that may have been begun right after that. One whose first line is gone is among them, whatever another file says: it may be the one. */
const begunAt = (files: readonly File[], at: number): File[] => files.filter(({ began, until, changed }) => until >= at && began <= at + CLEARS_MS && changed >= at - TICK_MS);

const CLEAR = /^\/(?:clear|new)(?:\s|$)/, ELSEWHERE = /^\/(?:resume|chat)(?:\s*$|\s+(?!(?:list|save|resume|load|delete|share|debug|checkpoints?)\b))/;
/** By program, the conversation it began with, whose file may be gone until somebody says something. */
const firsts = new Map<string, File>();
const keyOf = ({ pid, began }: Pick<Program, "pid" | "began">): string => `${pid}.${Math.round(began / 2_000)}`;
const noted = ({ pid, began }: Pick<Program, "pid" | "began">): File | undefined => [0, 1_000, -1_000].map((ms) => firsts.get(keyOf({ pid, began: began + ms }))).find(Boolean);
function note(program: Program, file: File): File {
  if (firsts.size > 500) firsts.clear();
  firsts.set(keyOf(program), file);
  return file;
}
const lives = (key: string): boolean => { try { return process.kill(Number(key.split(".")[0]), 0); } catch { return false; } };
/** Whether more than one that runs began with it. */
const isShared = ({ id }: File): boolean => [...firsts].filter(([key, other]) => other.id === id && lives(key)).length > 1;

/** By program, the others that began about when it did: nobody joins them later. */
const rivals = new Map<string, { until: number; all: ReturnType<typeof others> }>();
function rivalsOf(program: Program, folder: string): ReturnType<typeof others> {
  const key = keyOf(program), known = rivals.get(key), now = Date.now();
  if (known && now < known.until) return known.all;
  const all = others(program, folder).then((those) => those.filter(({ began }) => Math.abs(began - program.began) <= BEGINS_MS));
  if (rivals.size > 200) rivals.clear();
  rivals.set(key, { until: now - program.began > BEGINS_MS + 5_000 ? Infinity : now + 2_000, all });
  return all;
}

/** What was begun by a `/clear`, by the one its program began with and when that was typed. `spoken`: what was said since then stands in it. */
const steps = new Map<string, { file: File; spoken: boolean }>();
const stepOf = ({ id, at }: Typed): string => `${id}.${at}`;
const stepped = (one: Typed): File[] | undefined => { const step = steps.get(stepOf(one)); return step && [step.file]; };

/** Which conversation a program began with: several where nobody can tell which of these, none where it has none yet. */
async function firstOf(program: Program, files: readonly File[], all: readonly Typed[], folder: string): Promise<{ sure: boolean; those: File[] }> {
  const mine = noted(program), named = namedIn(program.argv), id = mine?.id ?? named, last = files.filter((file) => file.id === id).sort((a, b) => b.began - a.began)[0];
  // it goes on in another file of the same name where a hook has it begin anew
  if (last ?? mine) return { sure: true, those: [last ? note(program, last) : mine!] };
  if (named || goesBack(program.argv)) return { sure: false, those: [] };
  const taken = new Set([...firsts.values()].map(({ id }) => id)), cleared = all.flatMap((one) => CLEAR.test(one.text) ? stepped(one) ?? begunAt(files, one.at).filter((file) => isExact(file) && file.id !== one.id) : []);
  const free = files.filter((file) => !taken.has(file.id) && !cleared.some(({ id }) => id === file.id));
  const mayBe = ({ began }: { began: number }): File[] => free.filter((file) => file.until >= began - SLACK_MS && file.began <= began + BEGINS_MS), those = mayBe(program);
  if (those.length === 0) return { sure: false, those };
  const near = (await rivalsOf(program, folder)).filter((one) => !noted(one)).map((one) => ({ ...one, files: mayBe(one) }));
  // each has one of its own, so what is another one's alone is not this one's
  let left = those, more = near.map(({ files }) => files);
  for (let was = -1; was !== left.length + more.flat().length;) {
    was = left.length + more.flat().length;
    const alone = more.flatMap((files) => files.length === 1 ? files : []);
    left = left.filter((file) => !alone.includes(file));
    more = more.map((files) => files.length === 1 ? files : files.filter((file) => !alone.includes(file) && !(left.length === 1 && file === left[0])));
  }
  const [only] = left;
  // one without a file, which may be gone or still come, may have made it if it was there by then
  if (!only || left.length > 1 || near.some(({ files, began }) => began - SLACK_MS <= only.until && (files.length === 0 || (files.length === 1 && files[0] === only)))) return { sure: false, those: left.length > 0 ? left : those };
  return { sure: true, those: [note(program, only)] };
}

const holdsWords = ({ sent }: Session, { at, text }: Typed): boolean => sent.some((one: Sent) => one.at >= at - TICK_MS && one.at <= at + SENT_MS && one.texts.some((said) => said === text || said.startsWith(text)));

/** By program and file, until when that counts as another one's without another look at all that runs. */
const contested = new Map<string, number>();
/** Whether another program may have begun this file: one that is known to have, or one that runs in the same folder, began right before it, and has none that is known. */
async function isAnothers(file: File, program: Program, folder: string): Promise<boolean> {
  const own = keyOf(program), key = `${own}.${file.id}`;
  if ([...firsts].some(([other, { id }]) => id === file.id && other !== own)) return true;
  if (Date.now() < (contested.get(key) ?? 0)) return true;
  const may = (await others(program, folder)).some((one) => !noted(one) && one.began - SLACK_MS <= file.until && one.began + BEGINS_MS >= file.began);
  if (contested.size > 500) contested.clear();
  if (may) contested.set(key, Date.now() + 10_000);
  return may;
}
/**
 * Where a Gemini is by now that began with this one, by what was typed there `since`: several where nobody can tell which, none
 * where it has no file yet. When a file was begun only makes it likely, as another Gemini may have removed the one that was begun
 * here, and begun its own: what is said next has to stand in it. What was typed in two of them at once tells nothing.
 */
async function goneTo(begun: File, files: readonly File[], all: readonly Typed[], since: number, program: Program, folder: string): Promise<{ sure: boolean; those: File[] }> {
  const shared = isShared(begun);
  let those = [begun], sure = true, spoken = true, left = 0, step: string | undefined;
  for (const one of all) {
    if (one.id !== begun.id || one.at < since) continue;
    if (CLEAR.test(one.text)) {
      step = stepOf(one);
      const known = steps.get(step), next = known ? [files.find(({ id }) => id === known.file.id) ?? known.file] : begunAt(files.filter(({ id }) => id !== begun.id), one.at), [only] = next;
      // what somebody else typed who has the same one open stands under the same name
      [those, sure, spoken, left] = [shared ? [...those, ...next] : next, !shared && next.length === 1 && (known !== undefined || (isExact(only!) && !await isAnothers(only!, program, folder))), known?.spoken === true, 0];
      if (steps.size > 1_000) steps.clear();
      if (sure) steps.set(step, { file: only!, spoken });
    } else if (ELSEWHERE.test(one.text)) [left, step] = [one.at, undefined];
    else if ((left > 0 || !sure || !spoken) && !shared && !one.text.startsWith("/") && !all.some((other) => other.id !== one.id && Math.abs(other.at - one.at) <= SENT_MS && other.text.startsWith(one.text))) {
      const holds = (await Promise.all(files.filter(({ changed }) => changed >= one.at - TICK_MS).map(async (file) => holdsWords(await follow(file.path), one) ? [file] : []))).flat();
      if (holds.length === 1) {
        [those, sure, spoken, left] = [holds, true, true, 0];
        if (step) steps.set(step, { file: holds[0]!, spoken });
      } else if (holds.length > 1) [those, sure] = [holds, false];
    }
  }
  // the list was closed again, or somebody went back to one of these: that is written to then
  return left > 0 ? { sure: false, those: [...those, ...files.filter(({ changed }) => changed >= left - TICK_MS)] } : { sure, those };
}

/**
 * Which conversation the program is in. Nothing says so by itself: Gemini holds no file open. But it begins one as it is started, whose file says
 * when, and notes all that is typed under the name of that one, for as long as it runs: `/clear`, after which it begins another, and
 * each message, which then stands in the one that it is in.
 */
const own: Records["own"] = async (running, _records, fresh): Promise<Claim> => {
  const program = await programOf(running, fresh);
  if (!program) return undefined;
  const places = (await Promise.all((await geminiHomes(running)).slice(0, 1).map((home) => placesOf(home, running.folder)))).flat(), place = places[0];
  if (places.length !== 1 || !place) return undefined;
  const [files, all] = await Promise.all([filesIn(place), typed(place)]);
  if (!all) {
    const since = files.filter(({ changed }) => changed >= program.began - SLACK_MS).map(({ path }) => path);
    return since.length > 0 ? { among: since } : undefined;
  }
  const { sure, those } = await firstOf(program, files, all, running.folder);
  const now = await Promise.all(those.map((one) => goneTo(one, files, all, program.began - SLACK_MS, program, running.folder))), paths = [...new Set(now.flatMap(({ those }) => those.map(({ path }) => path)))], [path] = paths;
  if (!path) return undefined;
  if (!sure || now.some(({ sure }) => !sure)) return { among: paths };
  // it may be gone, as long as nobody has said anything there
  const { lines } = await follow(path).catch(() => ({ lines: [] }));
  return lines.some(({ value }) => tell(value).some(({ type }) => type === "user" || type === "text" || type === "call")) ? path : { begun: path };
};

/** The folder that this conversation has of its own in another one. A file whose first line is gone has only the beginning of its name. */
async function folderIn(at: string, record: string, { head }: Session): Promise<string | null> {
  const [, , , id] = NAME.exec(basename(record)) ?? [], whole: unknown = head["sessionId"] ?? (await readdir(at).catch(() => [])).find((name) => id && name.startsWith(`${id}-`));
  return typeof whole === "string" ? join(at, whole) : null;
}

const rowsOf = ({ lines }: Session) => (from: number, to: number, most: number): Line[] => { const all = lines.filter(({ at }) => at >= from && at < to); return most < 0 ? all : all.slice(-most); };

export const records: Records = {
  of, own,
  async read(record, from = {}): Promise<Stretch | null> {
    const session = await follow(record), rows = rowsOf(session), after = (told: Stretch): Stretch => ({ ...told, after: [told.after, session.end, session.epoch].join() });
    if ("after" in from) {
      // where to go on, how far it was read, and what stood before
      const [next, seen, epoch] = from.after.split(",") as [string, string, string];
      if (epoch !== session.epoch || Number(seen) > session.end) return null;
      const lines = session.lines.filter(({ at, end }) => at >= Number(next) || end > Number(seen));
      return after(stretch(lines, tell, null, session.end, rowsBefore(lines, tell, rows, from)));
    }
    for (let most = PAGE; ; most *= 2) {
      const lines = rows(0, from.before === undefined ? Infinity : Number(from.before), most), whole = lines.length < most;
      const told = stretch(lines, tell, whole ? null : String(lines[0]!.at), session.end, rowsBefore(lines, tell, rows, from));
      if (whole || told.entries.length >= PAGE) return after(told);
    }
  },
  work: async (record) => (await follow(record)).work,
  leaves: async (record, since) => (await follow(record)).lines.some((line) => goesOn(line, since)),
  async helper(record, task) {
    const session = await follow(record), folder = session.work.tasks().some(({ id }) => id === task) ? await folderIn(dirname(record), record, session) : null, path = folder && join(folder, `${task}.jsonl`);
    return path && await stat(path).then(() => true, () => false) ? path : null;
  },
  async detail(record, entry) {
    const [at, index] = entry.split(".").map(Number) as [number, number], session = await follow(record), told = session.lines.filter((line) => line.at === at).flatMap(({ value }) => tell(value)), call = told[index];
    if (call?.type !== "call") return null;
    const answer = told.find((item) => item.type === "answer" && item.call === call.call), { plan_filename: file } = call.input;
    // what somebody is asked about stands in a file alone
    const folder = call.name === "exit_plan_mode" && typeof file === "string" ? await folderIn(dirname(dirname(record)), record, session) : null, planFilePath = folder && join(folder, "plans", basename(file)), plan = planFilePath && await beside(planFilePath).catch(() => null);
    return { given: { ...call.input, ...plan && { plan, planFilePath } }, answer: answer?.type === "answer" ? answer.text : null, call: call.call };
  },
  async picture(record, entry, n) {
    const [at, index] = entry.split(".").map(Number) as [number, number], told = (await follow(record)).lines.filter((line) => line.at === at).flatMap(({ value }) => tell(value)), item = told[index];
    const from = item?.type === "call" ? told.find((one) => one.type === "answer" && one.call === item.call) : item;
    return (from && "pictures" in from ? from.pictures?.[n] : undefined) ?? null;
  },
  // it only grows, or is another file
  mark: async (record) => { const { ino, size } = await stat(record); return `${ino}.${size}`; },
  size: async (record) => (await stat(record)).size,
  first: async (record) => firstSaid(await follow(record)),
  async about(record) {
    const [session, { mtimeMs: at }, folder] = await Promise.all([follow(record), stat(record), readFile(join(dirname(dirname(record)), ".project_root"), "utf8").catch(() => "")]), { sessionId: resume, summary, kind } = session.head;
    const said = firstSaid(session) ?? session.lines.flatMap(({ value }) => tell(value)).find((item) => item.type === "user");
    // Gemini goes on with none in which nobody said anything
    if (!said || typeof resume !== "string" || kind === "subagent" || !folder.trim()) return null;
    return { resume, folder: folder.trim(), title: titled(typeof summary === "string" && summary.trim() ? summary : typeof said === "string" ? said : said.text), at };
  },
};

/** What a person said first, but for a command: that says nothing of what it is about. */
function firstSaid({ lines }: Session): string | null {
  for (const { value } of lines) for (const item of tell(value)) if (item.type === "user" && /^\s*[^\s/!]/.test(item.text)) return titled(item.text);
  return null;
}
