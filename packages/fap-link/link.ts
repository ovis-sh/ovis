/**
 * The Link: the four functions every FAP caller reaches a host through (hello, call, subscribe, close), and the
 * JSON-RPC frames its pipe route carries, one object per line. Types only: this package holds no code and no
 * dependency, so the host's bridge and the web client name one contract and neither imports the other.
 *
 * Written from the public FAP spec, sisyphuslabs/fap at 4a91ea6 (MIT), docs/protocol/link.mdx: "A link is four
 * functions" and "Pipe frames". The host that answers runs in a process of its own; none of its code is here.
 */

export type Json = null | boolean | number | string | readonly Json[] | JsonObject;
export interface JsonObject { readonly [key: string]: Json }

/** The link versions a caller speaks; the host answers the one it speaks in `Hello.link`. */
export type LinkVersion = 1;

/** The host's access ceiling: a call whose op needs more is refused `scope_denied`, reason `access_ceiling`. */
export type AccessCeiling = "read" | "operate" | "full";
/** The most permissive preset a thread on that host may run with. */
export type PresetCeiling = "read-only" | "accept-edits" | "auto" | "full-access";

/** A host's answer to `hello`. */
export interface Hello {
  readonly link: LinkVersion;
  /** Every op the host answers; a call to any other is refused before it is sent. */
  readonly ops: readonly string[];
  readonly access: AccessCeiling;
  readonly preset_ceiling: PresetCeiling;
  /** Absent from a host older than the host id. */
  readonly host_id?: string;
  /** The event vocabularies its streams serve; absent means vocabulary 1 alone. */
  readonly vocabularies?: readonly number[];
  /** The commit the host's checkout is at. */
  readonly skill_head?: string;
}

/** What `hello` answers for a host from before the handshake. */
export interface LegacyHello { readonly legacy: true }

/** A refusal or failure: `code` is one of the spec's error codes, `details.reason` narrows it. */
export interface FapError {
  readonly code: string;
  readonly message: string;
  /** The call that fixes the problem. */
  readonly next_action?: string;
  readonly details?: JsonObject;
}

/** A call's answer: the op's own fields beside `kind: "ok"`, or the error. */
export type Result<T extends JsonObject = JsonObject> =
  | (T & { readonly kind: "ok"; readonly warning?: string })
  | { readonly kind: "error"; readonly error: FapError };

/** Whether a thread is named by its whole id (`exact`) or by a name or unique prefix (`bare`). */
export type Selector = "exact" | "bare";

export interface SubscribeParams {
  readonly thread: string;
  /** Start after this position; one more than the last `seq` seen resumes a lost stream. */
  readonly from_seq?: number;
  readonly from_turn?: string;
  /** Replay the events already stored. */
  readonly replay?: boolean;
  /** End with `idle` once no runner holds the thread. */
  readonly until_idle?: boolean;
  /** The event vocabulary to receive; the host lists what it serves in `Hello.vocabularies`. */
  readonly vocabulary?: number;
  readonly signal?: AbortSignal;
}

/** A subscription's first value: the events after it start after `seq`. */
export interface Cursor { readonly kind: "cursor"; readonly seq: number }

/** A thread event in the vocabulary the subscription asked for; its fields are the kind's own. */
export interface StreamEvent {
  readonly kind: string;
  /** Its position in the thread; absent on `idle`. */
  readonly seq?: number;
  readonly [field: string]: Json | undefined;
}

export type Delivered = Cursor | StreamEvent;

/** The four functions. After `close()` every call, `hello` and subscription is refused `device_unavailable`, reason `link_closed`. */
export interface Link {
  hello(): Promise<Hello | LegacyHello>;
  call(op: string, params: JsonObject, limits?: { readonly signal?: AbortSignal }): Promise<Result>;
  /** Yields the cursor first, then the thread's events. */
  subscribe(params: SubscribeParams): AsyncIterable<Delivered>;
  close(): Promise<void>;
}

// The pipe frames: JSON-RPC 2.0, one object per line. Ids are positive integers that increase on a pipe and are
// never reused; a subscription is known by its request's id. A line that is none of these, a key a frame does not
// list, an id that does not increase, a frame before `hello` or a second `hello` makes the host close the pipe.

export interface HelloRequest { readonly jsonrpc: "2.0"; readonly id: number; readonly method: "hello"; readonly params: { readonly versions: readonly LinkVersion[] } }

export interface CallRequest {
  readonly jsonrpc: "2.0";
  readonly id: number;
  readonly method: "call";
  readonly params: {
    readonly op: string;
    readonly params: JsonObject;
    /** Carried by thread_create, thread_send, thread_interrupt, harnesses, models and thread_receipt alone. */
    readonly env_given?: boolean;
    readonly env?: { readonly [name: string]: string };
    /** Carried by every op that names a thread, and thread_create. */
    readonly selector?: Selector;
  };
}

export interface SubscribeRequest {
  readonly jsonrpc: "2.0";
  readonly id: number;
  readonly method: "subscribe";
  readonly params: Omit<SubscribeParams, "signal"> & { readonly all_scope?: boolean; readonly selector?: Selector };
}

export interface CloseRequest { readonly jsonrpc: "2.0"; readonly id: number; readonly method: "close"; readonly params: Record<string, never> }

export type LinkRequest = HelloRequest | CallRequest | SubscribeRequest | CloseRequest;

/** Tops a subscription's window up by `n` events: a caller opens with 64 and tops up when 32 are left. */
export interface CreditNotification { readonly jsonrpc: "2.0"; readonly method: "credit"; readonly params: { readonly sub: number; readonly n: number } }
/** Drops a call's answer (not its work) or ends a subscription with no `end`. */
export interface CancelNotification { readonly jsonrpc: "2.0"; readonly method: "cancel"; readonly params: { readonly id: number } }

export type CallerFrame = LinkRequest | CreditNotification | CancelNotification;

export interface EventNotification { readonly jsonrpc: "2.0"; readonly method: "event"; readonly params: { readonly sub: number; readonly event: Delivered } }
export interface EndNotification { readonly jsonrpc: "2.0"; readonly method: "end"; readonly params: { readonly sub: number; readonly error?: FapError } }

/** `hello`'s reply carries `Hello`, `call`'s the call's `Result`, `subscribe`'s `{ sub }`, `close`'s `{}`. */
export interface ResultReply { readonly jsonrpc: "2.0"; readonly id: number; readonly result: JsonObject }

/**
 * Error replies: 1, the request failed on the host with an error of its own; 2, the host read it after its goodbye
 * and ran none of it (send it once more on a fresh pipe); 3, `hello` named no version the host speaks.
 */
export type ErrorReplyCode = 1 | 2 | 3;
export interface ErrorReply { readonly jsonrpc: "2.0"; readonly id: number; readonly error: { readonly code: ErrorReplyCode; readonly message: string; readonly data?: JsonObject } }

export type HostFrame = ResultReply | ErrorReply | EventNotification | EndNotification;
