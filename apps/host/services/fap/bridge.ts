import type { Delivered, FapError, Json, Link, Result, StopSignal, SubscribeParams } from "../../../../packages/fap-link/link.ts";
import { type ChildPipe, linkServeCommand, spawnLinkServe, type Command, type Unavailable } from "./link-serve.ts";
import { RETRY } from "./ops.ts";
import { LinkError, linkFailure, pipeLink, type PipeLink, type PipeLinkOptions } from "./pipe-link.ts";

export interface Timer {
  set(run: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

const realTimer: Timer = {
  set: (run, ms) => { const handle = setTimeout(run, ms); (handle as { unref?: () => void }).unref?.(); return handle; },
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export interface BridgeOptions {
  command?: () => Command;
  spawn?: (argv: readonly string[]) => ChildPipe | { readonly reason: "start_failed"; readonly detail: string };
  timer?: Timer;
  pipe?: PipeLinkOptions;
}

/** How long a pipe with no call and no stream is kept: the child says goodbye at 60 s, so it is retired first. */
export const QUIET_MS = 55_000;
/** How long a failed start is remembered, so a storm of reconnecting pages does not spawn a child each. */
export const FAILED_MS = 5_000;
/** How long a retiring child has to exit by itself before it is killed. */
export const EXIT_MS = 5_000;

export type BridgeState = { readonly state: "none" | "starting" | "ready" } | { readonly state: "failed"; readonly reason: Unavailable; readonly detail?: string };

export interface Bridge extends Link {
  status(): BridgeState;
}

interface Pipe {
  readonly child: ChildPipe;
  readonly link: PipeLink;
  ready: boolean;
  busy: number;
  quiet?: unknown;
}

/**
 * The one `link serve` child of this host, shared by every caller. It starts on the first request, and a request it
 * cannot start answers why (`details.reason`, one of `Unavailable`). Nothing restarts by itself: a child that ended, or
 * one retired after QUIET_MS with nothing on it, is followed by a fresh one at the next request. A call the child
 * answered not dispatched (its goodbye), or a read the pipe lost after its line went out, is sent once more on a fresh
 * pipe; a write that may have run is never sent again.
 */
export function createBridge({ command = linkServeCommand, spawn = (argv) => spawnLinkServe(argv), timer = realTimer, pipe: pipeOptions = {} }: BridgeOptions = {}): Bridge {
  let current: Pipe | undefined;
  let failed: { reason: Unavailable; detail?: string } | undefined;
  let closed = false;

  const fail = (reason: Unavailable, detail?: string) => {
    failed = detail === undefined ? { reason } : { reason, detail };
    timer.set(() => { failed = undefined; }, FAILED_MS);
  };

  const unavailable = (): FapError => {
    const reason = failed?.reason ?? "hello_failed";
    const code = reason === "link_version" || reason === "link_serve_missing" ? "unsupported" : "device_unavailable";
    return { code, message: `The agent link on this PC is unavailable (${reason}).`, details: { reason, ...(failed?.detail === undefined ? {} : { detail: failed.detail }), link: { phase: "not_reached", route: "pipe" } } };
  };

  const retire = (pipe: Pipe) => {
    if (current === pipe) current = undefined;
    timer.clear(pipe.quiet);
    void pipe.link.close().finally(() => {
      const kill = timer.set(() => pipe.child.kill(), EXIT_MS);
      void pipe.child.exited.then(() => timer.clear(kill));
    });
  };

  const settle = (pipe: Pipe) => {
    pipe.busy -= 1;
    if (pipe.busy === 0 && current === pipe) pipe.quiet = timer.set(() => retire(pipe), QUIET_MS);
  };

  const take = (pipe: Pipe) => {
    timer.clear(pipe.quiet);
    pipe.busy += 1;
  };

  /** The ready pipe, started if there is none, or why there can be none. */
  const open = async (): Promise<Pipe | FapError> => {
    if (closed) return linkFailure("link_closed", "not_reached", "This link to the agent host is closed.");
    if (current !== undefined) {
      const pipe = current;
      take(pipe);
      if (pipe.ready) return pipe;
      try {
        await pipe.link.hello();
        return pipe;
      } catch {
        settle(pipe);
        return unavailable();
      }
    }
    if (failed !== undefined) return unavailable();
    const resolved = command();
    if ("reason" in resolved) {
      fail(resolved.reason, resolved.detail);
      return unavailable();
    }
    const child = spawn(resolved.argv);
    if ("reason" in child) {
      fail(child.reason, child.detail);
      return unavailable();
    }
    const pipe: Pipe = { child, link: pipeLink(child, pipeOptions), ready: false, busy: 1 };
    current = pipe;
    void pipe.link.ended.then(() => {
      if (current === pipe) current = undefined;
      timer.clear(pipe.quiet);
    });
    try {
      await pipe.link.hello();
      pipe.ready = true;
      return pipe;
    } catch (error) {
      if (current === pipe) current = undefined;
      child.kill();
      const code = await child.exited;
      const reason = error instanceof LinkError ? error.error.details?.["reason"] : undefined;
      fail(reason === "link_version" ? "link_version" : code === 2 ? "link_serve_missing" : "hello_failed");
      return unavailable();
    }
  };

  const call = async (op: string, params: Json, signal: StopSignal | undefined, resent: boolean): Promise<Result> => {
    const pipe = await open();
    if (!("link" in pipe)) return { kind: "error", error: pipe };
    let answer: Result;
    try {
      answer = await pipe.link.call(op, params, signal === undefined ? undefined : { signal });
    } finally {
      settle(pipe);
    }
    if (answer.kind === "ok") return answer;
    const { reason, lost, ...details } = answer.error.details ?? {};
    if (!resent && reason === "not_dispatched") {
      retire(pipe);
      return call(op, params, signal, true);
    }
    if (lost === "ended" && current === pipe) current = undefined;
    if (!resent && reason === "delivery_unknown" && lost === "ended" && RETRY[op] === "read") return call(op, params, signal, true);
    return lost === undefined ? answer : { kind: "error", error: { ...answer.error, details: { ...details, reason: reason ?? null } } };
  };

  return {
    status() {
      if (failed !== undefined) return { state: "failed", ...failed };
      if (current === undefined) return { state: "none" };
      return { state: current.ready ? "ready" : "starting" };
    },

    async hello() {
      const pipe = await open();
      if (!("link" in pipe)) throw new LinkError(pipe);
      try {
        return await pipe.link.hello();
      } finally {
        settle(pipe);
      }
    },

    call: (op, params, limits) => call(op, params, limits?.signal, false),

    subscribe(params: SubscribeParams): AsyncIterable<Delivered> {
      return {
        async *[Symbol.asyncIterator]() {
          const pipe = await open();
          if (!("link" in pipe)) throw new LinkError(pipe);
          try {
            yield* pipe.link.subscribe(params);
          } finally {
            settle(pipe);
          }
        },
      };
    },

    async close() {
      closed = true;
      if (current !== undefined) {
        const pipe = current;
        current = undefined;
        timer.clear(pipe.quiet);
        await pipe.link.close();
        if (await Promise.race([pipe.child.exited.then(() => true), new Promise<false>((resolve) => timer.set(() => resolve(false), EXIT_MS))]) === false) pipe.child.kill();
      }
    },
  };
}
