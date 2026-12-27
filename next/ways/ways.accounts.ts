import { deepEqual, equal, ok } from "node:assert/strict";
import type { Locator, Page } from "playwright-core";
import type { UsageAccount } from "../protocol/usage.ts";
import type { Pc } from "../protocol/v1.ts";
import type { ScriptedPc } from "./server.ts";
import { gone, see, until, type Ways } from "./ways.ts";

const DESKTOP = { size: { width: 1300, height: 900 }, device: { platform: "Linux x86_64", touch: 0 } } as const;
const account = (id: string, name: string, more: Partial<UsageAccount> = {}): UsageAccount => ({ id, key: `${id}:${name}`, account: `${name}@example.com`, plan: "max", problem: null, ...more });
const card = (page: Page): Locator => page.getByRole("dialog", { name: "Settings", exact: true }).locator("section").filter({ has: page.getByRole("heading", { name: "Accounts", exact: true }) });
/** A PC that shows what is left of these accounts. */
function has(pc: ScriptedPc, ...providers: UsageAccount[]): void {
  pc.gone("question:q1");
  pc.preferences = { showUsage: true };
  pc.put({ ...pc.entities.get("pc") as Pc, usage: true });
  pc.usage = { providers, removed: [] };
}
/** Everything the page has by now, and all that went out from it but for what is `meant` to have it. */
function told(page: Page, meant: string): () => Promise<string> {
  const said: string[] = [];
  page.on("request", (request) => { said.push(request.url()); if (!request.url().endsWith(meant)) said.push(request.postData() ?? ""); });
  page.on("console", (line) => { said.push(line.text()); });
  return async () => `${said.join("\n")}${await page.evaluate(() => JSON.stringify([localStorage, sessionStorage, document.cookie, location.href, history.state, document.documentElement.outerHTML]))}`;
}

