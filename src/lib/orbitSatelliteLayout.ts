import { satelliteFold, SATELLITES_SHOWN, type OrbitSatellite, type OrbitSatelliteLine, type OrbitTie } from "./orbitSatellites.ts";
import { orbitEdge, orbitLine, type OrbitLayout, type OrbitModel, type OrbitPoint } from "./relayOrbitLayout.ts";

export interface PlacedSatellite extends OrbitPoint { readonly satellite: OrbitSatellite }
/** A PC's +N (`more` behind it), or once opened, the mark that folds its satellites again (`more` 0). */
export interface PlacedChip extends OrbitPoint { readonly owner: string; readonly more: number; readonly expanded: boolean }
export interface PlacedTie { readonly tie: OrbitTie; readonly from: OrbitPoint; readonly to: OrbitPoint }

/** The path of a line in #5713's grammar: an SSH tunnel straight, a direct route the curve every direct line draws. */
export const satelliteEdge = (line: OrbitSatelliteLine, from: OrbitPoint, to: OrbitPoint): string =>
  line === "ssh" ? orbitLine(from, to) : orbitEdge(from, to);

const MARGIN = 16;
/** below a satellite: its name and its word */
const WORDS_BELOW = 34;

/**
 * Each drawn PC's satellites on a short fan pointing away from the middle; this PC's own around itself, toward the
 * emptiest side and never over its name below it. A PC the drawing has no room for draws none: they are in the list.
 */
export function placeSatellites(layout: OrbitLayout, model: Pick<OrbitModel, "satellites" | "ties">, expanded: ReadonlySet<string>) {
  const at = new Map<string, OrbitPoint>([["center", layout.center], ...layout.nodes.map(placed => [placed.node.id, placed] as const)]);
  const owners = new Map<string, OrbitSatellite[]>();
  for (const satellite of model.satellites) owners.set(satellite.owner, [...owners.get(satellite.owner) ?? [], satellite]);
  const satellites: PlacedSatellite[] = [];
  const chips: PlacedChip[] = [];
  for (const [owner, list] of owners) {
    const from = at.get(owner);
    if (from === undefined) continue;
    const open = expanded.has(owner);
    const { shown, more } = satelliteFold(list, open);
    const chip = more > 0 || (open && satelliteFold(list, false).more > 0);
    const count = shown.length + (chip ? 1 : 0);
    const middle = owner === "center";
    const reach = layout.compact ? (middle ? 64 : 46) : (middle ? 76 : 56);
    const step = (layout.compact ? 0.92 : 0.78) * (open && list.length > SATELLITES_SHOWN ? 0.72 : 1);
    const base = middle ? emptiestSide(layout) : Math.atan2(from.y - layout.center.y, from.x - layout.center.x);
    const spot = (index: number): OrbitPoint => {
      const angle = base + (index - (count - 1) / 2) * step;
      return {
        x: Math.round(clamp(from.x + reach * Math.cos(angle), MARGIN, layout.width - MARGIN)),
        y: Math.round(clamp(from.y + reach * Math.sin(angle), MARGIN, layout.height - WORDS_BELOW)),
      };
    };
    shown.forEach((satellite, index) => satellites.push({ satellite, ...spot(index) }));
    if (chip) chips.push({ owner, more, expanded: open, ...spot(shown.length) });
  }
  const ties: PlacedTie[] = [];
  for (const tie of model.ties) {
    const from = at.get(tie.from), to = at.get(tie.to);
    if (from !== undefined && to !== undefined) ties.push({ tie, from, to });
  }
  /** where each node drawn is, `center` this PC: where a satellite's lines and a tie start */
  return { satellites, chips, ties, at };
}

const clamp = (value: number, low: number, high: number) => Math.min(Math.max(value, low), high);

/** The direction from the middle farthest from every drawn node and the relay hub, away from this PC's name below it. */
function emptiestSide(layout: OrbitLayout): number {
  const taken = [...layout.nodes, ...(layout.relayHub === null ? [] : [layout.relayHub])]
    .map(point => Math.atan2(point.y - layout.center.y, point.x - layout.center.x));
  const gap = (a: number, b: number) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));
  let best = -Math.PI / 2, bestGap = -1;
  for (let i = 0; i < 24; i++) {
    const angle = -Math.PI + (i * Math.PI) / 12;
    if (gap(angle, Math.PI / 2) < Math.PI / 3) continue;
    const clear = taken.length === 0 ? Math.PI : Math.min(...taken.map(other => gap(angle, other)));
    if (clear > bestGap) { best = angle; bestGap = clear; }
  }
  return best;
}
