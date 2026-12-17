### Added
- An agent in an Ovis pane can hand a task to the agent in another pane, or to one it starts in a new
  tab, then follow its state (accepted, working, waiting for approval, done, failed), read the
  result, cancel it and take it back (`sessions.delegate`, `sessions.delegations`,
  `sessions.cancel_delegation`, and the ovis-workspace skill). The host pins the target's
  conversation and sends each task once per key; a cancel interrupts a running task at most once,
  only while the pinned agent still runs it. Chat shows each task as a small card on both panes,
  with a link to the other pane and Cancel. Ovis refuses a task back to its delegator and leaves a
  delegated task's approvals to its person. Codex, Claude Code, Pi and OpenCode take tasks; any
  other pane, or one with no confirmed conversation, takes none: use its Terminal.
