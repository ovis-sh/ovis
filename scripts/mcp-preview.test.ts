import { expect, it } from "bun:test";
import { PassThrough } from "node:stream";
import { MAX_SHARED_JPEG } from "../packages/protocol/browser-panel.ts";
import { mcpPictures, observeLines } from "./mcp-preview.ts";

const jpeg = (data = "/9j/AA==") => ({ type: "image", mimeType: "image/jpeg", data });
const call = (id: string | number, name = "show") => ({ jsonrpc: "2.0", id, method: "tools/call", params: { name } });
const reply = (id: string | number, ...content: unknown[]) => ({ jsonrpc: "2.0", id, result: { content } });

it("displays only the newest JPEG of the matching tool and response, never a cancelled, failed or unrelated image", () => {
  const frames: string[] = [];
  const tap = mcpPictures("show", image => frames.push(image));
  tap.request(call("1", "other"));
  tap.request(call(1));
  tap.response(reply("1", jpeg()));
  tap.response({ ...reply(1, jpeg()), method: "other" });
  tap.response(reply(1, jpeg(), { type: "text", text: "ignore" }, jpeg("/9j/BB==")));
  tap.response(reply(1, jpeg()));
  expect(frames).toEqual(["data:image/jpeg;base64,/9j/BB=="]);
  tap.request(call(2));
  tap.request({ method: "notifications/cancelled", params: { requestId: 2 } });
  tap.response(reply(2, jpeg()));
  for (const result of [{ content: [jpeg()], isError: true }, { content: [jpeg("/9j/!" + "a".repeat(40))] },
    { content: [jpeg("/9j/" + "a".repeat(MAX_SHARED_JPEG))] }, { content: [jpeg(), { ...jpeg(), mimeType: "image/png" }] },
    { content: [{ type: "text", text: JSON.stringify(jpeg()) }] }]) {
    tap.request(call(3));
    tap.response({ id: 3, result });
    tap.response(reply(3, jpeg()));
  }
  expect(frames).toHaveLength(1);
});

it("copies MCP bytes untouched, ignoring invalid and oversized records even across chunks", async () => {
  const stream = new PassThrough();
  const sent: Buffer[] = [];
  const frames: string[] = [];
  const tap = mcpPictures("show", image => frames.push(image));
  observeLines(stream, row => { tap.request(row); tap.response(row); });
  stream.on("data", data => sent.push(Buffer.from(data)));
  const data = Buffer.from(["bad", JSON.stringify(call(1)), " ".repeat(1024 * 1024 + 1) + JSON.stringify(reply(1, jpeg())),
    JSON.stringify({ ...call(2), jsonrpc: "1" }), JSON.stringify(reply(2, jpeg())), JSON.stringify(call("three")),
    JSON.stringify(reply("three", { type: "text", text: "한글" }, jpeg("/9j/CC=="))), ""].join("\r\n"));
  const ended = new Promise<void>(resolve => stream.once("end", resolve));
  for (let i = 0; i < data.length; i += 371) stream.write(data.subarray(i, i + 371));
  stream.end();
  await ended;
  expect(Buffer.concat(sent).equals(data)).toBe(true);
  expect(frames).toEqual(["data:image/jpeg;base64,/9j/CC=="]);
});