export const ACCOUNT_WAYS: Ways = {
  "an account is taken off the list of the settings only once somebody said so, comes back, and is signed in to again": { ...DESKTOP, async walk({ page, pc, open }) {
    has(pc, account("claude", "work"), account("codex", "home", { problem: "expired" }), account("claude", "cliproxy:7", { account: "lent@example.com" }));
    await open("/next/settings/usage");
    const list = card(page), sure = page.getByRole("alertdialog", { name: "Remove Claude · work@example.com?" }), button = (name: string): Locator => list.getByRole("button", { name, exact: true });
    await see(list.getByText("Claude · max · Signed in", { exact: true }));
    await see(list.getByText("Claude · max · Hub · Signed in", { exact: true }));
    // what the hub lends is the hub's to end
    equal(await button("Remove Claude · lent@example.com").count(), 0);
    await button("Remove Claude · work@example.com").click();
    await sure.getByRole("button", { name: "Cancel" }).click();
    await gone(sure);
    deepEqual(pc.accountAsks, []);
    await button("Remove Claude · work@example.com").click();
    await sure.getByRole("button", { name: "Remove", exact: true }).click();
    await gone(sure);
    await see(list.getByText("Claude · Removed from Ovis", { exact: true }));
    await button("Restore Claude · work@example.com").click();
    await see(button("Remove Claude · work@example.com"));
    deepEqual(pc.accountAsks, ["DELETE claude:work", "POST claude:work"]);
    pc.usage = { providers: [], removed: [account("claude", "work")] };
    await button("Remove Claude · work@example.com").click();
    pc.usage = { providers: [account("codex", "home", { problem: "expired" })], removed: [] };
    await sure.getByRole("button", { name: "Remove", exact: true }).click();
    await see(list.getByRole("alert").getByText("This PC no longer lists that account."));
    await button("Sign in again to Codex · home@example.com").click();
    await see(page.getByRole("dialog", { name: "Sign in to Codex" }));
    await until(() => pc.signIns.length === 1);
    deepEqual(pc.signIns, ["codex codex:home true"]);
    pc.watch = true;
    await open("/next/settings/usage");
    await see(list.getByText("home@example.com"));
    equal(await list.getByRole("button").count(), 0);
  } },

  "another account is added in the settings to its end, one that is left is ended once, and the code stays nowhere": { ...DESKTOP, async walk({ page, pc, open }) {
    has(pc);
    const secret = "never-kept-9f3a#state", all = told(page, "/api/usage/login/code");
    await open("/next/settings/usage");
    const adds = page.getByRole("dialog", { name: "Add account" }), name = adds.getByRole("textbox", { name: "Account name", exact: true }), start = adds.getByRole("button", { name: "Start sign-in" }), begin = (): Promise<void> => card(page).getByRole("button", { name: "Add account" }).click();
    await begin();
    await adds.getByRole("radio", { name: "Codex" }).click();
    await name.fill("My work");
    await start.click();
    equal(await name.evaluate((one: HTMLInputElement) => one.validity.patternMismatch), true);
    deepEqual(pc.signIns, []);
    await name.fill("one");
    await start.click();
    const codex = page.getByRole("dialog", { name: "Sign in to Codex" });
    await see(codex.getByText("Waiting for Codex to show its sign-in page…"));
    await page.keyboard.press("Escape");
    await gone(codex);
    await until(() => pc.signIns.length === 2);
    await begin();
    await name.fill("work");
    await name.press("Enter");
    const dialog = page.getByRole("dialog", { name: "Sign in to Claude Code" }), code = dialog.getByRole("textbox", { name: "Paste the code the page shows" });
    pc.signIn = { ...pc.signIn, url: "https://claude.ai/oauth?code=1", wants_code: true };
    await code.fill(secret);
    await code.press("Enter");
    await until(() => pc.signIns.length === 4);
    pc.usage = { providers: [account("claude", "work")] };
    pc.signIn = { ...pc.signIn, wants_code: false, ended: true, succeeded: true, account: "work@example.com" };
    await see(dialog.getByText("Signed in as work@example.com."));
    await dialog.getByRole("button", { name: "Done" }).click();
    await see(card(page).getByText("work@example.com"));
    deepEqual(pc.signIns, ["codex one true", "/cancel one", "claude work true", `/code one ${secret}`]);
    ok(!(await all()).includes("never-kept"));
  } },

  "a hub is connected with its key, changed without it and removed, and the key stays nowhere on the page": { ...DESKTOP, async walk({ page, pc, open }) {
    has(pc);
    const secret = "never-kept-51c7", all = told(page, "/api/cliproxy"), list = card(page), form = page.getByRole("dialog", { name: "Connect a hub" }), url = form.getByRole("textbox", { name: "Hub URL" }), key = form.getByLabel("Management key", { exact: true }), go = form.getByRole("button", { name: "Connect" });
    await open("/next/settings/usage");
    await list.getByRole("button", { name: "Hub: Connect" }).click();
    pc.hubProblem = "The hub refused the key.";
    await url.fill("http://hub.local:8317");
    await key.fill(secret);
    await go.click();
    await see(form.getByRole("alert").getByText("The hub refused the key."));
    equal(await key.inputValue(), "");
    pc.hubProblem = null;
    pc.usage = { providers: [account("claude", "cliproxy:7", { account: "lent@example.com" })] };
    // it was saved with that key
    await go.click();
    await gone(form);
    await see(list.getByText("http://hub.local:8317 · Connected"));
    await see(list.getByText("lent@example.com"));
    await list.getByRole("button", { name: "Hub: Edit" }).click();
    await url.fill("http://other.local:8317");
    await go.click();
    await see(form.getByRole("alert").getByText("Invalid Hub request"));
    await page.keyboard.press("Escape");
    await gone(form);
    await list.getByRole("button", { name: "Remove hub" }).click();
    await page.getByRole("alertdialog", { name: "Remove hub?" }).getByRole("button", { name: "Remove", exact: true }).click();
    await see(list.getByRole("button", { name: "Hub: Connect" }));
    deepEqual(pc.hubAsks, ["PUT http://hub.local:8317 key", "PUT http://hub.local:8317", "PUT http://other.local:8317", "DELETE"]);
    ok(!(await all()).includes("never-kept"));
  } },
};
