import { expect, it } from "bun:test";
import { GLOBAL_APP, GLOBAL_RELAY, REGIONAL_RELAYS, relayFallback, SEOUL_RELAY } from "./relay-regions.ts";

it("falls back from regional relays to the global relay and leaves others alone", () => {
  expect(GLOBAL_APP).toBe("https://app.ovis.sh");
  expect(REGIONAL_RELAYS).toEqual([SEOUL_RELAY]);
  expect(relayFallback(SEOUL_RELAY)).toBe(GLOBAL_RELAY);
  expect(relayFallback(GLOBAL_RELAY)).toBeNull();
  expect(relayFallback("wss://relay.example")).toBeNull();
});
