import { afterEach, beforeEach, expect, test } from "bun:test";
import { openPage, type Page } from "./page.fixture.ts";
import { keepScripts, scriptsKept } from "./pageScripts.ts";

const KEY = "ovis:page-scripts";
let page: Page;
beforeEach(() => { page = openPage("http://localhost/"); });
afterEach(async () => { await page.close(); });

test("remembers a file of one PC, and forgets it when asked", () => {
  keepScripts("local", "/w/a.html", true);
  expect([scriptsKept("local", "/w/a.html"), scriptsKept("nuc", "/w/a.html"), scriptsKept("local", "/w/b.html")]).toEqual([true, false, false]);
  keepScripts("nuc", "/w/a.html", false);
  expect(scriptsKept("local", "/w/a.html")).toBe(true);
  keepScripts("local", "/w/a.html", false);
  expect(scriptsKept("local", "/w/a.html")).toBe(false);
});

test("keeps the last hundred files asked for, one asked for again among them", () => {
  for (let n = 0; n < 100; n++) keepScripts("local", `/w/${n}.html`, true);
  keepScripts("local", "/w/0.html", true);
  keepScripts("local", "/w/new.html", true);
  expect([scriptsKept("local", "/w/0.html"), scriptsKept("local", "/w/1.html"), scriptsKept("local", "/w/2.html")]).toEqual([true, false, true]);
});

test.each(['{"v":2,"files":[]}', "[1]", "not json"])("runs nothing for a record it does not read (%s), and does not write over it", (record) => {
  page.window.localStorage.setItem(KEY, record);
  expect(scriptsKept("local", "/w/a.html")).toBe(false);
  keepScripts("local", "/w/a.html", true);
  expect(page.window.localStorage.getItem(KEY)).toBe(record);
});
