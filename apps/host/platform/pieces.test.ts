import { expect, it } from "bun:test";
import { piece } from "./pieces.ts";

const busy = (ms: number): void => { for (const end = performance.now() + ms; performance.now() < end;); };

it("does one piece after the other, whoever asked first, and lets others have a turn between them", async () => {
  const done: string[] = [];
  let over = false, others = 0;
  const go = async (name: string, rests: boolean): Promise<void> => { for (let n = 0; n < 3; n++) await piece(() => { busy(2); done.push(`${name}${n} ${others}`); others = 0; }, rests); };
  const look = (): void => { others += 1; if (!over) setImmediate(look); };
  setImmediate(look);
  await Promise.all([go("a", false), go("b", true)]);
  over = true;
  expect(done.map((one) => one.split(" ")[0]!)).toEqual(["a0", "b0", "a1", "b1", "a2", "b2"]);
  expect(done.slice(1).every((one) => !one.endsWith(" 0"))).toBe(true);
});

it("leaves the thread free after a piece for a quarter of the time that took", async () => {
  let ended = 0;
  await piece(() => { busy(40); ended = performance.now(); });
  // a timer may be called up to a millisecond before its time
  expect(await piece(() => performance.now() - ended)).toBeGreaterThan(8);
});

it("goes on after a piece that failed", async () => {
  const failed = piece(() => { throw new Error("gone"); }), next = piece(() => "read");
  await expect(failed).rejects.toThrow("gone");
  expect(await next).toBe("read");
});
