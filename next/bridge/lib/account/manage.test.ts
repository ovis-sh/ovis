import { beforeEach, expect, it } from "bun:test";
import { FakeAccountService } from "../../../../packages/mux/account-service-fake.ts";
import { exportPublicKey, generateKeyPair } from "../../../../packages/mux/relay-e2ee.ts";
import { deriveServerId } from "../../../../packages/crypto/relay-server-proof.ts";
import { AccountService } from "../../../../packages/account/service.ts";
import { type AccountSession, type AccountStore, memoryAccountStore, memoryLock, newKey, type SignInKey } from "../../../../packages/account/store.ts";
import { addPc, blockAccountDevice, signsHere } from "./manage.ts";

const ACCOUNT = "acct_owner", ORIGIN = "https://account.ovis.sh", MINUTE = 60_000;
const { publicKey } = generateKeyPair(), PC = deriveServerId(publicKey);
let now: number, fake: FakeAccountService, store: AccountStore, service: AccountService, session: AccountSession;

/** Signs in, on this device itself or with a code, and registers a key as an app does. */
async function signIn(device = false): Promise<SignInKey & { no: number }> {
  session = { service: ORIGIN, account: ACCOUNT, provider: "github", access_token: fake.issueToken(ACCOUNT, { device, provider: "github" }), refresh_token: `r${now}`, expires_at: now + 60 * MINUTE, sign_in_id: "b".repeat(32), signed_in_at: now };
  await store.set("session", session);
  const key = await newKey(), no = device ? 0 : fake.registerSessionKey(session.access_token, key.public_spki, "Laptop"), kept = { account: ACCOUNT, sign_in_id: session.sign_in_id!, key, no };
  await store.set("signin_key", kept);
  return kept;
}
beforeEach(async () => {
  now = Date.now();
  fake = new FakeAccountService(() => now);
  Object.assign(fake, { opensAll: true, deviceRemoval: true, olderDeviceRemoval: true });
  store = memoryAccountStore();
  service = new AccountService({ store, fetch: fake.fetch, lock: memoryLock(), now: () => now });
});

/** The PC of this page: what it was asked, and what its relay says. */
function pc(relay: object = {}, press = 200) {
  const asked: string[] = [];
  return { asked, ask: async (path: string, body?: object): Promise<Response> => {
    asked.push(body && Object.keys(body).length > 0 ? `${path} ${JSON.stringify(body)}` : path);
    if (path === "/api/relay") return Response.json({ phase: "online", server_id: PC, public_key: exportPublicKey(publicKey), relay: "wss://relay.ovis.sh", name: "attic", ...relay });
    if (path === "/api/account/pc-proof") return Response.json({}, { status: 404 });
    return Response.json({}, { status: path === "/api/account/one-press" ? press : 200 });
  } };
}
const mine = (): AccountService => service.forSignIn(session);

it("brings the PC into the account of whoever is signed in, and has it told which one before it is admitted", async () => {
  await signIn();
  const { ask, asked } = pc();
  expect(await addPc(mine(), session, "linux", ask)).toBe("done");
  expect(fake.pcs(ACCOUNT)).toMatchObject([{ server_id: PC, label: "attic" }]);
  expect(asked.slice(-2)).toEqual([`/api/account/relay-account {"account":"${ACCOUNT}","provider":"github"}`, `/api/account/one-press {"account":"${ACCOUNT}"}`]);
});

it("waits for another device where the sign-in was made with a code, and presses nothing itself", async () => {
  await signIn(true);
  const { ask, asked } = pc();
  expect(await addPc(mine(), session, "linux", ask)).toBe("waits");
  expect(asked.some((one) => one.startsWith("/api/account/one-press"))).toBe(false);
  expect((await mine().listUnconfirmedPcs()).map(({ server_id }) => server_id)).toEqual([PC]);
});

it("lists nothing while the relay is off, or where this is not the PC's own window", async () => {
  await signIn();
  expect(await addPc(mine(), session, null, pc({ phase: "off" }).ask)).toBe("relay_off");
  expect(await addPc(mine(), session, null, pc({ server_id: undefined, public_key: undefined }).ask)).toBe("refused");
  expect(fake.pcs(ACCOUNT)).toEqual([]);
});

it("says that the PC did not join where it says so itself", async () => {
  await signIn();
  expect(await addPc(mine(), session, null, pc({}, 409).ask)).toBe("refused");
});

it("tells two PCs of one name apart", async () => {
  await signIn();
  const other = generateKeyPair().publicKey;
  await mine().putPc(deriveServerId(other), { label: "Attic", public_key: Buffer.from(other).toString("hex"), relay: "wss://relay.ovis.sh" });
  await addPc(mine(), session, null, pc().ask);
  const names = fake.pcs(ACCOUNT).map(({ label }) => label.toLowerCase());
  expect(new Set(names).size).toBe(2);
});

it("removes another device by this sign-in's own key, and once more without a fault", async () => {
  const key = await signIn(), lost = (await newKey()).public_spki, no = fake.registerDevice(ACCOUNT, lost, "Lost phone");
  await blockAccountDevice(mine(), ACCOUNT, { key: lost, no }, key);
  const left = (await mine().registeredDevices())!.rows;
  expect(left.map(({ label }) => label)).toEqual(["Laptop"]);
  await blockAccountDevice(mine(), ACCOUNT, { key: lost, no }, key);
});

it("signs only with a confirmed key of this very sign-in that the account's list has as this device", async () => {
  const key = await signIn(), { rows } = (await mine().registeredDevices())!;
  expect(signsHere(key, session, rows)).toBe(true);
  expect(signsHere(undefined, session, rows)).toBe(false);
  expect(signsHere({ ...key, no: null }, session, rows)).toBe(false);
  expect(signsHere(key, { ...session, sign_in_id: "c".repeat(32) }, rows)).toBe(false);
  expect(signsHere(key, { ...session, account: "acct_other" }, rows)).toBe(false);
  expect(signsHere(key, session, rows.map((row) => ({ ...row, current: false })))).toBe(false);
});
