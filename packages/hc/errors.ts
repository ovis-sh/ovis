export class AdapterError extends Error {
  readonly code: string;
  /** Set when `terminal.run` already created a live pane before a post-launch snapshot or layout step failed. */
  readonly launchedPaneId?: string;
  constructor(code: string, message: string, options?: { readonly launchedPaneId?: string }) {
    super(message);
    this.code = code;
    if (options?.launchedPaneId !== undefined) this.launchedPaneId = options.launchedPaneId;
  }
}
