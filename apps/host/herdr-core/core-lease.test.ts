import { afterEach, expect, it } from "bun:test";
import { HcConnection, HcError } from "../../../packages/hc/connection.ts";
import { FakeHcCore } from "../../../packages/hc/core.fake.ts";
import { type CoreLease, CoreLeaseRefusal, LEASE_MS, parseHolder, SERVER_DOC, takeCoreLease } from "./core-lease.ts";

const SOCKET = "/run/hc.sock";
const opened: { close: () => void }[] = [];
const held: CoreLease[] = [];
afterEach(async () => {
  for (const lease of held.splice(0)) await lease.release();
  for (const line of opened.splice(0)) line.close();
});

function line(core: FakeHcCore): HcConnection {
  const hc = new HcConnection(() => core.transport());
  opened.push(hc);
  return hc;
}

async function take(core: FakeHcCore, state: string, clock: () => number = Date.now): Promise<CoreLease> {
  const lease = await takeCoreLease(line(core), { pid: 100, state, desktop: false }, SOCKET, clock);
  if (lease === null) throw new Error("no lease on a core that keeps documents");
  held.push(lease);
  return lease;
}

const refusal = (pending: Promise<unknown>) => pending.then(() => null, (error: unknown) => error instanceof CoreLeaseRefusal ? error.message : Promise.reject(error));

it("refuses a server on another state folder while one holds the core, naming it and where it opens", async () => {
  const core = new FakeHcCore();
  const first = await take(core, "/state/a");
  await first.listening("http://127.0.0.1:7420");
  const said = await refusal(take(core, "/state/b"));
  expect(said).toContain("Another Ovis serves this herdr-core (/run/hc.sock): an Ovis server (pid 100, state folder /state/a)");
  expect(said).toContain("open it at http://127.0.0.1:7420");
  expect(parseHolder(core.docs.get(SERVER_DOC)?.value)).toMatchObject({ state: "/state/a", url: "http://127.0.0.1:7420" });
});

it("lets a server on the holder's own state folder take the core at once", async () => {
  const core = new FakeHcCore();
  await take(core, "/state/a");
  await take(core, "/state/a");
  expect(parseHolder(core.docs.get(SERVER_DOC)?.value)?.state).toBe("/state/a");
});

it("lets another server take the core once the holder's last write is a lease old, and not a moment before", async () => {
  const core = new FakeHcCore();
  let now = 1_000_000;
  await take(core, "/state/a", () => now);
  now += LEASE_MS - 1;
  expect(await refusal(take(core, "/state/b", () => now))).not.toBeNull();
  now += 1;
  await take(core, "/state/b", () => now);
  expect(parseHolder(core.docs.get(SERVER_DOC)?.value)?.state).toBe("/state/b");
});

it("frees the core at its release: the next server starts at once", async () => {
  const core = new FakeHcCore();
  const first = await take(core, "/state/a");
  await first.release();
  expect(core.docs.get(SERVER_DOC)?.value).toBeNull();
  await take(core, "/state/b");
});

it("gives the core to one of two servers that take it at the same time", async () => {
  const core = new FakeHcCore();
  const both = await Promise.allSettled([take(core, "/state/a"), take(core, "/state/b")]);
  expect(both.map((result) => result.status).sort()).toEqual(["fulfilled", "rejected"]);
  const lost = both.find((result) => result.status === "rejected");
  expect(lost?.status === "rejected" && lost.reason).toBeInstanceOf(CoreLeaseRefusal);
});

it("reads the core again when another writer came first between its read and its write", async () => {
  const core = new FakeHcCore();
  core.conflictNext(1);
  await take(core, "/state/a");
  expect(parseHolder(core.docs.get(SERVER_DOC)?.value)?.state).toBe("/state/a");
});

it("tells a holder whose lease ran out that another server took the core, and its release leaves that one's record", async () => {
  const core = new FakeHcCore();
  let now = 1_000_000;
  const first = await take(core, "/state/a", () => now);
  now += LEASE_MS;
  await take(core, "/state/b", () => now);
  await first.listening("http://127.0.0.1:7420");
  expect(await first.lost).toContain("another Ovis serves this herdr-core: an Ovis server (pid 100, state folder /state/b)");
  await first.release();
  expect(parseHolder(core.docs.get(SERVER_DOC)?.value)?.state).toBe("/state/b");
});

it("starts on a core that does not answer yet, and is told at its first beat that reaches it that another server holds it", async () => {
  const core = new FakeHcCore();
  await take(core, "/state/a");
  let up = false;
  const hc = new HcConnection(() => {
    if (!up) throw new HcError("closed", "no core yet");
    return core.transport();
  });
  opened.push(hc);
  const late = await takeCoreLease(hc, { pid: 200, state: "/state/b", desktop: false }, SOCKET);
  if (late === null) throw new Error("no lease on a core that keeps documents");
  held.push(late);
  up = true;
  await late.listening("http://127.0.0.1:7421");
  expect(await late.lost).toContain("another Ovis serves this herdr-core: an Ovis server (pid 100, state folder /state/a)");
  expect(parseHolder(core.docs.get(SERVER_DOC)?.value)?.state).toBe("/state/a");
});

it("takes no lease on a core that keeps no documents", async () => {
  const core = new FakeHcCore({ methods: ["terminal.list", "doc.get", "machine.list"] });
  expect(await takeCoreLease(line(core), { pid: 100, state: "/state/a", desktop: false }, SOCKET)).toBeNull();
});
