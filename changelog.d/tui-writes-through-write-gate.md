### Changed
- `ovis tui` now asks the PC's Ovis server before each write into a pane, so a browser drawing predictive echo in
  that pane is told first and sees the TUI's typing as someone else's. Typing accepted before a tab switch or quit
  still reaches the terminal first. Where no server runs, the TUI types as before; if the server stops answering,
  what was typed is not sent and the screen says so.
