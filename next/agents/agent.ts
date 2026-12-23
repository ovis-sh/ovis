/**
 * All that is known about one agent program lives in its folder here, and nowhere else. The rest of next/ asks through
 * this shape, and does without what an agent leaves out: its terminal's text is the chat, and a question is answered in
 * the terminal.
 */
export interface Agent {
  /** The folder's name, which the protocol carries. */
  id: string;
  /** What a person reads. */
  name: string;
  /** The names herdr and herdr-core have for it, where they differ from `id`. */
  reportedAs?: readonly string[];
}
