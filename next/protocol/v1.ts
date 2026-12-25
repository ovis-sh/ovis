/**
 * Everything the client and a PC say to each other under /v1, each shape once: the check, and the type made from it.
 *
 * Whoever reads a message drops the fields it does not know (z.object does) and skips the things it does not know
 * (`known`), so either side may be the newer one. Until the new client ships, shapes here may still change; from then
 * on they only grow.
 *
 * A word that is new in a list of words must not take along what it stands in: whoever reads has `word` for such a list,
 * which says what it is then. A request with such a word is refused instead, as nobody guesses what is to be done.
 */
import * as z from "zod/mini";

/** One of these words, or `other` for one that only a newer version has. */
const word = <const Word extends string, const Other extends string | undefined>(words: readonly Word[], other: Other) =>
  z.pipe(z.string(), z.transform((said): Word | Other => words.find((one) => one === said) ?? other));
/** The items of a list this version knows; the others belong to a newer one. */
export const known = <Schema extends z.ZodMiniType>(schema: Schema, items: readonly unknown[]): z.infer<Schema>[] =>
  items.flatMap((item) => { const read = schema.safeParse(item); return read.success ? [read.data] : []; });

const id = z.string();
/** Milliseconds since 1970, by the PC's clock. */
const time = z.number();
/** Columns or rows of a terminal, also as an address says them. */
const cells = z.coerce.number().check(z.int(), z.gte(1), z.lte(1_000));

// ── What a PC tells by itself: GET /v1/events, or a WebSocket there ──────────────────────────────────────────────────

/** herdr's five words. `done` is finished and not looked at yet; `blocked` waits for an answer. */
export const Status = word(["working", "blocked", "done", "idle", "unknown"], "unknown");
export type Status = z.infer<typeof Status>;

/**
 * Another PC, which this one passes requests on to: it answers all of /v1 under /pc/:id. `server` is what a PC is by
 * itself, whatever it is called and whoever names it. `way`: how it is reached, `address` where somebody typed its
 * address. `update`: a newer Ovis can be put on it from here, by today's /api/machines/:id/update; that was `offered`, `runs`, or `failed` the last time.
 * `cut`: somebody disconnected it there, by today's /api/machines/:id, where it is renamed and removed too; not one of `way` "hc", which herdr-core has.
 */
export const OtherPc = z.object({ id, name: z.string(), server: z.optional(z.string()), way: z.optional(z.string()), update: z.optional(word(["offered", "runs", "failed"], undefined)), cut: z.optional(z.literal(true)) });
export type OtherPc = z.infer<typeof OtherPc>;

/** The agents a restart of the PC or of its runtime ended, each while its terminal stands there again with only a shell: `at` is when it last ran. What the runtime brings back by itself is not among them. */
export const Stopped = z.object({ restart: id, panes: z.array(z.object({ pane: id, agent: z.object({ id, name: z.string() }), at: time })) });
export type Stopped = z.infer<typeof Stopped>;

/** What stands first in the list: a workspace, or the agent of a pane, of the PC `pc` where it is not the one that tells it. `id` is the one today's Ovis has for it. */
export const Pin = z.object({ pc: z.optional(id), kind: z.enum(["workspace", "pane"]), id, /** Told of an agent that today's Ovis lets nobody close: with the pin it would lose that too. */ locked: z.optional(z.boolean()) });
export type Pin = z.infer<typeof Pin>;

export const Pc = z.object({
  kind: z.literal("pc"),
  name: z.string(),
  server: z.optional(z.string()),
  /** `herdr`, `herdr-core`, or by its name one that only a newer version knows. */
  runtime: z.string(),
  /** The runtime's version, null until it answered once. */
  version: z.nullable(z.string()),
  /** Another one whenever the runtime was started anew: it gives the ids of its panes out again then. */
  run: z.optional(z.string()),
  /** Why the runtime does not answer now; what it said last stays in the list. */
  problem: z.nullable(z.string()),
  /** Told with `problem`: it is being asked, and has not failed to answer so far. */
  reads: z.optional(z.boolean()),
  /** Told with `problem`: it does not run, and somebody has to start it. */
  off: z.optional(z.boolean()),
  /** The workspaces in the order to show them. */
  workspaces: z.array(id),
  others: z.optional(z.array(OtherPc)),
  /** Whether what is left of the accounts is shown, as somebody said it for all devices; null where each says it for itself. */
  usage: z.optional(z.nullable(z.boolean())),
  stopped: z.optional(Stopped),
  /** It looks itself whether closing something cuts anything off (`Change.resting`), which an older one does not. */
  looks: z.optional(z.literal(true)),
  /** What somebody chose there for all their devices, by the names today's settings have. What nobody chose is not among it. */
  settings: z.optional(z.looseObject({})),
  /** What somebody pinned, on whichever device, in the order it stands in: of this PC, and of those behind it. */
  pins: z.optional(z.pipe(z.array(z.unknown()), z.transform((pins) => known(Pin, pins)))),
  /** The runtime's programs end with the last login of the account it runs under. `user`: that account, which has to be let linger for them to stay. */
  logout: z.optional(z.object({ user: z.nullable(z.string()) })),
  /** When its programs ended all at once last: what held them was killed, as Linux does where the memory is used up. */
  lost: z.optional(time),
});
export type Pc = z.infer<typeof Pc>;

export const Workspace = z.object({
  kind: z.literal("workspace"),
  id,
  name: z.string(),
  /** Its panes in the order to show them, and the tabs these stand in. */
  panes: z.array(id),
  tabs: z.array(id),
  /** The one of them that stands in front there, where the runtime keeps one. */
  front: z.optional(id),
  /** The folder it was opened in. */
  folder: z.optional(z.string()),
  /** Not a workspace, but the terminals that are in none: it is not closed as one. */
  loose: z.optional(z.literal(true)),
  /** The git repository of that folder: all workspaces with the same `id` are of one. `linked`: in one of its worktrees, not in its main checkout. `told`: the runtime knows it too, as it does of a workspace that worktrees were made from, and not only from looking at the folder. */
  repo: z.optional(z.object({ id, linked: z.boolean(), told: z.optional(z.literal(true)) })),
  /** What can be done here with the worktrees of that repository: from its main checkout others are made and opened (`starts`), and one that is a worktree itself can be deleted (`deletes`). */
  worktrees: z.optional(word(["starts", "deletes"], undefined)),
  /** The folder that is deleted then: the workspace may work further down in it. */
  checkout: z.optional(z.string()),
  /** The branch checked out there; none is told while no branch is. */
  branch: z.optional(z.string()),
  /** HEAD is at a commit of its own there: what is committed is on no branch. */
  detached: z.optional(z.literal(true)),
  /** The branch that the open pull request of its own branch is to go into. */
  base: z.optional(z.string()),
  /** Its branch's pull requests and those its agents spoke of last, the one that most needs somebody first. Of an open one the state tells what it waits for: `failing` checks, `changes` that were asked for, `pending` checks, or nothing. */
  pulls: z.optional(z.array(z.object({ number: z.number(), url: z.string(), title: z.string(), state: word(["failing", "changes", "pending", "open", "draft", "merged", "closed", "other"], "other") }))),
});
export type Workspace = z.infer<typeof Workspace>;

/**
 * How the panes of a tab stand, each as `{ pane: id }` in whatever way a later version may add, or this one would lose it: `second` right of or under `first`, which has `share` of the whole, 0 to 1.
 */
export type Shape = { pane: string } | { split: "right" | "down"; share: number; first: Shape; second: Shape };
export const Shape: z.ZodMiniType<Shape> = z.union([
  z.object({ pane: id }),
  z.object({ split: z.enum(["right", "down"]), share: z.number(), first: z.lazy(() => Shape), second: z.lazy(() => Shape) }),
]);

export const Tab = z.object({
  kind: z.literal("tab"),
  id,
  /** What somebody called it; null while nobody has, or on herdr 1 while it is called the number of its place, which that calls it too. */
  name: z.nullable(z.string()),
  shape: Shape,
  /** The one of its panes that has all of the tab for now. */
  alone: z.nullable(id),
  /** How its panes stand is not Ovis's to change: `split`, `share` and `alone` are refused. */
  fixed: z.optional(z.literal(true)),
});
export type Tab = z.infer<typeof Tab>;

