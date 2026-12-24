import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { join, sep } from "node:path";
import type { Records } from "../agent.ts";
import { piRecords } from "../pi/records.ts";

const pi = piRecords(".omp");
const MOST = 16 * 1024 * 1024;

/** As pi's, but it keeps a picture beside its sessions, named by what its bytes add up to. */
export const records: Records = {
  ...pi,
  picture: async (record, entry, n) => {
    const kept = await pi.picture!(record, entry, n), digest = /^blob:sha256:([a-f0-9]{64})$/.exec(kept?.data ?? "")?.[1], at = record.lastIndexOf(`${sep}sessions${sep}`);
    if (!kept || !digest) return kept;
    if (at < 0) return null;
    await using file = await open(join(record.slice(0, at), "blobs", digest), constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    const about = await file.stat();
    if (!about.isFile() || about.size > MOST) return null;
    const bytes = await file.readFile();
    return new Bun.CryptoHasher("sha256").update(bytes).digest("hex") === digest ? { type: kept.type, data: bytes.toString("base64") } : null;
  },
};
