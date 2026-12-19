import { expect, it } from "bun:test";
import { act, createElement, useEffect } from "react";
import { openPage } from "../page.fixture.ts";
import { useRosterState } from "../useMachineRoster.ts";
import { memoryAccountStore, newKey } from "../../../../../packages/account/store.ts";
import { SignedOutError } from "../../../../../packages/account/service-wire.ts";
import type { Machine } from "../../../../../packages/protocol/machines.ts";
import { machinePath } from "../../../../../packages/protocol/machines.ts";
import { nativeTransport, usesRelay } from "../transport.ts";
import { installOtherPcs, OtherPcs, otherPcId, routedTransport } from "../relay/otherPcs.ts";
import { pagePcDeps } from "../relay/pagePcDeps.ts";
import { browserCandidates, browserPcOpen, migrateLegacyRelayPcs, resetLegacyRelayMigration } from "./browserPcs.ts";
import { MemoryDeviceStore } from "../relay/device.fixture.ts";
import { toBase64Url } from "../../../../../packages/crypto/base64url.ts";
import { exportPublicKey, generateKeyPair } from "../../../../../packages/mux/relay-e2ee.ts";
import { deriveServerId } from "../../../../../packages/crypto/relay-server-proof.ts";
import type { MyPc } from "./myPcs.ts";

const id = "d".repeat(32);
const peer: MyPc = { server_id: id, name: "Desk", offline: false, outdated: false, last_seen_at: null,
  added_at: null, listed: true, joined: true, paired: false, linked: false, accountOpen: true,
  join: { relay: "wss://relay.ovis.sh", server_public_key: "verified-key" } };
const candidates = (listed: Machine[]) => browserCandidates([peer], listed, "own", "acct", "signin", []);

it("projects one device tree for a verified peer, even if the server has an old watch link", () => {
  const saved: Machine = { id: "old", kind: "relay", relay: { server_id: id, relay: peer.join!.relay },
    name: peer.name, enabled: true, state: "connected", error: null, snapshot: null };
  expect(candidates([saved])).toEqual([]);
  expect(candidates([{ ...saved, view_only: true }, { ...saved, id: otherPcId(id) }])).toEqual(candidates([]));
  expect(candidates([])).toHaveLength(1);
  expect(browserCandidates([peer, peer], [], "own", "acct", "signin", [])).toHaveLength(1);
  expect(browserCandidates([peer], [], id, "acct", "signin", [])).toEqual([]);
  const { joined: _joined, ...pending } = peer;
  const { accountOpen: _accountOpen, ...unverified } = peer;
  expect(browserCandidates([pending, unverified], [], "own", "acct", "signin", [])).toEqual([]);
  expect(browserCandidates([peer], [], "own", "acct", "signin", [{ server_id: id, why: "here", account: "acct", at: 1 }])).toEqual([]);
});

it("a different sign-in even on the same account cannot open an old browser row", async () => {
  const store = memoryAccountStore();
  await store.set("session", { account: "acct", sign_in_id: "next", service: "https://account.test", provider: "github",
    access_token: "fixture", refresh_token: "fixture", expires_at: 1e12 });
  await store.set("signin_key", { account: "acct", sign_in_id: "next", key: await newKey(), no: 1 });
  let calls = 0;
  const open = browserPcOpen(store, async () => { calls++; throw new Error("unexpected open"); });
  await expect(open(id, new AbortController().signal, () => {}, candidates([])[0]!)).rejects.toBeInstanceOf(SignedOutError);
  expect(calls).toBe(0);
});

it("a browser tree without an open carrier never sends a peer request to its host", async () => {
  const transport = routedTransport(nativeTransport, { transportOf: () => undefined });
  const path = machinePath(otherPcId(id), "session");
  expect(usesRelay(path, transport)).toBe(true);
  expect(usesRelay(machinePath("local", "session"), transport)).toBe(false);
  expect(usesRelay(machinePath("saved", "session"), transport)).toBe(false);
  await expect(transport.fetch(path)).rejects.toThrow("Relay carrier is disconnected");
});