export const Pane = z.object({
  kind: z.literal("pane"),
  id,
  /** herdr's own id of it, by which today's Ovis knows it, where that is another one: it went to another workspace. */
  own: z.optional(id),
  /** The agent that runs in it; null for a plain terminal. */
  agent: z.nullable(z.object({ id, name: z.string() })),
  status: Status,
  /** Told with `working`: its turn has ended, and what it started in the background goes on, which wakes it when it ends. It has not finished before that. */
  background: z.optional(z.boolean()),
  /** What somebody called it or its tab, else what its agent calls the conversation, else its folder's name. */
  title: z.string(),
  /** Somebody gave the pane itself its title, which a change `name` to "" takes away again. */
  named: z.optional(z.literal(true)),
  /** What its agent calls the conversation, where that is not the title. */
  topic: z.optional(z.string()),
  folder: z.string(),
  /** Another one whenever its chat has something new: read on from there. Told for the panes whose chat was read last. */
  chat: z.optional(z.string()),
  /** When its status became what it is, where that is known. */
  since: z.optional(time),
  /** So many questions it asks in words of its own while it is `working`, and goes on without: somebody may want to look. A message answers them. */
  asks: z.optional(z.number()),
  /** The last words of an agent at rest, one line. */
  said: z.optional(z.string()),
  /** Its last turn ended with an error, which `said` tells: it is not finished, and goes on only when somebody writes. */
  failed: z.optional(z.boolean()),
  /** The next message the program proposes by itself. */
  suggestion: z.optional(z.string()),
  /** The person wants no alerts of it, on any device. */
  quiet: z.optional(z.boolean()),
  /**
   * Whose its finish is, where another agent has part in it. `held`: that one gave it the work and has its report, and is
   * to finish later. `told`: it has finished too, so nobody need hear of this one. `long`: this one finishes for those it
   * gave work to, as after a long turn however short it was.
   */
  finish: z.optional(word(["held", "told", "long"], undefined)),
  /** The pane that started this one, or whose agent had it opened for a task, where that is known and still there. */
  parent: z.optional(id),
  /** The page that its agent opened last and that is still open, and when it did that. `driven`: one that it presses and types in now, since then, in a browser of its own, which only today's Ovis shows, beside the pane with this id there. */
  page: z.optional(z.object({ url: z.string(), at: time, driven: z.optional(id) })),
  /** herdr 1: nothing is above what its agent shows. The wheel goes to the agent then, and does not move old lines of herdr's. */
  whole: z.optional(z.boolean()),
  /** herdr 1 could not bring it back when it was started anew, and says so why: there is no terminal in it, and nobody can type there. */
  unrestored: z.optional(z.string()),
});
export type Pane = z.infer<typeof Pane>;

/**
 * A question an agent asks on its screen. `id` is this one time it was asked, not its words: the same dialog shown
 * again is another question with another id, so an old card can never answer a new dialog.
 *
 * Whoever reads drops a field it does not know. So a question that must not be answered without one is told as a dialog that
 * cannot be read, and with that field.
 */
export const Question = z.object({
  kind: z.literal("question"),
  id,
  pane: id,
  asked: time,
  text: z.string(),
  /** The whole command, file or plan it is about, never shortened. */
  about: z.nullable(z.string()),
  /** The part of `about` that is the command itself, where that says more: what for, or why it asks. */
  command: z.optional(z.string()),
  /** It asks whether to go on with the plan that `about` is, in Markdown. */
  plan: z.optional(z.literal(true)),
  /** Which one it is of several that are asked together, such as `1/2`. */
  place: z.optional(z.string()),
  /** It comes behind the last of those: its one option sends the answers, which `about` tells, also where some have none. */
  sends: z.optional(z.literal(true)),
  /** Empty together with `write: false`: this dialog cannot be read, and is answered key by key where `screen` is told, else in the terminal. */
  options: z.array(z.object({ id, label: z.string(), detail: z.nullable(z.string()) })),
  /** More than one option may be chosen. */
  many: z.boolean(),
  /** An answer in one's own words is possible. */
  write: z.boolean(),
  /** The agent asks it in words of its own, its `text` is Markdown, and no answer allows it anything. `about` is then a word on it, as which of how many it is. */
  prose: z.optional(z.literal(true)),
  /** Its program waits no longer than this, and then denies it by itself. */
  ends: z.optional(time),
  /** The key that leads back to the question before this one, where there is one now. */
  back: z.optional(z.string()),
  /** What it is answered with already, as its program shows that: somebody has come back to it. `text` is only there while nobody can be writing it in the terminal. */
  given: z.optional(z.object({ options: z.array(id), text: z.nullable(z.string()) })),
  /** What the terminal shows of a dialog that cannot be read. `id` is another one whenever that is, but for a time that runs on: the question stays the same one while somebody moves in it. */
  screen: z.optional(z.object({ id, text: z.string() })),
});
export type Question = z.infer<typeof Question>;

/**
 * What is used of one account's allowance, as its program says it. An account that a hub or another PC has too is known
 * by the same id everywhere. GET /v1/limits has them read again now, and answers when that is done.
 */
export const Limit = z.object({
  kind: z.literal("limit"),
  id,
  agent: id,
  /** Its address, or another name to know it by. */
  account: z.string(),
  plan: z.nullable(z.string()),
  /** Where it stands in the order somebody put the accounts in, from 0. */
  place: z.optional(z.number()),
  /** When the numbers were read; null before the first time. */
  read: z.nullable(time),
  /** `used` from 0 to 1. `of`: what it is about alone, a model say; null for all. Past `resets` it is used no more. `read`: when it was read, where that was before the others. */
  windows: z.array(z.object({ span: word(["session", "day", "week", "month", "other"], "other"), of: z.nullable(z.string()), used: z.number(), resets: z.nullable(time), read: z.optional(time) })),
  /** What may be used beyond that: money (`currency`) or the program's own credits, spent and at most, or what is left of them. */
  extra: z.nullable(z.object({ currency: z.nullable(z.string()), used: z.nullable(z.number()), most: z.nullable(z.number()), left: z.nullable(z.number()), unlimited: z.optional(z.boolean()) })),
  /** How many times it may be started anew before its time (0: none is left; absent: nobody says), and when the first of these ends. */
  spare: z.optional(z.object({ count: z.number(), ends: z.nullable(time) })),
  /**
   * Why the numbers are not read now. `signed_out`: somebody has to sign in with the program itself; `locked`: this PC does
   * not open its keychain; `slow_down`: the maker wants to be asked less; `down`: it has trouble itself; `offline`: this PC
   * does not reach it; `unreadable`: what it says is not understood; `hub`: the hub does not tell.
   */
  problem: z.nullable(word(["signed_out", "locked", "slow_down", "down", "timeout", "offline", "unreadable", "hub", "failed"], "failed")),
  /** By this name the program on this PC can be signed in to it again. */
  renew: z.optional(z.string()),
});
export type Limit = z.infer<typeof Limit>;

export const Entity = z.discriminatedUnion("kind", [Pc, Workspace, Tab, Pane, Question, Limit]);
export type Entity = z.infer<typeof Entity>;

/** Every pane that is named somewhere in it. */
const panesOf = (shape: unknown): string[] => typeof shape !== "object" || shape === null ? [] : Object.entries(shape).flatMap(([name, value]) => name === "pane" && typeof value === "string" ? [value] : panesOf(value));
const sideBySide = ([first, ...others]: readonly string[]): Shape => others.length === 0 ? { pane: first! } : { split: "right", share: 1 / (others.length + 1), first: { pane: first! }, second: sideBySide(others) };
/**
 * What the list of a PC has in it. A kind of thing this version does not know is left out. A tab whose panes stand in a way
 * it does not know has them side by side, and is not changed from here; and a question that is made otherwise is one that
 * cannot be read: nobody answers it but in the terminal.
 */
