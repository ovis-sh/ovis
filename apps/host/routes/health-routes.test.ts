/** An Ovis is told from any other site by what it says to anybody, and by its page: no agent works in one in a browser of its person's (packages/browser/gate.ts). */
import { expect, it } from "bun:test";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { Window } from "happy-dom";
import { SAYS_OVIS, SHOWS_OVIS } from "../../../packages/browser/gate.ts";
import { withTestServer } from "../server-test-helpers.ts";

it("says that it is one to whoever comes, let in or not", async () => {
  for (const token of ["", "a-secret-of-its-own"]) await withTestServer({ token }, async (server) => {
    const at = `http://127.0.0.1:${server.port}`;
    // from this PC, and from another device
    for (const headers of [{}, { "x-forwarded-for": "100.64.0.9" }]) {
      const says = await runInNewContext(SAYS_OVIS, { fetch: (path: string, more: RequestInit) => fetch(new URL(path, at), { ...more, headers }), location: new URL(at), AbortSignal }) as unknown;
      expect([token, headers, says]).toEqual([token, headers, [at, true]]);
    }
  });
});

it("shows it in the head of each page that it may begin with", async () => {
  for (const page of ["index.html", "first.html"]) {
    const window = new Window({ url: "https://agents.example.org/pane/1" });
    window.document.write(await Bun.file(join(import.meta.dir, "../../web/client", page)).text());
    expect([page, await runInNewContext(SHOWS_OVIS, { document: window.document, location: window.location })]).toEqual([page, ["https://agents.example.org", true]]);
  }
});
