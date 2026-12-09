/**
 * What each PC of the account says of its own (its SSH and address PCs, its code-paired browsers), as small nodes that
 * hang off that PC's node on the connection map: the same nodes, words and dots whichever PC is in the middle, read
 * from the same facts (the PC's pc-links answer; the middle PC's own roster, projected as its server would). A link to a
 * PC the map already draws is no node of its own: it is a line between the two (one machine, one node, by server ID).
 */
import type { DeviceRoute } from "../../shared/access.ts";
import { pcWordText } from "../components/relayPcState.tsx";
import type { StatusDotState } from "../components/StatusDot.tsx";
import type { Translate } from "./i18n.ts";
import { lastSeen } from "./lastSeen.ts";
import { labelDevice } from "./phone.ts";
import type { pcLinksShown } from "./relay/pcLinksCache.ts";
import { pcRow } from "./relay/pcRow.ts";
import { linkSession } from "./relay/pcSession.ts";
import type { OrbitNodeKind } from "./relayOrbitLayout.ts";

/** At most this many of one PC's satellites are drawn until its +N is opened. */
export const SATELLITES_SHOWN = 3;

export type OrbitSatelliteLine = "ssh" | "direct";

export type OrbitSatellite = {
  /** the same on every map: its PC's server ID, and the link's or browser's id on that PC */
  readonly id: string;
  readonly ownerServer: string;
  /** its PC's node on this map: `center` on that PC's own map */
  readonly owner: string;
  readonly kind: OrbitNodeKind;
  readonly label: string;
  readonly state: string;
  /** its word, or when its PC's answer is not live, when that PC was last checked */
  readonly subtitle: string;
  readonly routeLabel: string;
  readonly status: StatusDotState | null;
  readonly rttMs: null;
  readonly line: OrbitSatelliteLine | null;
  readonly dimmed: boolean;
  /** drawn only once its PC's +N is opened: a browser not seen for 30 days */
  readonly folded: boolean;
} & ({ readonly targetKind: "machine" | "device"; readonly targetId: string } | { readonly targetKind: null; readonly targetId: null });

/** A live link between two PCs the map draws as nodes, one end's own (an SSH or address PC that is the other PC). */
export interface OrbitTie {
  readonly id: string;
  readonly from: string;
  readonly to: string;
  readonly route: OrbitSatelliteLine;
}

export interface SatelliteFacts {
  /** each PC's answer by its server ID, this map's own PC's among them */
  readonly answers: ReadonlyMap<string, ReturnType<typeof pcLinksShown>>;
  /** the node of every PC the map draws, by its server ID: `center` for this map's own */
  readonly nodeOf: ReadonlyMap<string, string>;
  /** how this map's own PC reaches one of its paired devices now */
  readonly hostRoute: (deviceId: string) => DeviceRoute | undefined;
}

export function deviceKindOf(label: string): OrbitNodeKind {
  const kind = labelDevice(label);
  if (kind === "iPhone" || kind === "Android") return "phone";
  if (kind === "iPad") return "tablet";
  return "browser";
}

export function orbitSatellites({ answers, nodeOf, hostRoute }: SatelliteFacts, t: Translate, now: number) {
  const satellites: OrbitSatellite[] = [];
  const ties = new Map<string, OrbitTie>();
  for (const [ownerServer, shown] of answers) {
    const owner = nodeOf.get(ownerServer);
    if (owner === undefined) continue;
    const host = owner === "center";
    const words = (state: string) => ({ state, subtitle: shown.lastChecked ?? state, routeLabel: shown.lastChecked ?? state });
    for (const link of shown.links) {
      const route = link.kind === "ssh" ? "ssh" : link.kind === "address" ? "direct" : null;
      const other = link.server_id === undefined ? undefined : nodeOf.get(link.server_id);
      if (other !== undefined) {
        // this map's own PC's link to a PC it draws is its own line to that node (orbitInventory's registration)
        if (!host && other !== owner && link.connected && route !== null) {
          const id = `${[ownerServer, link.server_id].sort().join(":")}:${route}`;
          if (!ties.has(id)) ties.set(id, { id, from: owner, to: other, route });
        }
        continue;
      }
      const row = link.state === null ? pcRow({}) : pcRow({ session: linkSession({ ...link, state: link.state }) });
      satellites.push({ id: `${ownerServer}:link:${link.id}`, ownerServer, owner, kind: "pc", label: link.name, ...words(pcWordText(row.word, t)),
        status: row.dot ?? null, rttMs: null, line: link.connected ? route : null, dimmed: shown.dimmed, folded: false,
        ...(host ? { targetKind: "machine", targetId: link.id } as const : { targetKind: null, targetId: null }) });
    }
    for (const browser of shown.browsers) {
      const way = host && browser.connected ? hostRoute(browser.id) : undefined;
      satellites.push({ id: `${ownerServer}:browser:${browser.id}`, ownerServer, owner, kind: deviceKindOf(browser.label), label: browser.label,
        ...words(browser.connected ? t("Connected") : t("Last seen {when}", { when: lastSeen(browser.last_seen_at, now) })),
        status: browser.connected ? "ready" : null, rttMs: null, line: way === "lan" || way === "tailscale" ? "direct" : null,
        dimmed: shown.dimmed, folded: browser.folded,
        ...(host ? { targetKind: "device", targetId: browser.id } as const : { targetKind: null, targetId: null }) });
    }
  }
  return { satellites, ties: [...ties.values()] };
}

/** One PC's satellites as drawn: the first few not folded, the rest behind its +N; all of them once that is opened. */
export function satelliteFold<T extends Pick<OrbitSatellite, "folded">>(list: readonly T[], expanded: boolean): { shown: readonly T[]; more: number } {
  if (expanded) return { shown: list, more: 0 };
  const shown = list.filter(satellite => !satellite.folded).slice(0, SATELLITES_SHOWN);
  return { shown, more: list.length - shown.length };
}