export const entitiesIn = (items: readonly unknown[]): Entity[] => items.flatMap((item) => {
  const read = Entity.safeParse(item);
  if (read.success) return [read.data];
  const tab = z.object({ kind: z.literal("tab"), id, name: z.catch(z.nullable(z.string()), null), shape: z.unknown() }).safeParse(item).data, panes = panesOf(tab?.shape);
  if (tab && panes.length > 0) return [{ ...tab, shape: sideBySide([...new Set(panes)]), alone: null, fixed: true as const }];
  const asked = z.object({ kind: z.literal("question"), id, pane: id, asked: z.catch(time, 0), text: z.catch(z.string(), "") }).safeParse(item).data;
  return asked ? [{ ...asked, about: null, options: [], many: false, write: false }] : [];
});

/** What an entity is kept and removed by. A PC tells only of itself, so it has no id of its own here. */
export const keyOf = (entity: Entity): string => entity.kind === "pc" ? "pc" : `${entity.kind}:${entity.id}`;

/**
 * One event. `all` comes first on every connection, and again to a reader too slow for the changes; it replaces
 * everything known, so there is nothing to catch up on. A `change` carries whole entities, never parts, and the keys
 * of those that are gone. `watch`: the device that reads may only look, and whatever would type or change something is refused.
 *
 * With `?others` the stream also tells of each PC of `Pc.others`, for a browser opens only six to one address: `pc` says of
 * which, and is not there for the PC that is asked. One is `away` that says nothing: it is `off` or out of reach; its Ovis
 * is older than this and has to be `update`d; or it `refused` the PC that asks for it. An `all` says that it is back.
 */
const pc = z.optional(id);
export const Event = z.discriminatedUnion("type", [
  z.object({ type: z.literal("all"), pc, entities: z.array(z.unknown()), watch: z.optional(z.literal(true)) }),
  z.object({ type: z.literal("change"), pc, put: z.array(z.unknown()), gone: z.array(z.string()) }),
  z.object({ type: z.literal("away"), pc: id, why: word(["off", "update", "refused"], "off") }),
]);
export type Event = { type: "all"; pc?: string; entities: Entity[]; watch?: true } | { type: "change"; pc?: string; put: Entity[]; gone: string[] } | { type: "away"; pc: string; why: "off" | "update" | "refused" };

/** So many chats at once tell what is written in them. */
export const MOST_LOOKS = 12;
/**
 * POST /v1/look: the chats this page shows now, none while nobody sees it. `reader` is a name the page made up for this
 * one `/v1/events?reader=`, which from then on tells what their agents write, until that ends. 404: there is no such stream
 * any more. The next stream says with `&before=` which one it takes the place of, as the PC may not have seen that end.
 */
export const Look = z.object({ reader: id, panes: z.array(z.object({ pc, pane: id })).check(z.maxLength(MOST_LOOKS)) });
export type Look = z.infer<typeof Look>;

/**
 * One more event: what the agent of a pane writes now, before its record has it. The first `keep` characters of what was
 * told of this pane before stay, and `text` follows them; nothing at all is nothing that is being written. The first one
 * comes at once. So it is on GET /v1/panes/:pane/writing, which tells of this pane alone and is for the PC that passes it on.
 */
export const Writing = z.object({
  type: z.literal("writing"), pc, pane: id,
  /** The chat's `conversation` it belongs to, and the newest entry there when this was told: once there is a text after that, these words are in it. No conversation: it is not known yet, or not any more, what it writes. */
  conversation: z.nullable(id), after: z.nullable(id),
  keep: z.number(), text: z.string(),
  /** It makes its conversation shorter now, and does nothing else meanwhile. */
  compacts: z.optional(z.boolean()),
});
export type Writing = z.infer<typeof Writing>;

// ── Answering and sending ────────────────────────────────────────────────────────────────────────────────────────────

/**
 * `request` is made once per tap and sent again after a lost connection: the PC remembers what became of it and never
 * types twice for one. A client that could not hand an answer over for 15 minutes drops it; a message it keeps.
 */
const request = z.uuid();

/**
 * POST /v1/panes/:pane/answer. `options` in the order they were chosen, `text` where the question takes one. With `screen`,
 * for a dialog that cannot be read: one of the `KEYS`, or else `text`, which goes in without Enter; and only while the
 * terminal shows the screen of this `id` still. With `back` it is no answer: the question before this one is to come again.
 * `over`: what the question was `given` where this was chosen. Its text may go; any other stays, and with it the question.
 */
export const Answer = z.object({ request, question: id, options: z.array(id), text: z.nullable(z.string()), screen: z.optional(id), back: z.optional(z.literal(true)), over: Question.shape.given });
export const KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "up", "down", "left", "right", "space", "tab", "esc", "enter"] as const;
export type Answer = z.infer<typeof Answer>;

/**
 * POST /v1/panes/:pane/message. `files` are the lines that tell the agent of them: each the path on the PC, as an upload
 * answered it, and before that "Image 2: " where there are several pictures, as the box called it. `conversation` is the chat's
 * that the person wrote it to: a message that was kept for hours must not land in another one. null, as of a chat that
 * is the terminal's text, asks for nothing: a new agent has no record before its first message. `over`: the words that
 * stand in the line for messages, as a receipt told them. Where they still do, and nothing else, this one takes their place.
 * `stop`: the same for what that stop put back there, which whoever asked for it has.
 */
export const Message = z.object({ request, conversation: z.optional(z.nullable(id)), text: z.string(), files: z.array(z.string()), over: z.optional(z.string()), stop: z.optional(request) });
export type Message = z.infer<typeof Message>;

/** So large a file may be that somebody sends along. */
export const MOST_BYTES = 32 * 1024 * 1024;
/** POST /v1/panes/:pane/files?name=, the file as the body: where the PC keeps it, for a message's `files`. */
export const Uploaded = z.object({ path: z.string() });
export type Uploaded = z.infer<typeof Uploaded>;

/**
 * POST /v1/panes/:pane/pieces?name=&of=&at=&size=, a piece of such a file as the body: over a slow line a file takes
 * minutes, and a cut is to cost no more than a piece. `of` is an id that whoever sends it makes up for the file, which has
 * `size` bytes, and the piece begins after the first `at` of them; without `at` none is sent, that only asks. The answer
 * says how much is `there` from its beginning, which is where the next piece begins, whatever was lost on the way; and
 * once all of it is, where the PC keeps it. `sum` tells other bytes of the same file apart, as of a photo drawn once more.
 *
 * A message lies in every window of a device, and each hands it over, so `by` names the one that sends. One has the turn
 * at a time, and the others are told how long to `waits` before they ask again: whichever does so once it is silent goes on.
 */
export const Piece = z.object({ there: z.int(), path: z.optional(z.string()), waits: z.optional(z.int()) });
export type Piece = z.infer<typeof Piece>;

/** POST /v1/panes/:pane/stop ends what the agent does now. `delivered`: its turn is over; what it started in the background goes on. */
export const Stop = z.object({ request });
export type Stop = z.infer<typeof Stop>;
/**
 * POST /v1/panes/:pane/now lets the agent read at once the messages that wait for it. `delivered` also where it has read
 * them by then, or writes an answer, after which it does: then nothing was typed. `failed`: it does something from which it
 * cannot be taken.
 */
export const Now = Stop;

/**
 * POST /v1/panes/:pane/later, of a chat that ends with a `limit` (`limitIn`): says `text` to the agent once that is over, though nobody
 * has Ovis open then or it started anew. Once, and only where the pane is in that chat still and nobody has said anything
 * there since `entry`. `delivered`: it is kept, and `Chat.later` tells until when. With `off` it is taken back; or, where
 * the program would go on by itself, that is.
 */
export const Later = z.union([z.object({ request, off: z.literal(true) }), z.object({ request, conversation: id, entry: id, text: z.string().check(z.regex(/\S/), z.maxLength(2_000)) })]);
export type Later = z.infer<typeof Later>;

/** POST /v1/panes/:pane/seen, of a pane that is `done`: somebody looked at the work that ended at its `since`. It is `idle` then, on every device. */
export const Seen = z.object({ since: z.nullable(time) });
export type Seen = z.infer<typeof Seen>;

