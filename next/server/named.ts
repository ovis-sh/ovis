import { type Dirent, promises } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";
import { git } from "./changes.ts";

const KEPT_MS = 10_000, FRESH_MS = 1_000, FOLDERS = 8, MOST_ENDING = 30, MOST_LIST = 16 * 1024 * 1024, MOST_FILES = 100_000, GIT_MS = 3_000;
/** Where no Git tells which files are somebody's: so many, so deep and so long at most, and nothing of these. */
const WALK = { files: 20_000, deep: 8, ms: 1_500 }, SKIPPED = new Set([".git", "node_modules", ".venv", "venv", "__pycache__", "dist", "build", "target", ".next", ".cache", "Library", ".ssh", ".aws", ".gnupg", ".claude", ".codex"]);

/** `cut`: there are more than were looked at. */
interface Listed { files: readonly { path: string; lower: string }[]; cut: boolean }

/** `until`: nothing while it is still being made, which others who ask then wait for. */
interface List { readonly began: number; until: number | null; readonly all: Promise<Listed> }

/** The files below a folder that somebody means by a few letters of their name. */
export class Named {
  readonly #lists = new Map<string, List>();

  /** `closed`: folders whose files are not told. */
  constructor(private readonly closed: readonly string[] = []) {}

  /** Something was made: what was listed before does not have it. */
  forget(): void { this.#lists.clear(); }

  /** `plain`: without what begins with a dot. */
  async find(folder: string, words: string, { most = 20, plain = false } = {}): Promise<string[]> {
    const query = fold(words.trim());
    if (!query) return [];
    const best: { path: string; score: number }[] = [];
    for (const { path, lower } of (await this.#of(folder).all).files) {
      const score = plain && /(?:^|\/)\./.test(path) ? -1 : scoreOf(lower, query);
      if (score < 0 || (best.length === most && score <= best[most - 1]!.score)) continue;
      const at = best.findIndex((other) => other.score < score);
      best.splice(at < 0 ? best.length : at, 0, { path, score });
      best.length = Math.min(best.length, most);
    }
    return best.map(({ path }) => path);
  }

  /**
   * The files whose path ends in `end`, as somebody writes it who leaves out the folders before it; also what Git ignores,
   * as something built or recorded. Those in hidden folders and in SKIPPED ones, as another worktree or a package, only
   * where nothing else ends so. `more`: there are more, or may be.
   */
  async ending(folder: string, end: string): Promise<{ files: string[]; more: boolean }> {
    const whole = `/${end.normalize("NFC")}`, lower = whole.toLowerCase(), began = Date.now(), key = keyOf(folder, true);
    const so = ({ files }: Listed): string[] => files.filter((file) => `/${file.lower}`.endsWith(lower) && `/${file.path.normalize("NFC")}`.endsWith(whole)).map(({ path }) => path);
    const list = this.#of(folder, true);
    let all = await list.all, found = so(all);
    // an agent names what it has only just made
    if (found.length === 0 && list.began < began - FRESH_MS) {
      if (this.#lists.get(key) === list) this.#lists.delete(key);
      found = so(all = await this.#of(folder, true).all);
    }
    const deep = end.split("/").length, own = found.filter((path) => !path.split("/").slice(0, -deep).some((name) => name.startsWith(".") || SKIPPED.has(name)));
    if (own.length > 0) found = own;
    return { files: found.slice(0, MOST_ENDING), more: all.cut || found.length > MOST_ENDING };
  }

  /** `ignored`: with what Git ignores. */
  #of(folder: string, ignored = false): List {
    const key = keyOf(folder, ignored);
    const now = Date.now();
    for (const [old, { until }] of this.#lists) if (until !== null && until <= now) this.#lists.delete(old);
    const kept = this.#lists.get(key);
    if (kept) return kept;
    // `folder` is where its links lead to, and so are these
    const closed = Promise.all(this.closed.map((path) => promises.realpath(path).catch(() => path))).then((all) => all.map((path) => relative(folder, path)).filter((path) => path && path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path)).map((path) => `${path.split(sep).join("/")}/`));
    const all = Promise.all([listed(folder, ignored), closed]).then(([{ files, cut }, closed]): Listed => {
      const open = [...new Set(files.filter((path) => !path.endsWith("/") && !closed.some((name) => path.startsWith(name))))];
      return { files: open.slice(0, MOST_FILES).sort().map((path) => ({ path, lower: fold(path) })), cut: cut || open.length > MOST_FILES };
    });
    const list: List = { began: now, until: null, all };
    this.#lists.set(key, list);
    all.then(() => { list.until = Date.now() + KEPT_MS; }, () => this.#lists.delete(key));
    for (const old of this.#lists.keys()) if (this.#lists.size > FOLDERS) this.#lists.delete(old);
    return list;
  }
}
const keyOf = (folder: string, ignored: boolean): string => `${ignored ? "all" : "own"} ${folder}`;

/** A Mac tells the names of files with their letters taken apart. */
const fold = (text: string): string => text.normalize("NFC").toLowerCase();

/** Better the further to the front it stands, in the name before the folders, and in a short one; then those that have its letters in this order. */
function scoreOf(path: string, query: string): number {
  const name = path.slice(path.lastIndexOf("/") + 1), at = path.indexOf(query);
  if (at >= 0) return 1_000_000 - at + (name.includes(query) ? 30 : 0) - path.length / 10_000;
  return inOrder(name, query) ? 100_000 - name.length : inOrder(path, query) ? 10_000 - path.length : -1;
}
function inOrder(text: string, query: string): boolean {
  let at = -1;
  for (const letter of query) if ((at = text.indexOf(letter, at + 1)) < 0) return false;
  return true;
}

async function listed(folder: string, ignored: boolean): Promise<{ files: string[]; cut: boolean }> {
  const ask = (...which: string[]): Promise<string[] | null> => git(folder, ["ls-files", "-z", ...which], MOST_LIST).then((said) => said && said.text.split("\0").slice(0, -1), () => null);
  // on a disk that hangs Git never ends
  const [all, gone] = await Promise.race([Promise.all([ask("--cached", "--others", "--exclude-standard"), ask("--deleted")]), Bun.sleep(GIT_MS).then(() => [null, null])]);
  // of a folder that it ignores Git tells nothing
  if (!all?.length) return await walked(folder, true);
  const without = new Set(gone), own = all.filter((path) => !without.has(path));
  if (!ignored) return { files: own, cut: false };
  // another repository below this one has files of its own, and a second worktree the same once more
  const { files, cut } = await walked(folder, false);
  return { files: [...own, ...files], cut };
}

/** The folders that are just being read: one on a disk that hangs is asked for once, and holds up one thread and not all of them. */
const reading = new Map<string, Promise<Dirent[]>>();
function entriesOf(folder: string): Promise<Dirent[]> {
  const before = reading.get(folder);
  if (before) return before;
  const read = promises.readdir(folder, { withFileTypes: true }).catch(() => []).finally(() => reading.delete(folder));
  reading.set(folder, read);
  return read;
}

/** `into`: also into other repositories. */
async function walked(folder: string, into: boolean): Promise<{ files: string[]; cut: boolean }> {
  const files: string[] = [], over = Date.now() + WALK.ms;
  let cut = true;
  async function walk(): Promise<void> {
    let level = [""];
    for (let deep = 0; level.length > 0; deep++) {
      if (deep === WALK.deep) return;
      const next: string[] = [];
      for (const below of level) {
        if (files.length >= WALK.files || Date.now() > over) return;
        const entries = await entriesOf(join(folder, below));
        if (!into && below && entries.some(({ name }) => name === ".git")) continue;
        for (const entry of entries) {
          if (entry.isDirectory()) { if (!SKIPPED.has(entry.name)) next.push(`${below}${entry.name}/`); } else if (entry.isFile() && files.length < WALK.files) files.push(below + entry.name);
        }
      }
      level = next;
    }
    cut = false;
  }
  await Promise.race([walk(), Bun.sleep(WALK.ms * 2)]);
  return { files: [...files], cut };
}
