import * as z from "zod/mini";

/** What the code begins with; the page of 0.5 knows it by the same word (`PC_CODE` in `packages/protocol/machines.ts`). */
const BEGINS = "ovis-pc:";
/** What a PC shows for another one. `secret` lets one PC in, once, while the six digits that were made with it stand; `addresses` are where the PC is to be found, `server` which one it is. */
const PcCode = z.object({ secret: z.string(), addresses: z.array(z.string()), name: z.string(), server: z.string() });
export type PcCode = z.infer<typeof PcCode>;

export const writePcCode = (code: PcCode): string => BEGINS + Buffer.from(JSON.stringify(code)).toString("base64url");

/** Null for what is no such code, or a part of one. */
export function readPcCode(text: string): PcCode | null {
  try { return PcCode.parse(JSON.parse(Buffer.from(text.trim().slice(BEGINS.length), "base64url").toString())); } catch { return null; }
}