/** POST /v1/mute, of a PC this device reaches by itself, which calls for its own panes and for those of the PCs behind it: whether nobody wants to hear of `pane`, by the id today's Ovis has for it, of the PC `pc` where it is not its own. The pane is `quiet` then. */
export const Mute = z.object({ pane: id, pc: z.optional(id), on: z.boolean() });
export type Mute = z.infer<typeof Mute>;
/** POST /v1/pin, of the PC whose `Pc.pins` that is: pins it behind the others, or no more. With `before`, one that is pinned goes before that other one, or behind them all (null): 200, and 204 of an Ovis that does not know this yet. */
export const PinChange = z.object({ pin: Pin, on: z.boolean(), before: z.optional(z.nullable(Pin)) });
export type PinChange = z.infer<typeof PinChange>;

/** Where a message went: into this conversation, after this entry, or before there was any. */
const Place = z.object({ conversation: id, after: z.nullable(id) });

/**
 * What became of an answer, a message or a change of the model, only as far as the PC could see it on the screen:
 *   delivered  the program took it. `back`, of a stop: the messages that the agent then put back into its line, unread, each
 *              with its files as lines. `opened`, of a command: a view of the program's own has come in place of
 *              that line, which only the terminal shows. `place`, of a message whose `conversation` was null: the one
 *              that it went into, where that is certain, and the newest entry there before it
 *   gone       the question is not on the screen any more; `now` is the one that is, if any. Nothing was typed
 *   refused    nothing of it was typed, and why: a question waits; somebody's own words stand in the line for messages; that
 *              line is not on the screen, as another view is open in the terminal; no agent runs there; the pane has gone
 *              on with another conversation; the agent works, and takes a change only at rest. `draft` are those words,
 *              where a message can take their place
 *   unclear    it was typed and nothing shows that it was taken: look at the terminal. `place` as above
 */
export const Receipt = z.discriminatedUnion("result", [
  z.object({ request, result: z.literal("delivered"), back: z.optional(z.array(z.object({ request, text: z.string() }))), opened: z.optional(z.literal(true)), place: z.optional(Place) }),
  z.object({ request, result: z.literal("gone"), now: z.catch(z.nullable(Question), null) }),
  z.object({ request, result: z.literal("refused"), why: word(["question", "draft", "no_input", "no_agent", "conversation", "working", "failed"], "failed"), draft: z.optional(z.string()) }),
  z.object({ request, result: z.literal("unclear"), place: z.optional(Place) }),
]);
export type Receipt = z.infer<typeof Receipt>;

// ── Reading ──────────────────────────────────────────────────────────────────────────────────────────────────────────

/** One entry of a conversation. `detail`: there is more to ask for when it is opened. */
export const Entry = z.discriminatedUnion("type", [
  // `pictures`: so many are to be had at the entry's address, one after the other from 0; without a word beside them `text` is empty
  z.object({ type: z.literal("user"), id, at: z.nullable(time), text: z.string(), files: z.array(z.string()), pictures: z.optional(z.number()) }),
  // `update`: said on the way, as far as the record tells it from the answer. `ends`: the turn was over with it, where the record says so there: what comes after it is another turn, also where nothing tells what woke the agent. One of its own `pictures` it drew. `hands`: files that it gave to the person, with a link to each. `asks`: a question that it goes on without; a message answers it
  z.object({ type: z.literal("text"), id, at: z.nullable(time), text: z.string(), update: z.optional(z.literal(true)), ends: z.optional(z.literal(true)), hands: z.optional(z.literal(true)), asks: z.optional(z.literal(true)), pictures: z.optional(z.number()) }),
  z.object({ type: z.literal("thinking"), id, at: z.nullable(time), text: z.string() }),
  // `says`: its `summary` is what the agent says it is for, and not what it was given
  z.object({ type: z.literal("tool"), id, at: z.nullable(time), name: z.string(), summary: z.string(), says: z.optional(z.literal(true)), ok: z.nullable(z.boolean()), detail: z.boolean(), pictures: z.optional(z.number()) }),
  // at the end of a turn, the files its tools changed, each by its whole path, and which of them are new or gone now, as far as the record tells. What a command changed no record tells. `lines`: of each of `changed`, in its order, how many lines are new since the turn began and how many gone, null where the record does not tell
  z.object({ type: z.literal("files"), id, at: z.nullable(time), changed: z.array(z.string()), added: z.optional(z.array(z.string())), deleted: z.optional(z.array(z.string())), lines: z.optional(z.array(z.nullable(z.object({ added: z.number(), removed: z.number() })))) }),
  /**
   * What no person and no model said. `failed`: an error, which ends the turn where nothing comes after it. `of` tells what else it is:
   *   session  another session's message; `title` is the name of that one
   *   task     what a task in the background came to, `title`; `ended` where it did not end well
   *   summary  the conversation goes on from this summary of it, which may be empty
   *   output   what a command printed that the person ran
   *   stop     the person ended the turn
   * `limit`: what the account may use up is used up, until it `opens` again; null where nothing says when.
   */
  z.object({ type: z.literal("note"), id, at: z.nullable(time), text: z.string(), failed: z.optional(z.literal(true)), of: z.optional(word(["session", "task", "summary", "output", "stop"], undefined)), title: z.optional(z.string()), ended: z.optional(word(["failed", "cancelled"], "failed")), limit: z.optional(z.object({ opens: z.nullable(time) })) }),
]);
export type Entry = z.infer<typeof Entry>;
/** The entries of a chat. One this version does not know stands there as a note, with its text where it has one. */
export const entriesIn = (items: readonly unknown[]): Entry[] => items.flatMap((item) => {
  const read = Entry.safeParse(item);
  if (read.success) return [read.data];
  const other = z.object({ id, at: z.catch(z.nullable(time), null), text: z.catch(z.string(), "") }).safeParse(item).data;
  return other ? [{ type: "note" as const, ...other }] : [];
});
/** Whether it is words to the agent or from it: somebody's, its own, or another session's. */
export const isSaid = (entry: Entry): entry is Extract<Entry, { type: "user" | "text" | "note" }> => entry.type === "user" || entry.type === "text" || (entry.type === "note" && entry.of === "session");

/** The limit a chat ends with, whatever its program has noted since; undefined where somebody said something after it, or stopped the agent, or that went on or failed at something else. `entry` and `Chat.later` of /v1/panes/:pane/later are about this one. */
export function limitIn(entries: readonly Entry[]): Extract<Entry, { type: "note" }> & { limit: { opens: number | null } } | undefined {
  // the files that the turn changed are told after its last word
  const last = entries.findLast((entry) => entry.type !== "files" && (entry.type !== "note" || entry.limit || entry.failed || isWord(entry)));
  return last?.type === "note" && last.limit ? { ...last, limit: last.limit } : undefined;
}
/** Whether somebody said something with it, if only that the agent is to stop. */
export const isWord = (entry: Entry): boolean => entry.type === "user" || (entry.type === "note" && (entry.of === "session" || entry.of === "stop"));

/**
 * What a program runs: the model by the name it takes itself and as a person reads it, and how hard it thinks, null where
 * nothing says so. `context`: how many tokens the conversation takes of the `window` there is for it, null where
 * that is not known now. `plans`: it is in plan mode, where it changes nothing. `over`: its record says that its turn has
 * ended, which its status tells a little later; only of a program that writes down where each one begins and ends. What is
 * left out is not known or, after `after`, as it was.
 */
export const Runs = z.object({
  model: z.optional(z.object({ id: z.string(), name: z.string() })), effort: z.optional(z.nullable(z.string())),
  context: z.optional(z.nullable(z.object({ used: z.number(), window: z.number() }))), plans: z.optional(z.boolean()),
  over: z.optional(z.boolean()),
});
export type Runs = z.infer<typeof Runs>;

/** Something an agent started that goes on beside its answer: a command, a helper. `lost`: its program is another one by now, and took it along. */
export const Task = z.object({
  id, title: z.string(), state: word(["runs", "done", "failed", "cancelled", "lost", "unknown"], "unknown"), began: z.nullable(time), ended: z.nullable(time),
  /** It is a helper, whose own conversation is at /v1/panes/:pane/chat?helper=:task. */
  talks: z.optional(z.literal(true)),
  /** The tool such a helper called last. */
  step: z.optional(z.string()),
});
export type Task = z.infer<typeof Task>;

