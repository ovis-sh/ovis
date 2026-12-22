### Fixed
- A Chat message, or the first prompt of a delegated task, is no longer refused or left in Claude Code's input box
  because Claude was redrawing its screen at that moment. Ovis looks again for up to a second. If Claude still shows
  something else, the same refusal comes up to a second later than before.
