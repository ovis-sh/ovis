import { ownMoveIds } from "./runtime-move-run.ts";

/**
 * Whether this server ever tried a move to herdr-core: any journal it kept, the ones set aside after a done move and
 * its switch back included. Read only. The one-time suggestion (GET /api/runtime/move-suggestion) is for PCs that never did.
 */
export function moveTried(stateDir: string, port: number): boolean {
  return ownMoveIds(stateDir, port).size > 0;
}