it.each(["drive", "watch"] as const)("shows the browser's %s tree once and restores the saved watch row on sign-out", async role => {
  const page = openPage();
  const saved: Machine = { id: "saved", kind: "relay", relay: { server_id: id, relay: peer.join!.relay },
    name: peer.name, enabled: true, state: "connected", error: null, view_only: true, snapshot: null };
  let failed!: (error: Error) => void;
  const others = new OtherPcs({
    ...pagePcDeps(),
    open: async (_id, _signal, onFatal) => {
      failed = onFatal;
      return { ...nativeTransport, kind: "relay", route: "relay", role, close: () => {}, fetch: async () => Response.json({}) };
    },
    events: (_id, _transport, events) => {
      events.live(true);
      events.machines([{ id: "local", kind: "local", name: peer.name, enabled: true, state: "connected", snapshot: null, error: null }]);
      return () => {};
    },
  });
  installOtherPcs(others);
  function Roster() {
    const { machines, setMachines } = useRosterState();
    // A second registration following the watch link makes a move to the bottom visible.
    useEffect(() => setMachines([saved, { kind: "ssh", id: "other", name: "Other", enabled: true, state: "connected", error: null, snapshot: null }]), []);
    return machines.map(machine => machine.id + (machine.view_only ? " watch" : " drive")).join(",");
  }
  try {
    await page.render(createElement(Roster));
    expect(page.container.textContent).toBe("saved watch,other drive");
    await act(async () => {
      others.setCandidates(candidates([saved]));
      others.setFolded(otherPcId(id), false);
    });
    expect(page.container.textContent).toBe(`${otherPcId(id)} ${role},other drive`);
    await act(async () => { failed(new Error("browser session ended")); });
    expect(others.failure(id)).toBeDefined();
    expect(page.container.textContent).toBe("saved watch,other drive");
    expect(others.folded(otherPcId(id))).toBe(false);
    await act(async () => { others.retry(id); });
    expect(page.container.textContent).toBe(`${otherPcId(id)} ${role},other drive`);
    await act(async () => { others.setCandidates([]); });
    expect(page.container.textContent).toBe("saved watch,other drive");
    expect(saved.view_only).toBe(true);
  } finally {
    installOtherPcs(null);
    await page.close();
  }
});

it("migrates legacy host relay PCs into the browser device store and opens them without an account", async () => {
  resetLegacyRelayMigration();
  const serverKeys = generateKeyPair();
  const serverPublicKey = exportPublicKey(serverKeys.publicKey);
  const serverId = deriveServerId(serverKeys.publicKey);
  const deviceKey = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const pkcs8 = toBase64Url(new Uint8Array(await crypto.subtle.exportKey("pkcs8", deviceKey.privateKey)));
  const spki = toBase64Url(new Uint8Array(await crypto.subtle.exportKey("spki", deviceKey.publicKey)));

  const store = new MemoryDeviceStore();
  const deleted: string[] = [];
  const fetcher = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = input instanceof Request ? input.url : input instanceof URL ? input.href : input;
    if (url === "/api/machines/legacy-relay" && (init?.method ?? "GET") === "GET") {
      return Response.json({
        pcs: [{
          id: "legacy-1",
          name: "Accountless Lab",
          server_id: serverId,
          server_public_key: serverPublicKey,
          relay: "wss://relay.ovis.sh",
          device_id: "0123456789abcdef",
          label: "Ovis on desktop",
          public_spki: spki,
          private_pkcs8: pkcs8,
          direct: ["ws://192.168.1.50:7319"],
        }],
      });
    }
    if (url === "/api/machines/legacy-relay/legacy-1" && init?.method === "DELETE") {
      expect(new Headers(init.headers).get("x-herdr-machine")).toBe("1");
      expect(new Headers(init.headers).get("x-herdr-update")).toBe("1");
      deleted.push(url);
      return Response.json({ removed: true, remaining: 0 });
    }
    return new Response(null, { status: 404 });
  };

  expect(await migrateLegacyRelayPcs(store, fetcher as never)).toBe(1);
  expect(deleted).toEqual(["/api/machines/legacy-relay/legacy-1"]);
  const migrated = await store.get(serverId);
  expect(migrated).toBeDefined();
  expect(migrated?.device_id).toBe("0123456789abcdef");
  expect(migrated?.public_spki).toBe(spki);
  expect(migrated?.private_key.extractable).toBe(false);

  // Accountless browser exposes the migrated PC and opens it using its saved pairing without any account sign-in.
  const list = browserCandidates([], [], "own-pc", "", "", [], await store.list());
  expect(list).toEqual([{
    server_id: serverId,
    name: "Accountless Lab",
    relay: "wss://relay.ovis.sh",
    saved: { serverPublicKey, direct: ["ws://192.168.1.50:7319"] },
  }]);

  const openedOffers: string[] = [];
  const open = browserPcOpen(memoryAccountStore(), async (offer, options) => {
    openedOffers.push(offer.server_id);
    expect(options?.accountOpensAll).toBeUndefined();
    expect(await options?.store?.get(serverId)).toBe(migrated);
    return { ...nativeTransport, kind: "relay", route: "relay", close: () => {} } as never;
  }, store);
  await open(serverId, new AbortController().signal, () => {}, list[0]!);
  expect(openedOffers).toEqual([serverId]);
});

