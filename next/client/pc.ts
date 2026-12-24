import { Entity, Event, keyOf, known, type OtherPc, type Pc } from "../protocol/v1.ts";
import { Stream } from "../protocol/stream.ts";
import { fetch } from "./way.ts";
import { hear, READER, streams } from "./writing.ts";

/** What the client knows of a PC, and what the list of the PC the page came from says of it. A lost connection leaves `entities` as they were, and `seen` says of when they are. */
export interface PcView extends Pick<OtherPc, "server" | "way" | "update"> {
  /** null for the PC the page came from. */
  id: string | null;
  /** Where the PC answers; the empty one is where the page came from. */
  address: string;
  /** Before it is known, nothing. */
  name: string;
  /** `lost`: this device does not reach it. The last three are of another PC: the one the page came from does not reach it, cannot show it as its Ovis is too old, or is not let in there any more. */
  connection: "connecting" | "live" | "lost" | "signed_out" | "off" | "update" | "refused";
  /** Lost only just now, which mostly is over before anybody could read of it: nothing is said yet. */
  brief: boolean;
  entities: ReadonlyMap<string, Entity>;
  /** When it last said something; null for a PC never seen. */
  seen: number | null;
  /** This device may only look: the PC takes no answer and no message from it. */
  watch: boolean;
}

/** What is kept of a PC between two visits. */
export interface PcKept { entities: readonly unknown[]; seen: number; watch?: boolean }

/** Said by the PC the page came from, and so until it says something else, also while it is not reached itself. */
export const isSaid = ({ connection }: Pick<PcView, "connection">): boolean => connection === "off" || connection === "update" || connection === "refused";

/** So long a connection may be gone before a person is told. */
const BRIEF_MS = 4_000;

/**
 * The PC the page came from and the others behind it, kept current over one event stream until it is closed: a browser
 * opens only six connections to one address, and a PC that is off takes nothing from the others.
 */
export class PcConnection {
  /** By address, also one that is not named yet. */
  #known = new Map<string, PcView>();
  #views: readonly PcView[] = [];
  #brief = new Map<string, ReturnType<typeof setTimeout>>();
  #changed = new Set<() => void>();
  readonly #stream: Stream;

  /** `before` is what was kept of each PC, by its address. */
  constructor(private readonly address = "", retryMs?: number, private readonly before = new Map<string, PcKept>(), /** The accounts are shown on this device. */ usage = false) {
    this.#place();
    this.#stream = new Stream((signal) => fetch(`${address}/v1/events?others&reader=${READER}${usage ? "&usage" : ""}`, { signal }), {
      word: () => { for (const view of this.#known.values()) if (view.connection === "live") view.seen = Date.now(); },
      event: (said) => { this.#hear(said); streams(true); },
      end: (answer) => {
        streams(false);
        const out = answer?.status === 401 || answer?.status === 403;
        for (const view of [...this.#known.values()]) if (!isSaid(view)) this.#lose(view.address, out ? "signed_out" : "lost");
      },
    }, retryMs);
  }

  /** The PC the page came from leads, and names the others. */
  readonly views = (): readonly PcView[] => this.#views;
  readonly subscribe = (changed: () => void): (() => void) => {
    this.#changed.add(changed);
    return () => { this.#changed.delete(changed); };
  };

  /** For a page that is looked at again. */
  wake(): void { this.#stream.wake(); }

  close(): void {
    this.#stream.close();
    for (const timer of this.#brief.values()) clearTimeout(timer);
  }

  #at(address: string): PcView {
    const known = this.#known.get(address);
    if (known) return known;
    const { entities = [], seen = null, watch = false } = this.before.get(address) ?? {}, view: PcView = { address, id: null, name: "", connection: "connecting", brief: false, entities: byKey(entities), seen, watch };
    this.#known.set(address, view);
    return view;
  }

  #place(): void {
    const pc = this.#at(this.address).entities.get("pc") as Pc | undefined;
    this.#views = [{ id: null, name: pc?.name ?? "", server: pc?.server }, ...pc?.others ?? []].map(({ id, name, server, way, update }: Omit<OtherPc, "id"> & { id: string | null }) => {
      const address = id === null ? this.address : this.#behind(id), known = this.#at(address);
      if (known.id === id && known.name === name && known.server === server && known.way === way && known.update === update) return known;
      const now = { ...known, id, name, server, way, update };
      this.#known.set(address, now);
      return now;
    });
  }
  #behind = (id: string): string => `${this.address}/pc/${encodeURIComponent(id)}`;

  #show(address: string, view: Partial<PcView>): void {
    this.#known.set(address, { ...this.#at(address), ...view });
    this.#place();
    for (const changed of this.#changed) changed();
  }

  #lose(address: string, connection: PcView["connection"]): void {
    const before = this.#at(address);
    if (before.connection === connection) return;
    const brief = (connection === "lost" || connection === "off") && (before.connection === "live" || before.brief);
    this.#show(address, { connection, brief });
    if (brief && !this.#brief.has(address)) this.#brief.set(address, setTimeout(() => this.#show(address, { brief: false }), BRIEF_MS));
  }

  #hear(said: unknown): void {
    const event = Event.safeParse(said);
    if (!event.success) return hear(said);
    const { data } = event, address = data.pc === undefined ? this.address : this.#behind(data.pc);
    if (data.type === "away") return this.#lose(address, data.why);
    const before = this.#at(address).entities, told = byKey(data.type === "all" ? data.entities : data.put), pc = told.get("pc") as Pc | undefined;
    // a runtime that has not answered since its Ovis was started does not say that nothing is open: once it has, all that is there is told
    const unread = pc?.version === null, was = before.get("pc") as Pc | undefined;
    if (unread && was) told.set("pc", { ...pc, workspaces: was.workspaces });
    const entities = data.type === "all" && !unread ? told : new Map([...before, ...told]);
    if (data.type === "change") for (const key of data.gone) entities.delete(key);
    clearTimeout(this.#brief.get(address));
    this.#brief.delete(address);
    this.#show(address, { connection: "live", brief: false, entities, seen: Date.now(), ...data.type === "all" && { watch: data.watch ?? false } });
  }
}

const byKey = (entities: readonly unknown[]): Map<string, Entity> => new Map(known(Entity, entities).map((entity) => [keyOf(entity), entity]));
