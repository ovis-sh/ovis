import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { appendFileSync, mkdtempSync, renameSync, rmSync, statSync, truncateSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { transcriptPage } from "./transcript-pages.ts";
import { clearScans, forgetTranscriptState } from "./transcript-state.ts";
import { readSettled, scanAheadForTests } from "./transcript-stream.ts";
import { transcriptImageAsync } from "./transcript-images.ts";

const MB = 1024 * 1024;
const roots: string[] = [];
let threshold = () => {};
afterEach(() => {
  threshold();
  threshold = () => {};
  forgetTranscriptState();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
function sessionPath(): string {
  const root = mkdtempSync(join(tmpdir(), "ovis-scan-ahead-"));
  roots.push(root);
  return join(root, "session.jsonl");
}

type Source = "claude-transcript" | "omp-transcript" | "omo-transcript" | "kimi-transcript";
const look = async (path: string, more: { source?: Source; live?: () => boolean; signal?: AbortSignal } = {}) => {
  const source = more.source ?? "claude-transcript";
  return (await readSettled({ path, checkWindow: false, ...more, source }, () => transcriptPage(source, path, { prompts: 10 })))?.value;
};
/** What a reader that starts afresh finds in the file as it is, in one go: the rules a scan ahead must keep to. */
const afresh = (path: string, source: Source = "claude-transcript") => {
  forgetTranscriptState();
  return transcriptPage(source, path, { prompts: 10 });
};
/** the file's generation is made up per process, so only what the page shows is compared */
const shown = (page: ReturnType<typeof transcriptPage> | undefined) => page && { turns: page.turns, metadata: page.metadata, cut: page.cursor === null };

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const record = (n: number, parent: number | null, entry: object) => `${JSON.stringify({ uuid: id(n), parentUuid: parent === null ? null : id(parent), ...entry })}\n`;
const user = (n: number, parent: number | null, content: unknown) => record(n, parent, { type: "user", message: { role: "user", content } });
const answer = (n: number, parent: number | null, text: string) => record(n, parent, { type: "assistant", message: { role: "assistant", model: "claude-opus-5-6", content: [{ type: "text", text }] } });
const clear = (n: number, parent: number | null) => user(n, parent, "<command-name>/clear</command-name>\n<command-message>clear</command-message>\n<command-args></command-args>");
/** `count` records: prompts and their answers of `size` characters, one after another, from uuid `first` on. */
function talk(count: number, size: number, first = 1, parent: number | null = null): string {
  let text = "";
  for (let n = first; n < first + count; n += 1) {
    const before = n === first ? parent : n - 1;
    text += (n - first) % 2 === 0 ? user(n, before, `prompt ${n}`) : answer(n, before, `answer ${n} ${"x".repeat(size)}`);
  }
  return text;
}

/**
 * The most text of records `work` judged without letting anything else of the process run, and all it judged. `begun` runs
 * once, when it has judged a MiB: in the first window of a long transcript.
 */
async function judged(work: () => Promise<unknown>, begun?: () => void): Promise<{ atOnce: number; all: number }> {
  const parse = JSON.parse;
  let now = 0, atOnce = 0, all = 0, on = true;
  const spy = spyOn(JSON, "parse").mockImplementation((text: string, ...rest) => {
    now += text.length;
    all += text.length;
    if (all > MB) { begun?.(); begun = undefined; }
    return parse(text, ...rest);
  });
  const other = (): void => { atOnce = Math.max(atOnce, now); now = 0; if (on) setImmediate(other); };
  setImmediate(other);
  try { await work(); } finally { on = false; spy.mockRestore(); }
  return { atOnce: Math.max(atOnce, now), all };
}

describe("the first look at a long transcript", () => {
  it("lets everything else run while it reads", async () => {
    const path = sessionPath();
    writeFileSync(path, talk(200, 100_000) + talk(20, 10, 201, 200));
    const size = statSync(path).size;
    expect(size).toBeGreaterThan(9 * MB);
    const first = await judged(() => look(path));
    expect(first.all).toBeGreaterThan(size * 0.9);
    expect(first.atOnce).toBeLessThan(MB);
    // each record is parsed once for the scan
    expect(first.all).toBeLessThan(size * 1.5);
    const page = await look(path);
    expect(shown(page)).toEqual(shown(afresh(path)));
  });

  it("reads one transcript once for all who ask, and several by turns", async () => {
    const paths = [sessionPath(), sessionPath(), sessionPath()];
    for (const path of paths) writeFileSync(path, talk(400, 20_000) + talk(20, 10, 401, 400));
    const size = statSync(paths[0]!).size;
    const same = await judged(() => Promise.all([look(paths[0]!), look(paths[0]!), look(paths[0]!)]));
    expect(same.all).toBeLessThan(size * 1.5);
    forgetTranscriptState();
    const all = await judged(() => Promise.all(paths.map((path) => look(path))));
    expect(all.atOnce).toBeLessThan(MB);
    for (const path of paths) expect(shown(await look(path))).toEqual(shown(afresh(path)));
  });

  it("goes on from what it read when the page that asked is gone", async () => {
    const path = sessionPath();
    writeFileSync(path, talk(4000, 20_000) + talk(20, 10, 4001, 4000));
    const size = statSync(path).size;
    const gone = new AbortController();
    const left = await judged(async () => expect(await look(path, { signal: gone.signal })).toBeUndefined(), () => gone.abort());
    expect(left.all).toBeLessThan(size * 0.6);
    const kept = clearScans.get(path)?.scanned ?? 0;
    const rest = await judged(() => look(path));
    expect(kept).toBeGreaterThan(10 * MB);
    expect(rest.all).toBeLessThan((size - kept) * 1.1 + MB);
    expect(shown(await look(path))).toEqual(shown(afresh(path)));
  }, 30_000);

  it("reads nothing for a page that is gone before it began", async () => {
    const path = sessionPath();
    writeFileSync(path, talk(400, 20_000));
    expect((await judged(async () => expect(await look(path, { signal: AbortSignal.abort() })).toBeUndefined())).all).toBe(0);
  });

  it("goes on from each place it can be left at", async () => {
    const path = sessionPath();
    // a rewind, a /clear and a record too long to judge, each across the end of a window of 16 MiB
    writeFileSync(path, talk(1500, 20_000) + user(5000, 1000, "back to 1000") + answer(5001, 5000, "y".repeat(3 * MB)) + clear(5002, 5001)
      + answer(5003, 5002, "z".repeat(13 * MB)) + talk(1500, 20_000, 6000, 5003) + user(9000, 6500, "back to 6500") + talk(20, 10, 9001, 9000));
    const whole = shown(afresh(path));
    const scan = structuredClone(clearScans.get(path)!);
    for (let windows = 1; windows <= 3; windows += 1) {
      forgetTranscriptState();
      for (let looks = 0; looks < 6; looks += 1) {
        const gone = new AbortController();
        let turns = 0;
        // the signal is looked at once before each window
        const signal = new Proxy(gone.signal, { get: (target, key) => key === "aborted" ? ++turns > windows + 2 : Reflect.get(target, key) as unknown });
        await look(path, { signal });
      }
      const page = await look(path);
      expect(shown(page)).toEqual(whole);
      const { branch, floor, scanned, claude } = clearScans.get(path)!;
      expect({ branch, floor, scanned, claude }).toEqual({ branch: scan.branch!, floor: scan.floor, scanned: scan.scanned, claude: scan.claude! });
    }
  }, 60_000);

  it("does not read a last record that is still being written again at each look", async () => {
    const path = sessionPath();
    writeFileSync(path, talk(20, 10) + answer(21, 20, "x".repeat(3 * MB)).slice(0, -1));
    await look(path);
    const kept = clearScans.get(path);
    expect(kept).toBeDefined();
    await look(path);
    expect(clearScans.get(path)).toBe(kept!);
  });

  it("keeps nothing of a pane forgotten meanwhile", async () => {
    const path = sessionPath();
    writeFileSync(path, talk(4000, 20_000));
    let live = true;
    const read = await judged(async () => expect(await look(path, { live: () => live })).toBeUndefined(), () => { live = false; forgetTranscriptState(); });
    expect(read.all).toBeLessThan(statSync(path).size * 0.6);
    expect(clearScans.has(path)).toBe(false);
  }, 30_000);

  it("lets everything else run when it reads one that was rewritten in place", async () => {
    const path = sessionPath();
    writeFileSync(path, talk(120, 100_000));
    await look(path);
    writeFileSync(path, talk(100, 100_000, 500) + talk(20, 10, 601, 600));
    const again = await judged(() => look(path));
    expect(again.all).toBeGreaterThan(statSync(path).size * 0.9);
    expect(again.atOnce).toBeLessThan(MB);
    expect(shown(await look(path))).toEqual(shown(afresh(path)));
  });
});

describe("a transcript that changes while it is scanned", () => {
  const start = talk(200, 200);
  const rewound = user(301, 100, "back to 100") + answer(302, 301, "from there");
  const changes: Record<string, (path: string) => void> = {
    "a /clear is added": (path) => appendFileSync(path, clear(301, 200) + talk(4, 10, 302, 301)),
    "a rewind is added": (path) => appendFileSync(path, rewound),
    "it grows by more than a page reads itself": (path) => appendFileSync(path, talk(100, 200, 301, 200) + clear(500, 400) + talk(60, 200, 501, 500)),
    "half a record is added": (path) => appendFileSync(path, rewound.slice(0, -40)),
    "it is cut short": (path) => truncateSync(path, talk(40, 200).length),
    "another is put in its place": (path) => { writeFileSync(`${path}.new`, talk(30, 90, 700)); renameSync(`${path}.new`, path); },
    "it is rewritten at the same size": (path) => { writeFileSync(path, start.replaceAll("prompt 1", "PROMPT 1")); utimesSync(path, new Date(), new Date(Date.now() + 5000)); },
    "only its times move": (path) => utimesSync(path, new Date(), new Date(Date.now() + 5000)),
  };
  for (const [name, change] of Object.entries(changes)) {
    it(`shows what a new reader finds, whenever ${name}`, async () => {
      threshold = scanAheadForTests(4096);
      let places = 0;
      for (let place = 0; ; place += 1) {
        const path = sessionPath();
        writeFileSync(path, start);
        let turn = 0, changed = false, on = true;
        const other = (): void => {
          if (!on) return;
          if (turn++ === place) { change(path); changed = true; }
          else setImmediate(other);
        };
        setImmediate(other);
        const first = look(path).catch((error: Error) => error.name);
        const second = look(path).catch((error: Error) => error.name);
        const read = await first;
        await second;
        on = false;
        if (!changed) break;
        places += 1;
        // a replaced transcript is authorized afresh by the next look
        if (typeof read === "string") expect({ name, place, read }).toEqual({ name, place, read: "ConversationReadPending" });
        const page = shown(await look(path));
        expect({ place, page }).toEqual({ place, page: shown(afresh(path)) });
      }
      expect(places).toBeGreaterThan(5);
    });
  }

  it("serves the picture a lookup beside it asks for", async () => {
    threshold = scanAheadForTests(4096);
    const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=";
    const path = sessionPath();
    writeFileSync(path, start + user(301, 200, [{ type: "image", source: { type: "base64", media_type: "image/png", data: png } }]) + answer(302, 301, "seen"));
    const [page, picture, again] = await Promise.all([look(path), transcriptImageAsync(path, `${id(301)}:0`), look(path)]);
    expect(Buffer.from(picture!.bytes).toString("base64")).toBe(png);
    expect(shown(page)).toEqual(shown(again));
    expect(shown(page)).toEqual(shown(afresh(path)));
  });
});

describe("other agents' transcripts", () => {
  const said = (n: number, role: string, text: string) => `${JSON.stringify({ type: "message", id: String(n), message: { role, content: [{ type: "text", text }] } })}\n`;
  const lines = (clearType: string) => Array.from({ length: 300 }, (_, n) => n === 150 ? `${JSON.stringify({ type: clearType, customType: clearType })}\n` : said(n, n % 2 === 0 ? "user" : "assistant", `text ${n} ${"x".repeat(300)}`)).join("")
    + `${JSON.stringify({ type: "model_change", provider: "p", modelId: "m2" })}\n${said(301, "user", "last")}`;
  for (const source of ["omp-transcript", "omo-transcript", "kimi-transcript"] as const) {
    it(`${source}: a scan ahead finds what one go finds`, async () => {
      threshold = scanAheadForTests(4096);
      const path = sessionPath();
      writeFileSync(path, lines("context_clear"));
      const whole = shown(afresh(path, source));
      const { id: _, read: __, ...kept } = clearScans.get(path)!;
      forgetTranscriptState();
      expect(shown(await look(path, { source }))).toEqual(whole);
      expect(clearScans.get(path)!).toMatchObject(kept);
    });
  }
});
