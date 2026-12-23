### Fixed
- A message sent from Chat no longer goes into the editor that Codex, Claude Code or Hermes opened in the terminal
  with Ctrl+G, or into another program the agent opened there and waits for. It used to be typed into that program,
  from Codex with Enter as well, and the page could say it was sent. Now nothing is typed: Send says the agent waits
  in the terminal and your text stays in the box, and a queued message goes by itself once the program is closed.
  This works for agents on the Linux PC that Ovis runs on. On other systems it covers Codex's editor alone.
