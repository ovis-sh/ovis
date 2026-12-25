import { Database } from "bun:sqlite";
import { expect, it, spyOn } from "bun:test";
import { codexStoredLabels } from "./codex-session-labels.ts";

it("finds the names of threads in any letter case, and reads no row but theirs", () => {
  using db = new Database(":memory:");
  db.run("CREATE TABLE threads (id TEXT PRIMARY KEY, name TEXT, title TEXT, first_user_message TEXT)");
  for (let n = 0; n < 20; n++) db.run("INSERT INTO threads VALUES (?, ?, '', 'Build the shop')", [`01a2a8d5-${n}`, `Shop ${n}`]);
  using asked = spyOn(db, "query");
  const label = (n: number) => ({ name: `Shop ${n}`, legacyTitle: null, firstMessage: "Build the shop" });
  expect([...codexStoredLabels(db, ["01A2A8D5-7", "01a2a8d5-3", "none"], { title: 100, message: 100 })].sort()).toEqual([["01a2a8d5-3", label(3)], ["01a2a8d5-7", label(7)]]);
  const sql = asked.mock.calls.map(([text]) => String(text)).find((text) => text.includes("FROM threads"))!;
  const steps = db.query<{ detail: string }, string[]>(`EXPLAIN QUERY PLAN ${sql}`).all("a", "b", "c").map(({ detail }) => detail);
  expect(steps.filter((step) => / threads /.test(`${step} `) && !/ COVERING INDEX |\(id=\?\)/.test(step))).toEqual([]);
});
