### Added
- An agent in an Ovis pane can hand a task to the agent in another pane of the same PC, or to one it
  starts in a new tab, then follow its state (accepted, working, waiting for approval, done, failed),
  read the result, cancel it and take it back (`sessions.delegate`, `sessions.delegations`,
  `sessions.cancel_delegation`, and the ovis-workspace skill). Chat shows each task as a small card
  on both panes, with a link to the other pane and Cancel. Ovis refuses a task back to its delegator,
  sends one task once per key, and leaves a delegated task's approvals to its person. A pane with no
  confirmed conversation takes no task: use its Terminal.
