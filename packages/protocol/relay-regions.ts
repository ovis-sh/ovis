export const GLOBAL_RELAY = "wss://relay.ovis.sh";

export const SEOUL_RELAY = "wss://relay-ap.ovis.sh";

export const REGIONAL_RELAYS: readonly string[] = [SEOUL_RELAY];

export function relayFallback(relay: string, regional: readonly string[] = REGIONAL_RELAYS): string | null {
  return regional.includes(relay) ? GLOBAL_RELAY : null;
}

export const GLOBAL_APP = "https://app.ovis.sh";
