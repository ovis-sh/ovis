### Changed
- `ovis tui` now asks the PC's Ovis server before each write into a pane, so a browser drawing predictive echo in
  that pane is told first and sees the TUI's typing as someone else's. Where no server answers, the TUI types as before.