/**
 * GET /v1/panes/:pane/chat, the newest entries. With `?conversation=` of the last answer and its `&after=`, what came
 * since; with its `&before=`, a page of older ones. An entry with a known id replaces that one. With `?once` nobody
 * looks on, and the list does not tell of what comes after it.
 */
export const Chat = z.object({
  /** Whether the entries are the agent's own record or, where none agrees with the screen, the terminal's text. */
  from: word(["record", "screen", "other"], "other"),
  /** Another one when the pane goes on with another conversation; null for the terminal's text, and for a record without entries where nobody has said anything yet. */
  conversation: z.nullable(id),
  /** These are the newest and take the place of all that was read before. So it is also where the pane has moved on to another conversation, or somebody went back to an earlier message. */
  fresh: z.boolean(),
  entries: z.array(z.unknown()),
  /** Where older ones end; null at the beginning, and in what came `after`. */
  before: z.nullable(z.string()),
  /** Where to go on; null in a page of older ones, and for the terminal's text. */
  after: z.nullable(z.string()),
  runs: z.optional(Runs),
  /** Its model can be changed at /v1/panes/:pane/model, by who names this: another one as soon as another program runs in the pane. */
  program: z.optional(z.string()),
  /** Its screen shows messages that wait in the agent's own queue. */
  waits: z.optional(z.literal(true)),
  /** The messages that wait for the agent, whoever sent them, where its record tells: the oldest first. */
  queue: z.optional(z.array(z.string())),
  /** They can be read at once, with /v1/panes/:pane/now. */
  now: z.optional(z.literal(true)),
  /** When its agent is told to go on, as somebody asked for at /v1/panes/:pane/later; null where its program says that it goes on by itself once the limit is over. */
  later: z.optional(z.nullable(time)),
  /** Whose it is: with `?helper=` the id of a task that `talks`, all that is at /v1/panes/:pane/chat but the search is of its conversation. A PC that knows no helpers tells that of the pane. */
  helper: z.optional(z.string()),
  /** What that one works on, where that is not long ago. */
  task: z.optional(Task),
});
export type Chat = Omit<z.infer<typeof Chat>, "entries"> & { entries: Entry[] };

/**
 * GET /v1/panes/:pane/model?program=: what the program the chat named offers. `usual`: the effort a model has when nobody chose one. `keeps`: the
 * program also takes what is picked as its default for new sessions.
 */
export const Models = z.object({
  models: z.array(z.object({ id: z.string(), name: z.string(), efforts: z.array(z.string()), usual: z.nullable(z.string()) })),
  keeps: z.optional(z.literal(true)),
});
export type Models = z.infer<typeof Models>;

/**
 * POST /v1/panes/:pane/model: one of the two, by the id it was listed with, in the `program` the chat named. `delivered`:
 * the program said on its screen that it did it. `stop` as with a message.
 */
const Name = z.string().check(z.regex(/^[\w.:/@[\]+-]{1,200}$/));
const change = { request, program: z.string(), stop: z.optional(request) };
export const ModelChange = z.union([z.object({ ...change, model: Name }), z.object({ ...change, effort: Name })]);
export type ModelChange = z.infer<typeof ModelChange>;

/**
 * POST /v1/panes/:pane/aside: a question beside the conversation, which never enters it. `before`: what was asked and
 * answered there before. The answer takes as long as the agent thinks: blanks come ahead of it, and who hangs up ends it.
 */
const asked = z.string().check(z.regex(/\S/), z.maxLength(4_000));
export const AsideQuestion = z.object({ conversation: id, question: asked, before: z.array(z.object({ question: asked, answer: z.string().check(z.maxLength(32_000)) })).check(z.maxLength(20)) });
export type AsideQuestion = z.infer<typeof AsideQuestion>;
/**
 * `retold`: by one that was only told how the conversation ends. `failed`: this agent has no way for it; no conversation of
 * the pane is known; the pane is in another one by now; nobody can tell for certain which one it is in; too many are asked at once; it took too long; it gave no answer.
 */
export const AsideAnswer = z.union([z.object({ answer: z.string(), retold: z.optional(z.literal(true)) }), z.object({ failed: word(["unsupported", "no_conversation", "conversation", "unsure", "busy", "too_slow", "failed"], "failed") })]);
export type AsideAnswer = z.infer<typeof AsideAnswer>;

/** GET /v1/panes/:pane/view: whether something else stands in its terminal where the agent has its line for messages, as `/config` opens it, and whether that line has words of somebody (`draft`); 404 where nobody can tell. */
export const Viewing = z.object({ view: z.boolean(), draft: z.optional(z.literal(true)) });
export type Viewing = z.infer<typeof Viewing>;

/** GET /v1/panes/:pane/commands: what the agent does for a message that starts with `/`, or this `sign`, and one of these names; or has it anywhere, where it counts `inside`. */
const Command = z.object({ name: z.string(), about: z.string(), sign: z.optional(z.literal("$")), inside: z.optional(z.literal(true)) });
export const Commands = z.object({ commands: z.pipe(z.array(z.unknown()), z.transform((commands) => known(Command, commands))) });
export type Commands = z.infer<typeof Commands>;

/**
 * GET /v1/panes/:pane/chat/search?words=&conversation=&before=: what somebody wrote and the agent's answers that hold these words, newest
 * first, with a little of the text around them. One answer may stop on the way: `before` goes on from there. `409 gone` where the pane is
 * in another conversation than that. `ends`: where the pages of the chat end that were looked through, newest first, as its
 * `before` takes them; the newest page has none. `end` of a find is that of the page it stands on.
 */
export const Finds = z.object({ conversation: z.string(), before: z.nullable(z.string()), ends: z.array(z.string()), finds: z.array(z.object({ entry: z.string(), end: z.nullable(z.string()), mine: z.boolean(), at: z.nullable(z.number()), lead: z.string(), words: z.string(), rest: z.string() })) });
export type Finds = z.infer<typeof Finds>;

/**
 * GET /v1/panes/:pane/files?named=: the files below its folder, or the one that `below` names, that somebody means by
 * these letters, by their paths from there, the likeliest first: 20 of them, or as many as `most` says, up to 100; `plain`: without what begins with a dot.
 */
export const NamedFiles = z.object({ files: z.array(z.string()) });
export type NamedFiles = z.infer<typeof NamedFiles>;

/** A step of the plan an agent keeps: still open, what it does now, or done. */
export const Step = z.object({ title: z.string(), state: word(["open", "now", "done", "unknown"], "unknown"), began: z.nullable(time), ended: z.nullable(time) });
export type Step = z.infer<typeof Step>;
/** A page that an agent has put on the web. */
export const Page = z.object({ url: z.string(), title: z.nullable(z.string()), at: z.nullable(time) });
export type Page = z.infer<typeof Page>;
/** GET /v1/panes/:pane/work, what the pane's agent has beside its answer, as its own record tells it: what runs, then what ended last, and its plan, both empty where nothing says so; with `?pages`, for which more is read, also those it has put on the web, the last one first. With `?steps` those that run and talk have their `step`, for which more is read. */
export const Work = z.object({ tasks: z.array(Task), plan: z.array(Step), pages: z.optional(z.array(Page)) });
export type Work = z.infer<typeof Work>;

/** GET /v1/panes/:pane/chat/:entry/:n?conversation= is the picture `n` of an entry that has `pictures`: a PNG, a JPEG, a GIF or a WebP. */
/** GET /v1/panes/:pane/chat/:entry?conversation=, for an entry whose `detail` is true: all a tool was given, and what it answered. */
export const Detail = z.object({ given: z.looseObject({}), answer: z.nullable(z.string()) });
export type Detail = z.infer<typeof Detail>;

