import { closeSync, constants, existsSync, fstatSync, openSync, readSync, renameSync, statSync, watch, type FSWatcher, writeSync } from "node:fs";
import { join } from "node:path";
import type { Answer, Message, Question, Status } from "../protocol/v1.ts";
import type { Json } from "../agents/jsonl.ts";
import type { Result } from "./receipts.ts";
import type { Runtime } from "./runtime.ts";

/** The files and pane used by a Collie channel. The caller creates the folder before binding it. */
export interface ChannelBinding {
  pane: string | null;
  folder: string;
  /** Creates the hidden shell pane on the first message. */
  start?: () => Promise<string>;
}

/**
 * Claude's stream-json channel used by Collie.
 *
 * Claude owns the process. Ovis writes complete JSON messages to `in` and reads complete lines from
 * `out`. Both files live in the Collie folder, so a new Ovis process can continue reading the same
 * session after a restart. The channel never starts a process itself. `start` only builds the shell
 * command that the runtime may run when Collie receives its first message.
 */
export class Channel {
  status: Status = "idle";
  question: Question | null = null;
  /** The Claude session id, used to find the matching JSONL record. */
  session: string | null = null;
  #file: number;
  #at = 0;
  #said = "";
  #asked: Json = {};
  #pending: Json[] = [];
  #writes: { line: object; start: boolean; resolve: (result: Result) => void }[] = [];
  #draining = false;
  #answers: Record<string, string> = {};
  #watcher: FSWatcher;
  #closed = false;
  problem: "missing" | "signed_out" | null = null;

  #start: (() => Promise<string | boolean>) | undefined;
  #starting: Promise<string | boolean> | undefined;

  constructor(public pane: string | null, private readonly folder: string, private readonly news: (live?: string) => void = () => {}, start?: () => Promise<string | boolean>) {
    this.#start = start;
    this.#file = openSync(join(folder, "out"), "a+");
    this.#watcher = watch(join(folder, "out"), () => this.#hear());
    this.#hear();
  }

  /** The shell command. `<>` keeps the FIFO open while no request is being written. */
  static start = (folder: string, resume?: string, at = (file: string): string => `'${join(folder, file).replaceAll("'", "'\\''")}'`): string =>
    `mkfifo ${at("in")} 2>/dev/null || :; claude -p --input-format stream-json --output-format stream-json --include-partial-messages --verbose --permission-prompt-tool stdio --permission-mode default ${resume ? `--resume ${resume} ` : ""}<> ${at("in")} >> ${at("out")}`;

  /** Close the file watcher and output descriptor when the Ovis instance ends. */
  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#watcher.close();
    closeSync(this.#file);
  }

  /** The runtime view of the pane, with channel status replacing a shell's stale status. */
  over(runtime: Runtime): Runtime {
    return {
      ...runtime,
      read: async () => {
        this.#hear();
        const all = await runtime.read();
        return { ...all, panes: all.panes.map((pane) => pane.id === this.pane ? { ...pane, status: this.status } : pane) };
      },
      state: async (pane) => {
        const state = await runtime.state(pane);
        return state && pane === this.pane ? { ...state, status: this.status } : state;
      },
    };
  }

  async message({ text, files }: Message): Promise<Result> {
    if (this.question && !this.#canWrite()) this.#now("idle", null);
    if (this.question) return { result: "refused", why: "question" };
    return this.#tell({ type: "user", message: { role: "user", content: [text, ...files].filter(Boolean).join("\n") }, parent_tool_use_id: null });
  }

  #canWrite(): boolean {
    try { const pipe = openSync(join(this.folder, "in"), constants.O_WRONLY | constants.O_NONBLOCK); closeSync(pipe); return true; } catch { return false; }
  }

  async stop(): Promise<Result> {
    return this.#tell({ type: "control_request", request_id: crypto.randomUUID(), request: { subtype: "interrupt" } }, false, true);
  }

