/** Process output helpers for commands that must finish writing before exiting. */

type OutputError = NodeJS.ErrnoException & { readonly code?: string };
type OutputStream = NodeJS.WriteStream;

const isBrokenPipe = (error: unknown): boolean =>
  typeof error === "object" && error !== null && (error as OutputError).code === "EPIPE";

let handlersInstalled = false;
const pending = new Map<OutputStream, Set<Promise<void>>>();

function trackWrites(stream: OutputStream): void {
  const original = stream.write.bind(stream) as (chunk: string | Uint8Array, encodingOrCallback?: string | ((error?: Error | null) => void), callback?: (error?: Error | null) => void) => boolean;
  const waiting = new Set<Promise<void>>();
  pending.set(stream, waiting);
  stream.write = ((chunk: string | Uint8Array, encodingOrCallback?: string | ((error?: Error | null) => void), callback?: (error?: Error | null) => void): boolean => {
    const callbackFn = typeof encodingOrCallback === "function" ? encodingOrCallback : callback;
    const encoding = typeof encodingOrCallback === "string" ? encodingOrCallback : undefined;
    let finish!: () => void;
    const complete = new Promise<void>((resolve) => { finish = resolve; });
    waiting.add(complete);
    const done = (error?: Error | null): void => {
      waiting.delete(complete);
      finish();
      if (typeof callbackFn === "function") callbackFn(error);
    };
    try {
      return encoding === undefined
        ? original(chunk, done)
        : original(chunk, encoding, done);
    } catch (error) {
      done(error instanceof Error ? error : new Error(String(error)));
      throw error;
    }
  }) as typeof stream.write;
}

async function waitForWrites(): Promise<void> {
  while (true) {
    const writes = [...pending.values()].flatMap((waiting) => [...waiting]);
    if (writes.length === 0) return;
    await Promise.all(writes);
  }
}

function installOutputErrorHandlers(): void {
  if (handlersInstalled) return;
  handlersInstalled = true;
  for (const stream of [process.stdout, process.stderr]) {
    trackWrites(stream);
    stream.on("error", (error: unknown) => {
      if (isBrokenPipe(error)) return;
      process.nextTick(() => { throw error; });
    });
  }
}

function flush(stream: NodeJS.WriteStream): Promise<void> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (): void => {
      if (settled) return;
      settled = true;
      stream.off("error", onError);
      resolve();
    };
    const onError = (error: unknown): void => {
      finish();
      if (!isBrokenPipe(error)) process.nextTick(() => { throw error; });
    };
    stream.once("error", onError);
    try {
      stream.write("", finish);
    } catch (error) {
      onError(error);
    }
  });
}

installOutputErrorHandlers();

/** Waits for stdout and stderr to hand all queued output to their destinations, then exits. */
export async function exitAfterOutput(code: number): Promise<never> {
  await waitForWrites();
  await Promise.all([flush(process.stdout), flush(process.stderr)]);
  process.exit(code);
}
