import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import * as z from "zod/mini";
import { writePrivate } from "./private.ts";

/** Who comes with a key: the device that brought it, and what that device was known by then. A key stays its device's also once that is gone or has another key: whoever held it then may hold it still. */
const Bound = z.object({ device: z.string(), proof: z.string() });
type Bound = z.infer<typeof Bound>;
/** What outlives a restart. `secret` and `shared` make the PC's address, so with others no phone finds it. `relays`: what the program chose, where nobody named one. */
const Kept = z.object({ secret: z.string(), shared: z.string(), relays: z.array(z.string()), keys: z.record(z.string(), Bound) });

const Said = z.object({ lines: z.array(z.object({ relay: z.string(), address: z.string(), up: z.boolean() })) });

/** Of a key whose device has another one now: no device is known by that. */
const REPLACED = "replaced";
/** So many keys one device may bring: a phone brings one, and another where it was signed out meanwhile or lost what it kept. */
const MOST_KEYS = 200;
/** What became of a key that a device brought: it is that device now, it is another one that still is, was another one, or this device has brought too many. */
export type Brought = "bound" | "taken" | "gone" | "many";

/** So long the program has to run until its next end counts as the first one. */
const WELL_MS = 60_000;
const MOST_WAIT_MS = 60_000;

const secret = (): string => randomBytes(32).toString("base64url");

/**
 * The way to this PC from any network: runs the program of next/connection, which holds the lines to the relays, and
 * keeps which key is whose. The program passes what comes on to `to`, with `pass` and the key that asks (`whose`).
 */
export class Tunnel {
  /** What the program shows where it brings a request, new at every start of Ovis. */
  readonly pass = secret();
  #kept: z.infer<typeof Kept>;
  #lines: z.infer<typeof Said>["lines"] = [];
  #program: Bun.Subprocess<"pipe", "pipe", "inherit"> | undefined;
  #waits: Timer | undefined;
  #ends = 0;
  #stopped = false;
  /** Whom the program lets in, as it was told last. */
  #told = "";

  /** `named`: the relays somebody named, none for the nearest free one. `stands`: whether that device is still one, and known by the same; asking leaves no trace. */
  constructor(private readonly file: string, private readonly command: readonly string[], private readonly named: readonly string[], private readonly stands: (bound: Bound) => boolean) {
    this.#kept = read(file) ?? { secret: secret(), shared: secret(), relays: [], keys: {} };
  }

  start(to: string): void {
    if (this.#stopped) return;
    const began = Date.now(), { OVIS_TOKEN: _, ...env } = process.env;
    const ended = (why: unknown): void => {
      this.#lines = [];
      if (this.#stopped) return;
      this.#ends = Date.now() - began > WELL_MS ? 0 : this.#ends + 1;
      const wait = Math.min(MOST_WAIT_MS, 500 * 2 ** this.#ends);
      console.warn(`tunnel: the program ended (${String(why)}), started again in ${wait / 1000} s`);
      this.#waits = setTimeout(() => { this.start(to); }, wait);
    };
    let program: Bun.Subprocess<"pipe", "pipe", "inherit">;
    try { program = Bun.spawn([...this.command], { env, stdin: "pipe", stdout: "pipe", stderr: "inherit", windowsHide: true }); }
    catch (error) { ended(error); return; }
    this.#program = program;
    this.#told = "";
    this.#tell({ secret: this.#kept.secret, shared: this.#kept.shared, relays: this.named.length ? this.named : this.#kept.relays.length ? this.#kept.relays : ["free"], to, pass: this.pass });
    void this.#hear(program.stdout).catch((error: unknown) => { console.warn(`tunnel: ${String(error)}`); program.kill(); });
    void program.exited.then(ended);
  }

  /** Where this PC is to be found now, best first. */
  get addresses(): string[] {
    return this.#lines.filter(({ address }) => address).sort((a, b) => Number(b.up) - Number(a.up)).map(({ address }) => address);
  }

  get devices(): string[] { return Object.values(this.#kept.keys).map(({ device }) => device); }

  /** From now on `key` is this device, and no other key is, unless it is or ever was another device's. */
  bind(key: string, bound: Bound): Brought {
    const { keys } = this.#kept, has = keys[key], own = Object.keys(keys).filter((old) => keys[old]!.device === bound.device);
    if (has && has.device !== bound.device) return this.stands(has) ? "taken" : "gone";
    if (!has && own.length >= MOST_KEYS) return "many";
    this.#keep({ keys: { ...keys, ...Object.fromEntries(own.map((old) => [old, { ...bound, proof: REPLACED }])), [key]: bound } });
    this.recheck();
    return "bound";
  }

  whose(key: string): Bound | undefined {
    const bound = Object.hasOwn(this.#kept.keys, key) ? this.#kept.keys[key] : undefined;
    return bound && this.stands(bound) ? bound : undefined;
  }

  /** Whether a key is this device now. */
  knows(device: string): boolean { return Object.keys(this.#kept.keys).some((key) => this.whose(key)?.device === device); }

  /** The devices are others now: who is none any more is out at once. */
  recheck(): void { this.#tell({}); }

  stop(): Promise<unknown> {
    this.#stopped = true;
    clearTimeout(this.#waits);
    // it ends by itself then, and says goodbye to the phones first
    void this.#program?.stdin.end();
    return Promise.race([this.#program?.exited, Bun.sleep(2_000).then(() => this.#program?.kill())]);
  }

  #tell(more: object): void {
    const program = this.#program, keys = Object.keys(this.#kept.keys).filter((key) => this.whose(key)), told = String(keys);
    if (!program || program.exitCode !== null || this.#stopped || (told === this.#told && !("secret" in more))) return;
    try {
      void program.stdin.write(`${JSON.stringify({ ...more, keys })}\n`);
      void program.stdin.flush();
      this.#told = told;
    } catch { /* it has just ended, and hears all of it at its next start */ }
  }

  async #hear(said: ReadableStream<Uint8Array>): Promise<void> {
    const letters = new TextDecoder();
    let text = "";
    for await (const bytes of said) {
      text += letters.decode(bytes, { stream: true });
      const lines = text.split("\n");
      text = lines.pop()!;
      for (const line of lines) {
        this.#lines = Said.parse(JSON.parse(line)).lines;
        // it stays where its phones look for it
        const relays = this.#lines.map(({ relay }) => relay);
        if (!this.named.length && this.addresses.length && String(relays) !== String(this.#kept.relays)) this.#keep({ relays });
      }
    }
  }

  #keep(change: Partial<z.infer<typeof Kept>>): void {
    const next = { ...this.#kept, ...change };
    writePrivate(this.file, JSON.stringify(next), true);
    this.#kept = next;
  }
}

/** Null where there is none yet. One that cannot be read is not written over: with other secrets every phone would lose this PC. */
function read(file: string): z.infer<typeof Kept> | null {
  let text: string;
  try { text = readFileSync(file, "utf8"); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  return Kept.parse(JSON.parse(text));
}