  async answer({ question: id, options, text }: Answer): Promise<Result> {
    const { question } = this, { request_id, request } = this.#asked;
    if (question?.id !== id) return { result: "gone", now: question };
    let response: object = { behavior: "deny", message: text || "The person said no." };
    if (request.input?.questions) {
      this.#answers[question.text] = text ?? question.options.filter((option) => options.includes(option.id)).map(({ label }) => label).join(", ");
      if (this.#ask()) return { result: "delivered" };
      response = { behavior: "allow", updatedInput: { ...request.input, answers: this.#answers } };
    } else if (options[0] === "yes") {
      response = { behavior: "allow", updatedInput: request.input };
    }
    const result = await this.#tell({ type: "control_response", response: { subtype: "success", request_id, response } });
    if (result.result === "delivered" || this.#pending.length > 0) {
      const next = this.#pending.shift();
      this.#asked = next ?? {};
      this.#answers = {};
      if (next) { this.#ask(); this.news(); } else this.#now("working", null);
    }
    return result;
  }

  /** Writes one complete JSON request to the FIFO. */
  #tell(line: object, start = true, priority = false): Promise<Result> {
    return new Promise((resolve) => { const item = { line, start, resolve }; if (priority) this.#writes.unshift(item); else this.#writes.push(item); void this.#drainWrites(); });
  }

  async #drainWrites(): Promise<void> {
    if (this.#draining) return;
    this.#draining = true;
    try { while (this.#writes.length > 0) { const item = this.#writes.shift()!; item.resolve(await this.#write(item.line, item.start)); } }
    finally { this.#draining = false; }
  }

  async #write(line: object, start = true): Promise<Result> {
    let pipe: number | undefined;
    for (let attempt = 0; attempt < (start ? 200 : 1); attempt++) {
      try {
        pipe = openSync(join(this.folder, "in"), constants.O_WRONLY | constants.O_NONBLOCK);
        break;
      } catch {
        if (!start || !this.#start) return { result: "refused", why: "no_agent", message: this.problem === "missing" ? "Claude is not installed on this PC." : this.problem === "signed_out" ? "Claude is not signed in on this PC." : "Claude is not running." };
        if (attempt === 0 && !await this.#begin()) return { result: "refused", why: "no_agent", message: this.problem === "missing" ? "Claude is not installed on this PC." : this.problem === "signed_out" ? "Claude is not signed in on this PC." : "Claude is not running." };
        await Bun.sleep(50);
      }
    }
    if (pipe === undefined) return { result: "refused", why: "no_agent", message: this.problem === "missing" ? "Claude is not installed on this PC." : this.problem === "signed_out" ? "Claude is not signed in on this PC." : "Claude is not running." };
    try {
      for (let rest = Buffer.from(`${JSON.stringify(line)}\n`); rest.length > 0;) {
        try {
          rest = rest.subarray(writeSync(pipe, rest));
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "EAGAIN") throw error;
          await Bun.sleep(5);
        }
      }
    } catch {
      return { result: "unclear" };
    } finally {
      closeSync(pipe);
    }
    this.#now("working");
    return { result: "delivered" };
  }

  /** Start Claude once, then wait until its FIFO exists and is held open. */
  async #begin(): Promise<boolean> {
    if (!this.#start) return false;
    if (this.#at > 0) {
      const output = join(this.folder, "out");
      try { renameSync(output, join(this.folder, `out.${Date.now()}`)); } catch { /* the current run can still continue */ }
      this.#watcher.close();
      closeSync(this.#file);
      this.#file = openSync(output, "a+");
      this.#watcher = watch(output, () => this.#hear());
      this.#at = 0;
    } else {
      try { if (statSync(join(this.folder, "out")).size > 0) { /* a prior output is already loaded */ } } catch { /* created by the channel constructor */ }
    }
    this.#starting ??= this.#start().then((pane) => { if (typeof pane === "string") this.pane = pane; return pane; }).finally(() => { this.#starting = undefined; });
    if (!await this.#starting || this.pane === null) return false;
    for (let at = 0; at < 200; at++) {
      if (existsSync(join(this.folder, "in"))) return true;
      await Bun.sleep(50);
    }
    return false;
  }

  #now(status: Status, question: Question | null = null): void {
    this.status = status;
    this.question = question;
    this.news();
  }

  /** Show the next question in a multi-question AskUserQuestion request, or the permission card. */
  #ask(): boolean {
    if (this.pane === null) return false;
    const { request_id, request: { input, description, tool_name } } = this.#asked;
    const next = input?.questions?.find(({ question }: Json) => !(question in this.#answers));
    if (input?.questions && !next) return false;
    this.#now("blocked", {
      kind: "question",
      id: `${request_id}.${Object.keys(this.#answers).length}`,
      pane: this.pane,
      asked: Date.now(),
      text: next?.question ?? [description ?? tool_name ?? "Claude asks for permission", input?.command].filter(Boolean).join(" · "),
      about: next ? null : input?.command ?? JSON.stringify(input ?? {}, null, 2),
      options: next ? next.options.map(({ label, description: detail }: Json, at: number) => ({ id: String(at + 1), label, detail: detail ?? null })) : [{ id: "yes", label: "네", detail: "허용" }, { id: "no", label: "아니요", detail: "거부" }],
      many: next?.multiSelect ?? false,
      write: true,
    });
    return true;
  }

  /** Consume only complete output lines. A partial final line is read on the next file event. */
  #hear(): void {
    if (this.#closed) return;
    const size = fstatSync(this.#file).size;
    if (size <= this.#at) return;
    const bytes = Buffer.alloc(size - this.#at);
    readSync(this.#file, bytes, 0, bytes.length, this.#at);
    const end = bytes.lastIndexOf("\n") + 1;
    if (end <= 0) return;
    const lines = bytes.subarray(0, end);
    this.#at += end;
    for (const line of lines.toString().split("\n").filter(Boolean)) {
      try { this.#take(JSON.parse(line) as Json); } catch { /* a malformed vendor line must not stop the channel */ }
    }
  }

  #take(line: Json): void {
    if (line["parent_tool_use_id"]) return;
    this.session = line["session_id"] ?? this.session;
    const event = line["event"] ?? (line["type"] === "stream_event" ? line["event"] : undefined);
    const type = event?.["type"], delta = event?.["delta"];
    if (type === "message_start") {
      this.#said = "";
      this.#now("working");
    } else if (delta?.["type"] === "text_delta" && typeof delta["text"] === "string") {
      this.news(this.#said += delta["text"]);
      this.status = "working";
    } else if (line["type"] === "control_request") {
      if (this.question) { this.#pending.push(line); return; }
      this.#asked = line;
      this.#answers = {};
      this.#ask();
    } else if (line["type"] === "result") {
      if (line["is_error"] && /auth|login|sign.?in/i.test(String(line["result"] ?? line["error"] ?? ""))) this.problem = "signed_out";
      this.status = "idle";
      this.question = null;
      this.news(this.#said);
    } else if (line["type"] === "user" && this.question) {
      const next = this.#pending.shift();
      this.#asked = next ?? {};
      this.#answers = {};
      if (next) { this.#ask(); this.news(); } else this.#now("working", null);
    }
  }
}
