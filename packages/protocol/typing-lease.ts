/**
 * The typing lease (feature `typing-lease`, docs/terminal-input.md): a connection that wants to draw its own keys
 * before the pane echoes them holds the pane's lease, granted by the PC that owns the pane's attach, one holder per
 * pane. While it is held, any other Ovis writer's bytes wait at the PC's write gate until the holder acks a
 * `lease-revoke`, leaves, or the bounded wait runs out (then the PC ends the lease with `lease-end`, reason
 * `timeout`, and the bytes go). `seq` numbers each grant on the PC; a frame naming an older grant is ignored.
 *
 * Client -> server: `lease-request` asks for the pane's lease; `lease-ack` answers the revoke of grant `seq` (the
 * holder stopped drawing guesses first); `lease-release` gives grant `seq` back.
 */
export type LeaseClientFrame =
  | { type: "lease-request"; pane_id: string }
  | { type: "lease-ack"; pane_id: string; seq: number }
  | { type: "lease-release"; pane_id: string; seq: number };

/**
 * Why a lease ended without the holder giving it back: `refused` (asked for while another connection holds it, while
 * another writer's bytes wait or go, or by a connection that may not type into the pane), `timeout` (a revoke went
 * unanswered past the bound), `idle` (the holder typed nothing for a while), `ended` (it left the pane or stopped
 * typing into it).
 */
export type LeaseEndReason = "refused" | "timeout" | "idle" | "ended";

/**
 * Server -> client: `lease-grant` (this connection holds grant `seq`), `lease-revoke` (stop drawing guesses now, then
 * ack: another writer waits), `lease-end` (no lease any more; `seq` absent on a refused request).
 */
export type LeaseServerFrame =
  | { type: "lease-grant"; pane_id: string; seq: number }
  | { type: "lease-revoke"; pane_id: string; seq: number }
  | { type: "lease-end"; pane_id: string; seq?: number; reason: LeaseEndReason };
