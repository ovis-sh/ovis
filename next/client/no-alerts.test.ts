import { expect, it } from "bun:test";

// it belongs to a browser: what it reads of one while it loads. Here another page looks after the alerts, as in the apps
Object.assign(globalThis, { matchMedia: globalThis.matchMedia ?? (() => ({ matches: false })), addEventListener: globalThis.addEventListener ?? (() => {}), window: globalThis, ovisWay: { home: "/#", served: false } });
Object.defineProperty(navigator, "language", { value: "en", configurable: true });
const { whyNone } = await import("./no-alerts.ts");

it("does not blame the browser where another page looks after the alerts and could not get an address for them", () => {
  expect(whyNone()).toMatch(/^This device gets no alerts: its push subscription could not be made\./);
});