/**
 * POST /v1/layout: a change to the tabs and to how their panes stand, for everybody who looks at this PC. The list then
 * tells what it made. It is not to be sent again when no answer came: the list says whether it was done.
 *
 *   new_tab    a shell in a tab of its own, in that folder. Without one, herdr 1 starts it where it was set to
 *              (`terminal.new_cwd`: as a rule where the pane in front works), and herdr-core where the workspace works
 *   split      a shell right of or under a pane, on herdr 1 again where that was set to, on herdr-core and as a rule in
 *              the folder of that pane. Each gets half
 *   close      ends the program in a pane, close_tab all those in a tab. Not done where others would end with them, as
 *              far as the runtime tells: herdr-core knows nothing of one on a machine it has lost, and neither checks
 *              again as it closes, so what happens in that same moment is not seen
 *   name       what a pane is called; "" gives it back the name it had by itself
 *   place_tab  a tab goes before another one of its workspace; null: behind them all
 *   order_workspaces  the workspaces stand in this order; one that is not named, after them
 *   to_workspace  a pane goes into a tab of its own in another workspace, with what runs in it. The name of its tab goes
 *              along where it was alone there. The pane keeps its id
 *   bring      a pane of another tab comes right of the pane `beside`, and keeps its id too
 *   swap       two panes of a tab change places
 *   share      another share for one split of a tab. `path` leads to it: false for `first`, true for `second`
 *   alone      a pane gets all of its tab, or the others are shown again
 */
/** It is typed into a shell: no letter in it means anything there. */
const Resume = z.string().check(z.regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}$/));
/** One word that is no option; of what a shell reads only `[…]`, which is typed so that it does not. */
export const LaunchModel = z.string().check(z.regex(/^[A-Za-z0-9][\w.:/-]{0,199}(?:\[[A-Za-z0-9]+\])?$/));
/**
 * An agent to start in the new terminal, with a `permission` and an `effort` that `Agents` has for it, or to go on with an earlier conversation: `resume` of one of `Conversations`.
 * `first`: what it is told as it starts, only to an agent that `Agents` says takes it, and to no earlier conversation. What became of it answers a `Message` with the same `request`.
 */
export const Start = z.object({ agent: id, resume: z.optional(Resume), permission: z.optional(id), model: z.optional(LaunchModel), effort: z.optional(id), first: z.optional(z.object({ request, text: z.string().check(z.regex(/\S/), z.maxLength(20_000), /* no command line has room for one */ z.refine((text) => !text.includes("\0"))) })) });
export type Start = z.infer<typeof Start>;
/** Of the new workspace or tab, where somebody gave it one. */
const GivenName = z.optional(z.string().check(z.trim(), z.minLength(1), z.maxLength(80)));
export const Change = z.discriminatedUnion("do", [
  z.object({ do: z.literal("new_workspace"), folder: z.string().check(z.minLength(1)), name: GivenName, start: z.optional(Start) }),
  z.object({ do: z.literal("close_workspace"), workspace: id }),
  z.object({ do: z.literal("new_tab"), workspace: id, folder: z.optional(z.string()), name: GivenName, start: z.optional(Start) }),
  /** A checkout of `branch` as a workspace of its own: a new branch from `base`, or from where the main checkout is, or one that is there already. */
  z.object({ do: z.literal("new_worktree"), workspace: id, branch: z.string().check(z.trim(), z.minLength(1), z.maxLength(200)), base: z.optional(z.string().check(z.trim(), z.minLength(1), z.maxLength(200))), name: GivenName, start: z.optional(Start) }),
  /** Opens a checkout that is there, or answers where it is open. */
  z.object({ do: z.literal("open_worktree"), workspace: id, path: z.string().check(z.minLength(1)) }),
  /** Deletes the checkout at `folder`, which somebody was shown, and closes its workspace; the branch stays. With changes in it that is refused as `dirty`, but for `force`. */
  z.object({ do: z.literal("delete_worktree"), workspace: id, folder: z.string().check(z.minLength(1)), force: z.optional(z.boolean()) }),
  z.object({ do: z.literal("split"), pane: id, to: z.enum(["right", "down"]) }),
  /** `resting`: nobody was asked. It is done only where nothing is cut off or lost by it; else it is refused, and a `Cuts` is the code. */
  z.object({ do: z.literal("close"), pane: id, resting: z.optional(z.literal(true)) }),
  z.object({ do: z.literal("close_tab"), tab: id, resting: z.optional(z.literal(true)) }),
  z.object({ do: z.literal("name"), pane: id, name: z.string().check(z.trim(), z.maxLength(200)) }),
  z.object({ do: z.literal("name_tab"), tab: id, name: z.string().check(z.trim(), z.minLength(1), z.maxLength(200)) }),
  z.object({ do: z.literal("name_workspace"), workspace: id, name: z.string().check(z.trim(), z.minLength(1), z.maxLength(200)) }),
  z.object({ do: z.literal("place_tab"), tab: id, before: z.nullable(id) }),
  z.object({ do: z.literal("order_workspaces"), workspaces: z.array(id) }),
  z.object({ do: z.literal("to_workspace"), pane: id, workspace: id }),
  z.object({ do: z.literal("bring"), pane: id, beside: id }),
  z.object({ do: z.literal("swap"), pane: id, with: id }),
  z.object({ do: z.literal("share"), tab: id, path: z.array(z.boolean()), share: z.number().check(z.gt(0), z.lt(1)) }),
  z.object({ do: z.literal("alone"), pane: id, on: z.boolean() }),
]);
export type Change = z.infer<typeof Change>;
/** What an agent that would end with a pane does: it works; it waits for an answer; nobody can say; something it started goes on, or it is to go on by itself; its conversation is not among the earlier ones that `GET /v1/conversations` finds. */
export const Cuts = z.enum(["works", "asks", "unknown", "goes_on", "not_found_again"]);
export type Cuts = z.infer<typeof Cuts>;
/** A checkout of a repository, the main one first. `gone`: its folder is not there any more. `open`: the workspace that is on it. */
export const Worktree = z.object({ path: z.string(), branch: z.nullable(z.string()), detached: z.optional(z.literal(true)), gone: z.optional(z.literal(true)), open: z.optional(id) });
export type Worktree = z.infer<typeof Worktree>;
/** GET /v1/worktrees?workspace= */
export const Worktrees = z.object({ worktrees: z.array(Worktree) });
export type Worktrees = z.infer<typeof Worktrees>;
/** What it answers: the pane it made. When it was not done, a `Failure` says why; with a status from 500 on, that nobody knows whether it was. */
export const Changed = z.object({ pane: z.nullable(id) });
export type Changed = z.infer<typeof Changed>;

/** `GET /v1/agents`: the agents a shell on this PC finds, and what each can be started with. `takes`: also a `name` and a `model`, which an older PC leaves out without a word, and so `first`, which it takes as it starts. `models`: `GET /v1/agents/:id/models` answers its `Models`. */
export const Agents = z.object({ takes: z.optional(z.literal(true)), agents: z.array(z.object({ id, name: z.string(), permissions: z.optional(z.array(id)), efforts: z.optional(z.array(id)), models: z.optional(z.literal(true)), first: z.optional(z.literal(true)) })) });
export type Agents = z.infer<typeof Agents>;

/** `GET /v1/conversations?folder=`: the earlier conversations of a folder, the newest first. `pane`: where it is open now. */
export const Conversation = z.object({ agent: z.object({ id, name: z.string() }), resume: Resume, title: z.string(), at: z.number(), pane: z.nullable(id) });
export const Conversations = z.object({ conversations: z.array(Conversation) });
export type Conversations = z.infer<typeof Conversations>;

/**
 * POST /v1/stopped: starts agents that `Pc.stopped` offers, each anew in its own terminal, or offers them no more. Each
 * is started once, whoever asks: `refused` says `why` and stays offered, and of one that is `unsure` nobody knows. A start
 * can take a minute, so a device asks for one after the other; `counted`: one of the same press has started already.
 */
export const Again = z.object({ restart: id, do: z.enum(["start", "leave"]), panes: z.array(id).check(z.minLength(1)), counted: z.optional(z.literal(true)) });
export type Again = z.infer<typeof Again>;
export const Begun = z.object({ panes: z.array(z.object({ pane: id, result: word(["started", "left", "refused", "unsure"], "unsure"), why: z.optional(z.string()) })) });
export type Begun = z.infer<typeof Begun>;

