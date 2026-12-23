import { createConnection } from "node:net";

/**
 * Asks herdr or herdr-core one thing over its socket (on Windows, its pipe): one connection, one line of JSON each way.
 * Both read the same line, herdr passing over the `jsonrpc` it does not need.
 */
export function ask(socket: string, method: string, params: object = {}, ms = 10_000): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const connection = createConnection(socket);
    const parts: Buffer[] = [];
    const fail = (why: string): void => { connection.destroy(); reject(new Error(`${method}: ${why}`)); };
    connection.setTimeout(ms, () => fail(`no answer in ${ms} ms`));
    connection.once("error", (error) => fail(error.message));
    connection.once("close", () => fail("closed without an answer"));
    connection.once("connect", () => connection.write(`${JSON.stringify({ jsonrpc: "2.0", id: "1", method, params })}\n`));
    connection.on("data", (part: Buffer) => {
      const end = part.indexOf("\n");
      parts.push(end < 0 ? part : part.subarray(0, end));
      if (end < 0) return;
      try {
        const answer = JSON.parse(Buffer.concat(parts).toString()) as { result?: unknown; error?: { message: string } };
        if (answer.error) return fail(answer.error.message);
        resolve(answer.result);
        connection.destroy();
      } catch { fail("the answer is no JSON"); }
    });
  });
}
