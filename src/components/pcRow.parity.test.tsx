import { expect, it } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { generateKeyPair } from "../../shared/relay-e2ee.ts";
import { deriveServerId } from "../../shared/relay-server-proof.ts";
import { myPcs } from "../lib/account/myPcs.ts";
import type { PcStatus } from "../lib/relay/pcStatus.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { AccountPcList } from "./AccountPcs.tsx";
import { ShellPcs } from "./ShellPcs.tsx";

it("a check that found no PC marks an unpaired account row off in both lists", () => {
  const { publicKey } = generateKeyPair();
  const server_id = deriveServerId(publicKey);
  const pcs = myPcs([{ server_id, label: "Desk", public_key: Buffer.from(publicKey).toString("hex"), relay: "wss://relay.example",
    last_seen_at: "2026-12-01T00:00:00Z", added_at: "2026-11-01", new_until: null, admitted_at: null }], [], { now: Date.parse("2026-12-01T00:01:00Z") });
  const status = new Map<string, PcStatus>([[server_id, { kind: "offline", reason: "pc" }]]);
  const languages = Object.getOwnPropertyDescriptor(navigator, "languages");
  Object.defineProperty(navigator, "languages", { configurable: true, value: ["en"] });
  try {
    const account = renderToStaticMarkup(<SettingsProvider><AccountPcList pcs={pcs} status={status} /></SettingsProvider>);
    const sidebar = renderToStaticMarkup(<SettingsProvider><ShellPcs pcs={[{ server_id, name: "Desk" }]} status={status} accountOff={new Set()} recheck={() => {}} /></SettingsProvider>);
    const code = (html: string) => /data-pc-state="([^"]+)"/.exec(html)?.[1];
    expect([code(account), code(sidebar)]).toEqual(["off", "off"]);
    expect(account).toContain('data-connection="offline"');
  } finally {
    if (languages) Object.defineProperty(navigator, "languages", languages);
    else Reflect.deleteProperty(navigator, "languages");
  }
});