/**
 * What opens the WebSocket /v1/panes/:pane/terminal, in its address. Binary frames on it are the terminal's own bytes:
 * what it prints one way, what somebody types the other, a key, a report of the mouse and a paste in brackets each whole
 * in one of them. Text frames are the words below.
 *
 *   viewer         an id this viewer makes up and keeps while it shows the terminal, over every connection it needs for that
 *   seen           how many frames of the screen it has shown so far: the binary ones, `screen` and `shown`. It comes back
 *   mark           and what it was told with the last `here`: only then do both count the same
 *   columns, rows  what it has room for. `fit`: the terminal is to have that size, "always", or "alone": where nobody
 *                  else looks when it is opened, or once the last who had it on the same terms has gone, and as long as nobody
 *                  does on the PC itself. Without it no size is wanted.
 *                  `wish`: how often it has said another word on that (ViewerWord), as the last one may be lost with its
 *                  connection
 *   history        so many lines of what is above the screen, where whoever looks keeps them (herdr-core). herdr 1 keeps them
 *                  itself for all who look, and the wheel moves them there
 *   take           from whoever has the terminal open, where the runtime gives it to one only (`end`, "taken")
 *   watches        whoever looks may do no more than that, though the PC may that passes it on
 *   packed         whoever looks can read what is printed as a zstd stream
 *   behind         nobody is at its window: with "always" it takes the size from nobody, and whoever wants one has it before.
 *                  It gets it with "front" or the first that is typed there, or once the others have gone
 */
export const TerminalQuery = z.object({
  viewer: id, seen: z.optional(z.coerce.number().check(z.int(), z.gte(0))),
  mark: z.optional(z.string().check(z.maxLength(100))),
  columns: cells, rows: cells, fit: z.optional(z.enum(["always", "alone"])), take: z.optional(z.literal("1")), watches: z.optional(z.literal("1")), packed: z.optional(z.literal("1")), behind: z.optional(z.literal("1")),
  wish: z._default(z.coerce.number().check(z.int(), z.gte(0)), 0),
  history: z._default(z.coerce.number().check(z.int(), z.gte(0), z.lte(100_000)), 0),
});
export type TerminalQuery = z.input<typeof TerminalQuery>;

/**
 * What the server says there.
 *
 *   here    the first word. `goes_on`: what follows comes after the frames the viewer has seen; else a whole new screen
 *           comes, and frames are counted from 0. `typed`: so many of its bytes are typed, over all its connections. What it
 *           had sent beyond that is not, and is to be sent again. null: what the viewer knows is not of this server, as it
 *           is new or the server is. What had been sent may be typed or not, which only the person can tell from the
 *           screen, and bytes are counted from 0. `types`: whether this device may type and size it, or only look. `packed`:
 *           the bytes of all frames on this connection are one zstd stream, and each frame can be read when it comes
 *   typed   so many are typed by now
 *   screen  here begins a whole new screen of this size: the terminal was opened, or its size has changed. `yours`: it has
 *           it because this viewer wants it, and not because another one does or it had it before. `theirs`: another
 *           program on the PC holds it and gives it its size, which nobody here can change meanwhile
 *   shown   and here it is whole. A viewer shows it in one step, and nothing flickers
 *   end     the program is over; or the pane is not there; or somebody else has the terminal now. A connection that closes
 *           without this was lost, and the viewer comes back
 */
export const TerminalWord = z.discriminatedUnion("type", [
  z.object({ type: z.literal("here"), mark: z.string(), typed: z.nullable(z.number()), goes_on: z.boolean(), types: z.boolean(), packed: z.optional(z.literal(true)) }),
  z.object({ type: z.literal("typed"), bytes: z.number() }),
  z.object({ type: z.literal("screen"), columns: z.number(), rows: z.number(), yours: z.boolean(), theirs: z.optional(z.literal(true)) }),
  z.object({ type: z.literal("shown") }),
  z.object({ type: z.literal("end"), why: word(["exited", "gone", "taken", "ended"], "ended") }),
]);
export type TerminalWord = z.infer<typeof TerminalWord>;

/**
 * What a viewer says there.
 *
 *   seen   how many frames of the screen it has shown, as in the address. Once more than 256 KiB have come beyond what it has
 *          seen, nothing more comes until it has; and so much again where it was so far behind that a whole new screen begins
 *   size   what the viewer has room for now. The terminal gets that size too where it has the one of this viewer. With `wish`
 *          it is to have it from now on, whoever looks, until the viewer leaves or says "own", or another one that wants a
 *          size types, presses the mouse or says so. By looking alone, or by typing alone, nobody changes it
 *   own    this viewer wants no size any more
 *   alone  it wants the one it has only as long as nobody looks on the PC itself: for a viewer that nobody uses just now
 *   front  somebody is at its window now, which was "behind" when it connected
 *   there  asks a PC that has been quiet for long whether it is there. `typed` is the answer
 *   looks  the colours here and the pixels of a cell, for a program that asks: it is told those of who typed last, where
 *          the runtime knows how
 */
