import { expect, it } from "bun:test";

import { ownerGone, readProcessBirth, recordedBirthMatch, type ProcessBirth } from "./process-owner.ts";

// A Windows birth an older version recorded through CIM can be an hour off the handle's time for a process started in the
// hour repeated as daylight saving time ends: the live owner it names must keep its lock, never be reclaimed (#6534).
// The legacy reading is handed in, so the case runs on every platform.
it("keeps a live owner whose recorded birth only the legacy reading matches, and proves nothing when that reading fails", () => {
  const live = readProcessBirth(process.pid);
  if (live.state !== "identified") throw new Error(`no birth for this process: ${live.state}`);
  // the platform's own form, with its last number moved: not this process's birth now
  const recorded: ProcessBirth = { platform: live.birth.platform, value: live.birth.value.replace(/\d+$/, (last) => String(Number(last) - 1)) };
  const judged = (legacy: ((pid: number) => string | null) | null) => (pid: number, birth: ProcessBirth) => recordedBirthMatch(pid, birth, live, legacy);

  expect(recordedBirthMatch(process.pid, recorded, live, () => recorded.value)).toBe("same");
  expect(ownerGone({ pid: process.pid, birth: recorded }, judged(() => recorded.value)), "regression (fails before #6534): the live owner was reclaimed").toBe(false);
  expect(recordedBirthMatch(process.pid, recorded, live, () => null)).toBe("unknown");
  expect(ownerGone({ pid: process.pid, birth: recorded }, judged(() => null)), "a legacy reading that fails proves nothing").toBe(false);
  // another process is proved only where every reading differs, or where there is no legacy form to read
  expect(ownerGone({ pid: process.pid, birth: recorded }, judged(() => live.birth.value))).toBe(true);
  expect(ownerGone({ pid: process.pid, birth: recorded }, judged(null))).toBe(true);
  expect(ownerGone({ pid: process.pid, birth: live.birth }, judged(() => { throw new Error("a matching handle time needs no legacy read"); }))).toBe(false);
});