it("preserves conflicting legacy credentials on disk and retries failed cleanup without data loss", async () => {
  resetLegacyRelayMigration();
  const serverKeys = generateKeyPair();
  const serverPublicKey = exportPublicKey(serverKeys.publicKey);
  const serverId = deriveServerId(serverKeys.publicKey);
  const existingKey = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
  const existingSpki = toBase64Url(new Uint8Array(await crypto.subtle.exportKey("spki", existingKey.publicKey)));
  const legacyKey = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const legacyPkcs8 = toBase64Url(new Uint8Array(await crypto.subtle.exportKey("pkcs8", legacyKey.privateKey)));
  const legacySpki = toBase64Url(new Uint8Array(await crypto.subtle.exportKey("spki", legacyKey.publicKey)));

  // Conflicting existing row in IndexedDB: must neither overwrite it nor DELETE the legacy file from disk.
  const conflictingStore = new MemoryDeviceStore();
  await conflictingStore.update(serverId, () => ({
    server_id: serverId, server_public_key: serverPublicKey, relay: "wss://relay.ovis.sh", name: "Existing",
    device_id: "different-row", label: "Browser", private_key: existingKey.privateKey, public_spki: existingSpki,
  }));
  const deletes: string[] = [];
  const legacyPayload = {
    pcs: [{
      id: "legacy-conflict", name: "Legacy", server_id: serverId, server_public_key: serverPublicKey,
      relay: "wss://relay.ovis.sh", device_id: "legacy-row", label: "Host", public_spki: legacySpki, private_pkcs8: legacyPkcs8,
    }],
  };
  let deleteStatus = 200;
  const fetcher = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = input instanceof Request ? input.url : input instanceof URL ? input.href : input;
    if (url === "/api/machines/legacy-relay") return Response.json(legacyPayload);
    if (init?.method === "DELETE") { deletes.push(url); return new Response(null, { status: deleteStatus }); }
    return new Response(null, { status: 404 });
  };
  expect(await migrateLegacyRelayPcs(conflictingStore, fetcher as never)).toBe(0);
  expect(deletes).toEqual([]);
  expect((await conflictingStore.get(serverId))?.device_id).toBe("different-row");

  // Failed DELETE on fresh import leaves retry possible, and retry cleans up the identical committed credential.
  const freshStore = new MemoryDeviceStore();
  deleteStatus = 500;
  expect(await migrateLegacyRelayPcs(freshStore, fetcher as never)).toBe(0);
  expect((await freshStore.get(serverId))?.device_id).toBe("legacy-row");
  expect(deletes).toEqual(["/api/machines/legacy-relay/legacy-conflict"]);
  deleteStatus = 200;
  expect(await migrateLegacyRelayPcs(freshStore, fetcher as never)).toBe(1);
  expect(deletes).toEqual(["/api/machines/legacy-relay/legacy-conflict", "/api/machines/legacy-relay/legacy-conflict"]);
});

it("retains failed browser-saved PCs in OtherPcs rows so retry and Settings removal remain available", async () => {
  const serverKeys = generateKeyPair();
  const serverPublicKey = exportPublicKey(serverKeys.publicKey);
  const serverId = deriveServerId(serverKeys.publicKey);
  const deviceKey = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
  const spki = toBase64Url(new Uint8Array(await crypto.subtle.exportKey("spki", deviceKey.publicKey)));
  const savedCandidates = browserCandidates([], [], "own-pc", "", "", [], [{
    server_id: serverId, server_public_key: serverPublicKey, relay: "wss://relay.ovis.sh", name: "Offline Lab",
    device_id: "0123456789abcdef", label: "Desktop", private_key: deviceKey.privateKey, public_spki: spki,
  }]);
  let failed!: (error: Error) => void;
  const others = new OtherPcs({
    open: async (_id, _signal, onFatal) => {
      failed = onFatal;
      return { ...nativeTransport, kind: "relay", route: "relay", role: "drive", close: () => {}, fetch: async () => Response.json({}) };
    },
    events: (_id, _transport, events) => {
      events.live(true);
      events.machines([{ id: "local", kind: "local", name: "Offline Lab", enabled: true, state: "connected", snapshot: null, error: null }]);
      return () => {};
    },
    hidden: () => false,
    onVisibility: () => () => {},
    setTimeout: () => () => {},
    storage: null,
    foldKey: (id) => id,
  });
  others.setCandidates(savedCandidates);
  others.setFolded(otherPcId(serverId), false);
  for (let i = 0; i < 20 && others.rows().every((row) => row.state !== "connected"); i++) await Promise.resolve();
  failed(new Error("revoked"));
  expect(others.failure(serverId)).toBeDefined();
  expect(others.rows().map((row) => row.id)).toContain(otherPcId(serverId));
});
