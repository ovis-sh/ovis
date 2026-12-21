### Added
- The `ovis-workspace` skill explains how one agent coordinates several workers: a worktree and pull request per code
  task, a brief and report file, watching them together, and cleanup. Read it with `ovis sdk guide worktrees`.

### Fixed
- Switching the model of a new Claude Code tab on herdr-core no longer reports a failure after the switch worked.
- A model or effort change that was sent but not confirmed now answers `outcome_unknown` instead of
  `model_change_failed`, so a script does not take it for a refusal.
- `ovis sdk list` and `ovis sdk describe` accept `--url` like `ovis sdk call`.
