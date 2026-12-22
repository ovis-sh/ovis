/**
 * More windows of one browser than a PC keeps sessions for one device (docs/relay.md, "Admission"): a real relay service and
 * relay, and each window's own transport. With no document here, every window counts as on screen.
 */
import { afterEach, expect, it } from "bun:test";
import { cleanUp, fastClock, setUp, until } from "./page-and-pc.test-helpers.ts";

afterEach(cleanUp);

const PLACES = 4;

it.each([5, 6])("%i windows on screen: four stay connected, and each of the others says so and waits for a press", async (count) => {
  const f = setUp();
  const pc = await f.startPc();
  const { code: _code, ...saved } = await pc.offer();
  (await f.openPage(await pc.offer())).close();
  const windows: { readonly page: Awaited<ReturnType<typeof f.openPage>>; losses: number }[] = [];
  const waiting = () => windows.filter(({ page }) => page.unreached === "places");
  const settled = (): boolean => waiting().length === count - PLACES && windows.every(({ page }) => page.route !== undefined || page.unreached === "places");
  for (let index = 0; index < count; index++) {
    const page = await f.openPage(saved, fastClock);
    const window = { page, losses: 0 };
    windows.push(window);
    let up = true;
    page.onRouteChange(() => {
      const now = page.route !== undefined;
      if (up && !now) window.losses++;
      // as the app's event socket does, a window uses its session as soon as it has it
      if (!up && now) void page.fetch("/api/health").catch(() => undefined);
      up = now;
    });
  }
  expect(await until(settled, 20_000)).not.toBeNull();
  expect(windows.every(({ losses }) => losses <= 2)).toBe(true);
  for (const { page } of windows) if (page.route !== undefined) expect((await page.fetch("/api/health")).status).toBe(200);

  const pressed = waiting()[0]!;
  pressed.page.reconnectNow();
  expect(await until(() => pressed.page.route !== undefined && settled(), 20_000)).not.toBeNull();
  expect((await pressed.page.fetch("/api/health")).status).toBe(200);
}, 60_000);