const colour = z.string().check(z.regex(/^#[0-9a-f]{6}$/i)), pixels = z.int().check(z.gte(1), z.lte(1_000));
export const ViewerWord = z.discriminatedUnion("type", [
  z.object({ type: z.literal("seen"), frames: z.int() }),
  z.object({ type: z.literal("size"), columns: cells, rows: cells, wish: z.optional(z.int()) }),
  z.object({ type: z.enum(["own", "alone"]), wish: z.int() }),
  z.object({ type: z.enum(["front", "there"]) }),
  z.object({ type: z.literal("looks"), text: colour, back: colour, cursor: colour, cell: z.tuple([pixels, pixels]) }),
]);
export type ViewerWord = z.infer<typeof ViewerWord>;

/**
 * GET /v1/files?path=&pane=: a folder's entries as this in JSON, a file as its bytes with its `ETag`, no file as JSON; a
 * path that begins nowhere is from the folder of the pane. `Allow` names PUT where the file may be edited from this pane.
 * `Range` asks for a part, as it must of a text too long to show (413), and `&download` for a file to keep. The type of a
 * text says how its letters are written; one that is not UTF-8 is a text only with `&letters=any`, and is not edited. With the `ETag` of a file or a folder as
 * `If-None-Match` the answer is a 304 while it is the same: for a folder, while the same names stand in it.
 *
 * Where there is none, `error.files` has what may be meant, ten at most: what is written so with its letters taken apart,
 * as a Mac does, or with `&named=`, the path as an agent wrote it, the files below the pane's folder that end in it;
 * `error.more` says that there are more of them. With `&meant`, as for a picture in a text, one that is alone is
 * answered itself.
 *
 * PUT, with the new text as the body, writes a file only with the `ETag` it was read with as `If-Match`, and answers its
 * new `ETag`; 412 says that it has changed since, and with which `ETag`: nothing was written. With `If-None-Match: *` it
 * makes an empty file, or with `&folder` a folder, and those on the way to it (201), or says that the name is taken (409).
 * `Allow` names PUT for a folder in which this may be done. A folder for new work is made without a pane, and `Allow` of one read without a pane says whether it may.
 */
export const Folder = z.object({
  /** Where it really is. */
  path: z.string(),
  /** Folders first, each by name; `cut`: there are more. */
  entries: z.array(z.object({ name: z.string(), folder: z.boolean(), size: z.number(), changed: time })),
  cut: z.boolean(),
});
export type Folder = z.infer<typeof Folder>;

/**
 * GET /v1/panes/:pane/changes: the files of the pane's Git repository that are not as in its last commit, or with
 * `?of=branch` as where its branch left the main one; what is not committed counts in both.
 *
 * With `?from=&path=`, and `&was=` for a renamed one, what changed in one of them since the commit `from`, as Git writes
 * it, in plain text. One that is `new` has no such text: all of the file is.
 */
export const Changes = z.object({
  /** The repository's folder, which every `path` begins in. */
  root: z.string(),
  /** null where no branch is checked out. */
  branch: z.nullable(z.string()),
  /** What the branch is compared with; null for the last commit. */
  main: z.nullable(z.string()),
  from: z.string(),
  /** By path. `new`: Git does not know the file yet. `now` is another one once the file is another one. The lines `added` and `removed`, null where Git does not count them. */
  files: z.array(z.object({ path: z.string(), was: z.nullable(z.string()), what: word(["new", "added", "changed", "renamed", "deleted", "conflict"], "changed"), added: z.nullable(z.number()), removed: z.nullable(z.number()), now: z.optional(z.string()) })),
  /** There are more. */
  cut: z.boolean(),
});
export type Changes = z.infer<typeof Changes>;

/** GET /v1/load: what the PC has to do now, null for what it cannot tell. Sizes are in bytes, `cpu` is from 0 to 1. */
export const Load = z.object({
  cpu: z.nullable(z.number()), cores: z.number(),
  memory: z.nullable(z.object({ used: z.number(), size: z.number() })),
  /** How many programs waited for a core, on average over 1, 5 and 15 minutes. */
  waiting: z.nullable(z.array(z.number())),
  /** When it was started. */
  since: time,
  disks: z.array(z.object({ path: z.string(), used: z.number(), size: z.number() })),
});
export type Load = z.infer<typeof Load>;

/**
 * GET /v1/notices?age=…: what whoever uses this PC ought to know, for the device that asks. `age`: for how many
 * milliseconds its page has been open. One that the PC knows as no device, only by its token or a login, hears of those let in since.
 *
 *   open      whoever reaches this address of it on its network can type into every pane: no device is paired and no token set
 *   devices   those that were let in and nobody has looked at yet. Somebody did, for every device, once their id went to today's
 *             POST /api/devices/joins/seen. `by`: the device it was allowed on
 *   waits     a Tailscale device that was removed here asks to be let in again. Only this PC's own window hears of it,
 *             and answers it in today's Ovis
 *   relay     Ovis's relay lets this PC's devices in no longer, or will not `from` then on: nobody is signed in on this
 *             PC, its account does not have it, or has as many PCs or as much data as it may.
 *             "other": nobody can tell just now, and what was put away of it stays so
 *   version   a newer Ovis can be put on it, by who may type here. Whatever puts it on is asked for elsewhere
 */
export const Notices = z.object({
  open: z.optional(z.string()),
  devices: z.array(z.object({ id, name: z.string(), at: time, by: z.optional(z.string()) })),
  waits: z.optional(z.object({ id, name: z.string() })),
  relay: z.optional(z.object({ why: word(["sign_in", "not_listed", "pcs", "data", "other"], "other"), from: z.optional(time) })),
  version: z.optional(z.object({ id, name: z.nullable(z.string()) })),
});
export type Notices = z.infer<typeof Notices>;

/**
 * /v1/way: the way to this PC from any network, which only the app can go (next/connection). A PC that has none does not
 * have this path. GET: where it is now, one address for each relay it stands on; each is a secret and good until the
 * next answer, so the app asks again at every greeting. POST a WayKey, base64url of 32 bytes: from now on this device
 * comes in with that key too, with the rights it has, and the one it had before is out. That goes over any other way than
 * this one, and the app does it whenever it comes by another: a device that was linked to an account since is let in
 * only after that. A key belongs to one pairing and never to another one. An app that is paired anew makes a new one and
 * drops the old. 409: another device has this key, which the app keeps, as it may come in as that one again. 410: it was
 * that of a device that is gone, so the app drops it and brings a new one, once. 429: this device has brought too many.
 */
export const Way = z.object({ addresses: z.array(z.string()) });
export type Way = z.infer<typeof Way>;
export const WayKey = z.object({ key: z.string().check(z.regex(/^[\w-]{42}[AEIMQUYcgkosw048]$/)) });

// ── Alerts, of a device that does not show Ovis now ──────────────────────────────────────────────────────────────────

/** What a device speaks, as `en`. One that is newer than its PC may speak what that has no words for: it hears English then. */
const language = z.string();
/** What a device wants to hear of. `long`: only of a turn that worked for a minute or more. `workers`: also of an agent whose finish another agent has heard of (`Pane.finish`). `off`: the PCs it wants to hear nothing of, each by its `server` or its name; one that leaves this out hears of the PC alone that it asks. */
export const AlertWishes = z.object({ questions: z.boolean(), permissions: z.optional(z.boolean()), finished: z.enum(["off", "long", "always"]), failed: z.boolean(), workers: z.optional(z.boolean()), off: z.optional(z.array(z.string())) });
export type AlertWishes = z.infer<typeof AlertWishes>;

/**
 * POST /v1/here, without a body: somebody uses Ovis on this device now. Said again every 30 seconds while that is so, as
 * alerts wait meanwhile. `?page=` tells the pages apart, by any word of their own: DELETE of the same address says that this
 * one is out of sight.
 *
 * GET /v1/alerts: the key to subscribe with (`applicationServerKey`). With `?endpoint=` of a device, `refused` tells that its
 * push service did not take the last alert to it, and would not take it later.
 */
export const AlertKey = z.object({ key: z.string(), refused: z.optional(z.literal(true)) });
export type AlertKey = z.infer<typeof AlertKey>;

/**
 * PUT /v1/alerts, what the browser's PushSubscription has, and again whenever something of it changes. 410: its push
 * service has given this address up, subscribe anew. DELETE /v1/alerts?endpoint= ends it. `over`: the device takes an alert back
 * when it is told that it is over; one that must show whatever it is sent leaves this out.
 */
export const AlertDevice = z.object({ endpoint: z.string(), keys: z.object({ p256dh: z.string(), auth: z.string() }), language, wishes: AlertWishes, over: z.optional(z.boolean()) });
export type AlertDevice = z.infer<typeof AlertDevice>;

/**
 * What a push carries, readable for the device alone. `call` replaces the one with the same `tag`. `pc`: its pane is on
 * that one of `Pc.others`. Its `buttons` answer the `question` with one option each, as by POST /v1/panes/:pane/answer;
 * there are some only where the text says all that it is about. `over` takes back the call with this `tag` and `mark`, as
 * it was answered elsewhere. `language` is for the device's own words.
 */
export const Alert = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("call"), language, tag: z.string(), mark: z.string(), pc: z.optional(id), pane: id, title: z.string(), text: z.string(), question: z.optional(id), buttons: z.optional(z.array(z.object({ option: id, label: z.string() }))), since: z.optional(z.number()) }),
  z.object({ kind: z.literal("over"), language, tag: z.string(), mark: z.string() }),
]);
export type Alert = z.infer<typeof Alert>;

/**
 * POST /v1/counts, what a page tells for the anonymous counts, by the names in counted.ts: what was used and shown there
 * since it told last; that it was `opened` or looked at again, on which kind of screen, as today's client names it; that the
 * notice of the counts was `seen` on it, by the number of its words; or that somebody turned them `off`. A device that may
 * only watch tells only the second, and hears a `since` of null. Every request that is counted says with `x-ovis-screen` from how wide a window it
 * comes, `narrow` (640 pixels at most) or `wide`; without it nothing of it is. `untold`: nothing is counted yet, as nobody
 * was shown the notice. `since` is null while nothing is counted, and another one after somebody turned the counts off:
 * what was used and shown goes with the one it was gathered under, and what a page has from before is not taken.
 *
 * POST /v1/alerts/opened: somebody tapped an alert that was sent under this `since`. One without it is not told.
 */
export const Told = z.object({ opened: z.optional(z.string()), used: z.optional(z.array(z.string()).check(z.maxLength(100))), shown: z.optional(z.array(z.string()).check(z.maxLength(100))), since: z.optional(z.number()), seen: z.optional(z.number()), off: z.optional(z.literal(true)) });
export type Told = z.infer<typeof Told>;
export const Tapped = z.object({ since: z.number() });
export const Counting = z.object({ untold: z.boolean(), since: z.nullable(z.number()) });
export type Counting = z.infer<typeof Counting>;

/**
 * POST /v1/late: a page got no answer from its own browser for `ms` milliseconds, and goes on without it, as with a
 * message that it cannot write down. The PC writes it into its log, since nobody sees the one of a phone. What it waited
 * for: the `store` of the device, to `read` a file, to `draw` a photo smaller, or the `parts` of these screens that send files.
 */
export const Late = z.object({ what: z.enum(["store", "read", "draw", "parts"]), ms: z.int() });
export type Late = z.infer<typeof Late>;

/** Every refusal of a request, with an HTTP status that fits. `message` is for a person, in English. */
export const Failure = z.object({ error: z.object({ code: z.string(), message: z.string(), files: z.optional(z.array(z.string())), more: z.optional(z.boolean()) }) });
export type Failure = z.infer<typeof Failure>;
