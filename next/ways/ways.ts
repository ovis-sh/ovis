import { deepEqual, equal, ok } from "node:assert/strict";
import type { Locator, Page } from "playwright-core";
import type { Way } from "./run.ts";

/** The ways people use the client. Each stands for a promise somebody relies on; the faults they once met are in the names. */
export const WAYS: Record<string, { size?: { width: number; height: number }; walk(way: Way): Promise<void> }> = {
  "the list: what waits first, then every PC's workspaces": { async walk({ page, open }) {
    await open("/next/");
    await see(page.getByRole("link", { name: /첫 화면 문구/ }));
    await see(page.getByRole("link", { name: /--retry 옵션/ }));
    deepEqual(await page.locator(".waiting b").allTextContents(), ["결제 중복 막기", "내보내기 버튼"]);
    deepEqual(await page.locator(".workspace h3 span").allTextContents(), ["checkout-api", "cli-tools", "landing"]);
    await page.getByRole("button", { name: "Search" }).tap();
    await page.getByRole("searchbox").fill("landing");
    deepEqual(await page.locator(".workspace .title").allTextContents(), ["첫 화면 문구"]);
    await page.getByRole("searchbox").fill("");
    await page.getByRole("button", { name: "Search" }).tap();
    // nothing is folded that nobody folded, and what somebody did fold stays so
    await page.reload();
    await see(page.getByText("첫 화면 문구"));
    equal(await page.locator(".workspace .title").count(), 5);
    await page.getByRole("button", { name: "쓰래드리퍼" }).tap();
    deepEqual(await page.locator(".workspace .title").allTextContents(), ["--retry 옵션", "첫 화면 문구"]);
    await page.reload();
    await see(page.getByText("첫 화면 문구"));
    deepEqual(await page.locator(".workspace .title").allTextContents(), ["--retry 옵션", "첫 화면 문구"]);
    // what is looked for is found there too
    await page.getByRole("button", { name: "Search" }).tap();
    await page.getByRole("searchbox").fill("재시도");
    deepEqual(await page.locator(".workspace .title").allTextContents(), ["재시도 테스트"]);
    await page.getByRole("searchbox").fill("");
    await page.getByRole("button", { name: "Search" }).tap();
    // what was looked at waits no more
    await page.locator(".waiting").getByText("내보내기 버튼").tap();
    await see(page.getByRole("heading", { name: "내보내기 버튼" }));
    await page.getByRole("link", { name: /^Back/ }).tap();
    deepEqual(await page.locator(".waiting b").allTextContents(), ["결제 중복 막기"]);
  } },

  "what was read here is read on every device, also when its PC was away then": { async walk({ page, pc, open }) {
    const status = (): string => (pc.entities.get("pane:export") as { status: string }).status;
    await open("/next/pane/pay");
    await written(page);
    equal(status(), "done");
    pc.off = true;
    pc.cut();
    await open("/next/pane/export");
    await see(page.getByText("내보내기 버튼"));
    await Bun.sleep(500);
    pc.off = false;
    await until(() => status() === "idle");
    // a word that was lost is said again, though nothing else happens there
    pc.loseNext = 1;
    pc.change("export", { status: "done", since: Date.now() });
    await until(() => status() === "idle");
    equal(pc.loseNext, 0);
  } },

  "an agent that an error stopped comes before what is finished, and keeps its sign": { async walk({ page, pcs, open }) {
    const landing = pcs.get("hatch")!, sign = page.getByRole("img", { name: "Stopped on an error" });
    landing.change("copy", { status: "done", failed: true, since: Date.now(), said: "API Error: 529 Overloaded" });
    await open("/next/");
    await see(page.locator(".waiting").getByText("API Error: 529 Overloaded"));
    deepEqual(await page.locator(".waiting b").allTextContents(), ["결제 중복 막기", "첫 화면 문구", "내보내기 버튼"]);
    equal(await page.locator(".waiting li", { has: sign }).count(), 1);
    // looked at, it is back at its place and still not finished
    landing.change("copy", { status: "idle" });
    await until(async () => await page.locator(".waiting b").count() === 2);
    equal(await page.locator(".workspace li", { has: sign }).count(), 1);
  } },

  "a file: from its folder, edited, and nobody's change is lost when an agent wrote it meanwhile": { async walk({ page, pc, open }) {
    const path = "/home/me/shop/src/lib/idempotency.ts", text = pc.files.get(path)!;
    await open("/next/pane/pay");
    await page.getByRole("button", { name: "More" }).tap();
    await page.getByText("Files", { exact: true }).tap();
    await page.getByRole("button", { name: "src" }).tap();
    await page.getByRole("button", { name: "lib" }).tap();
    await page.getByRole("link", { name: "idempotency.ts" }).tap();
    await see(page.getByText("// Keep the first answer for 24 hours."));
    await page.getByRole("button", { name: "Edit" }).tap();
    const box = page.getByRole("textbox", { name: "idempotency.ts" });
    await box.fill(text.replace("24 hours", "48 hours"));
    // what was not saved is still there after the page was gone
    await written(page);
    await page.reload();
    equal(await box.inputValue(), text.replace("24 hours", "48 hours"));
    pc.files.set(path, text.replace("24 hours", "12 hours"));
    await page.getByRole("button", { name: "Save" }).tap();
    await see(page.getByRole("alertdialog").getByText(/48 hours/));
    await see(page.getByRole("alertdialog").getByText(/12 hours/));
    ok(pc.files.get(path)!.includes("12 hours"));
    await page.getByRole("button", { name: "Save mine over it" }).tap();
    await see(page.getByRole("button", { name: "Edit" }));
    equal(pc.files.get(path), text.replace("24 hours", "48 hours"));
    // the arrow goes where it was opened from, and then to the pane
    await page.getByRole("link", { name: "Back" }).tap();
    await see(page.getByRole("link", { name: "README.md" }));
    await page.getByRole("link", { name: "Back" }).tap();
    await see(page.getByRole("heading", { name: "결제 중복 막기" }));
  } },

  "what changed: each file with what Git says of it, and a link in a text on the PC opens its file": { async walk({ page, open }) {
    await open("/next/pane/pay/changes");
    await see(page.getByRole("heading", { name: /Changed files 3/ }));
    await page.getByRole("button", { name: /payments\.ts/ }).tap();
    await see(page.locator('[data-s="+"]').getByText("if (cached) return cached.response;"));
    await page.getByRole("link", { name: "Back" }).tap();
    await page.getByRole("button", { name: "More" }).tap();
    await page.getByText("Files", { exact: true }).tap();
    await page.getByRole("link", { name: "README.md" }).tap();
    await page.getByRole("link", { name: "처음 답" }).tap();
    await see(page.getByText("const KEEP_MS"));
  } },

  "boxes beside a pane on a PC: the next file takes the place of the last, never that of a pinned one, and all stand there after a reload": { size: { width: 1280, height: 800 }, async walk({ page, open }) {
    const boxes = page.locator("[data-box]"), names = () => page.locator("[data-box] h2 > span").allTextContents(), stand = (...wanted: string[]) => until(async () => String(await names()) === String(wanted));
    using served = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("<h1>Payments</h1><input aria-label=note>", { headers: { "content-type": "text/html" } }) });
    await open("/next/pane/pay");
    await page.getByRole("link", { name: "Files", exact: true }).click();
    await boxes.getByRole("link", { name: "README.md" }).click();
    await stand("README.md");
    ok(page.url().endsWith("/next/pane/pay"));
    await page.getByRole("button", { name: "Keep it here" }).click();
    await boxes.getByRole("link", { name: "처음 답" }).click();
    await stand("README.md", "idempotency.ts");
    // the next one takes the place of the one that is not pinned, and the arrow brings that back
    await page.locator("main > header").getByRole("link", { name: /^Changed files/ }).click();
    await stand("README.md", "Changed files 3");
    await boxes.nth(1).getByRole("button", { name: "Back" }).click();
    await stand("README.md", "idempotency.ts");
    // one that is being written in stays too
    await boxes.nth(1).getByRole("button", { name: "Edit" }).click();
    await page.locator("main > header").getByRole("link", { name: /^Changed files/ }).click();
    await stand("README.md", "idempotency.ts", "Changed files 3");
    await boxes.nth(2).getByRole("button", { name: "Close" }).click();
    // a page the PC serves, which is not loaded anew because another box closes
    await page.getByRole("button", { name: "More" }).first().click();
    await page.getByText("Web page").click();
    await page.getByRole("textbox", { name: "Address on this PC" }).fill(String(served.port));
    await page.keyboard.press("Enter");
    const frame = page.frameLocator("iframe");
    await frame.getByRole("textbox", { name: "note" }).fill("kept");
    await boxes.nth(1).getByRole("button", { name: "Close" }).click();
    equal(await frame.getByRole("textbox", { name: "note" }).inputValue(), "kept");
    await stand("README.md", `localhost:${served.port}`);
    await page.reload();
    await see(frame.getByRole("heading", { name: "Payments" }));
    await stand("README.md", `localhost:${served.port}`);
  } },

  "a PC that is off stays readable, with the time it was seen": { async walk({ page, pcs, open }) {
    await open("/next/");
    await see(page.getByText("--retry 옵션"));
    await see(page.getByText("첫 화면 문구"));
    await written(page);
    const lost: string[] = [];
    page.on("response", (answer) => { if (answer.url().includes("/next/assets/") && !answer.url().endsWith(".woff2") && !answer.ok()) lost.push(answer.url()); });
    for (const pc of pcs.values()) { pc.off = true; pc.cut(); }
    await page.reload();
    await see(page.getByText("--retry 옵션"));
    ok(await page.locator("header img:visible").evaluate((logo) => (logo as unknown as { decode(): Promise<void> }).decode().then(() => true, () => false)));
    await see(page.locator(".connections").getByText(/^No connection: 쓰래드리퍼, 맥미니, 호스트해치/));
    await see(page.locator(".pc h2", { hasText: "맥미니" }).getByText(/^Last seen/));
    // the parts that come after the first picture are here too; letters it never showed are not
    deepEqual(lost, []);
    pcs.get("")!.off = false;
    await see(page.locator(".connections").getByText(/^No connection: 맥미니, 호스트해치/));
  } },

  "a browser that lets the page store nothing shows the list all the same": { async walk({ page, open }) {
    await page.addInitScript(() => { for (const name of ["localStorage", "indexedDB"]) Object.defineProperty(globalThis, name, { get() { throw new DOMException("denied", "SecurityError"); } }); });
    await open("/next/");
    await page.getByRole("button", { name: "쓰래드리퍼" }).tap();
    deepEqual(await page.locator(".workspace .title").allTextContents(), ["--retry 옵션", "첫 화면 문구"]);
  } },

  "a cut says nothing while it is short, and never moves a row": { async walk({ page, pcs, open }) {
    await open("/next/");
    await see(page.getByText("첫 화면 문구"));
    const top = async (): Promise<number> => (await page.locator(".waiting a").first().boundingBox())!.y, before = await top();
    for (const pc of pcs.values()) pc.cut();
    await Bun.sleep(1_500);
    equal(await page.locator(".connections").textContent(), "");
    for (const pc of pcs.values()) { pc.off = true; pc.cut(); }
    await see(page.locator(".connections").getByText(/No connection/));
    equal(await top(), before);
  } },

  "a wide window has the list beside the chat": { size: { width: 1280, height: 420 }, async walk({ page, open }) {
    await open("/next/");
    await page.locator(".workspace").getByRole("link", { name: /재시도 테스트/ }).click();
    await see(page.getByRole("heading", { name: "재시도 테스트" }));
    await see(page.locator(".workspace a[aria-current=page]", { hasText: "재시도 테스트" }));
    // the line at the bottom leads to the one that waits
    await page.getByRole("link", { name: "1 needs you" }).click();
    await see(page.getByRole("heading", { name: "결제 중복 막기" }));
  } },

  "a PC that falls silent is told of though nothing closed": { async walk({ page, pcs, open }) {
    await open("/next/");
    await see(page.getByText("첫 화면 문구"));
    pcs.get("")!.hung = true;
    await page.locator(".connections").getByText(/No connection/).waitFor({ timeout: 15_000 });
  } },
};

const see = (what: Locator): Promise<void> => what.first().waitFor({ state: "visible" });

/** Until the device has kept the page itself, and what it shows. */
async function written(page: Page): Promise<void> {
  await until(() => page.evaluate<boolean>(`caches.open("ovis-next").then((all) => all.match("/next/")).then((kept) => kept !== undefined)`));
  await Bun.sleep(1_200);
}

async function until(done: () => boolean | Promise<boolean>): Promise<void> {
  for (let i = 0; i < 100; i++) { if (await done()) return; await Bun.sleep(50); }
  throw new Error(`Never came true: ${done.toString()}`);
}
