import { expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as first from "../../../../next/protocol/first.ts";
import { NAMES, newAddress } from "./newScreens.ts";

const shows = (address: string): string | null => newAddress(new URL(address, "https://pc.example"));

it("has the names the new screens have", () => { expect(first).toMatchObject(NAMES); });

it("knows the new screen of every link of today's that one can show", () => {
  expect([
    "/", "/index.html", "/?sidebar=shown", "/?machine=hatch&sidebar=shown",
    // an alert, a link that was copied, a bookmark from before links had a view
    "/?machine=local&ws=w1&pane=w1%3Ap2&view=chat", "/?machine=build%20box&ws=w1-shop&pane=w1%3Ap2&view=terminal", "/?pane=w1%3Ap2",
    "/?pane=w1%3Ap2&view=chat&file=notes%2Fa%20b.md",
  ].map(shows)).toEqual([
    "/next/", "/next/", "/next/", "/next/",
    "/next/pane/w1%3Ap2", "/next/pc/build%20box/pane/w1%3Ap2/terminal", "/next/pane/w1%3Ap2",
    "/next/pane/w1%3Ap2/file/notes%2Fa%20b.md",
  ]);
});

it("leaves to today's screens what only those have", () => {
  for (const address of ["/?settings=alerts", "/?pane=w1%3Ap2&settings=usage&section=plan-limits", "/?new=workspace&cwd=%2Fsrv", "/?read=%2Fa.md&machine=local", "/?pair=123456", "/?file=%2Fa.md", "/#auth=secret", "/?pane=w1%3Ap2#auth=secret", "/#offer=x", "/callback?code=1&state=2", "/?machine=shell-pc-0123456789abcdef0123456789abcdef&pane=w1%3Ap2", "/s/0123456789abcdef0123456789abcdef/"])
    expect([address, shows(address)]).toEqual([address, null]);
});

it("is one app on a home screen with them: either page names the same manifest, name and icons", () => {
  const app = (page: string): string[] => (readFileSync(join(import.meta.dir, "../../../..", page), "utf8").match(/<(?:link|meta)\b[^>]*(?:rel="(?:manifest|icon|apple-touch-icon)"|name="(?:apple-|mobile-web-app)[^"]*")[^>]*>/g) ?? []).sort();
  expect(app("next/client/index.html")).toEqual(app("apps/web/index.html"));
  expect(app("next/client/index.html")).toHaveLength(7);
});
