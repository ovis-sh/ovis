### Fixed
- On supported local herdr-core launches, Chat can identify a Codex thread resumed from Earlier
  sessions even when no answer is visible in the terminal.
- Chat repairs missing Codex reply chunks when the managed server supplies the completed answer,
  then hands the preview over to the saved conversation.
- After a host restart, Chat can reconnect to the same live managed Codex terminal and show
  replies saved while the host was away.
