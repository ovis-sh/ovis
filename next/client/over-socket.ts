/** So long a proxy may take that never says that it knows no WebSockets. */
const OPEN_MS = 5_000;
/** Whether the last one did not open. */
let failed = false;

/**
 * What a PC tells without an end, over a WebSocket, and as the answer to a request would have it. null where none opens:
 * a request then says why, or brings the same.
 */
export async function overSocket(open: () => WebSocket, signal: AbortSignal): Promise<Response | null> {
  // a browser holds WebSockets back for seconds after some that failed, also once the PC is there again: a request finds that out
  if (failed) await globalThis.fetch("/api/health", { signal, cache: "no-store" });
  // an old Safari throws where the page's rules name no WebSocket
  const answer = await answered(open, signal).catch(() => null);
  failed = !answer && !signal.aborted;
  return answer;
}

/** The PC sends a few parts ahead, and one more for each that was read, so that it writes nothing for a page that does not read, as over a request (`streamed` in next/server/index.ts). */
async function answered(open: () => WebSocket, signal: AbortSignal): Promise<Response | null> {
  const socket = open(), parts: Uint8Array[] = [];
  let body: ReadableStreamDefaultController<Uint8Array> | undefined, came = (): void => {};
  socket.binaryType = "arraybuffer";
  socket.onmessage = ({ data }: MessageEvent<ArrayBuffer>) => { parts.push(new Uint8Array(data)); came(); };
  return await new Promise((resolve) => {
    // at once, also where the other end does not answer to that any more
    const end = (): void => {
      socket.onclose = socket.onmessage = null;
      signal.removeEventListener("abort", end);
      clearTimeout(late);
      socket.close(1000);
      resolve(null);
      body?.close();
    };
    const late = setTimeout(end, OPEN_MS);
    signal.addEventListener("abort", end);
    socket.onclose = end;
    socket.onopen = () => {
      clearTimeout(late);
      resolve(new Response(new ReadableStream<Uint8Array>({
        start(stream) { body = stream; },
        async pull(stream) {
          while (!parts.length) await new Promise<void>((next) => { came = next; });
          stream.enqueue(parts.shift()!);
          socket.send("more");
        },
      }, { highWaterMark: 0 })));
    };
  });
}
