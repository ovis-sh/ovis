import { useSyncExternalStore } from "react";
import { later } from "../later.ts";
import type { PcView } from "../pc.ts";
import { remember } from "../remember.ts";
import { notifySettings, saved, subscribeSettings } from "../settings.ts";

const TOGETHER = "ovis:next-together";
/** Whether workspaces of one name stand in one row on this device, whichever PCs they are on. */
export const togetherNow = (): boolean => saved(TOGETHER) === true;
export function keepTogether(together: boolean): void { remember(TOGETHER, together ? "true" : null); notifySettings(); }
const useShared = later(() => import("./shared-rows.tsx"));
/** Whether they are to stand so here: where there are several PCs. */
export const useWanted = (pcs: readonly PcView[]): boolean => useSyncExternalStore(subscribeSettings, togetherNow) && pcs.length > 1;
/** What draws them so, where there are several PCs. Until it is here they stand by their PCs. */
export function useTogether(pcs: readonly PcView[]): NonNullable<ReturnType<typeof useShared>> | null {
  const wanted = useWanted(pcs), part = useShared(wanted);
  return wanted ? part : null;
}
