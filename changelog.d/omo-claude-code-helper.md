### Fixed
- Chat no longer refuses a message to OmO with "the pane's terminal or agent session changed" while OmO runs its
  turns with Claude Code and herdr labels the pane `claude`. The send goes only to the OmO that holds the session
  on screen; a Claude Code that reads the terminal itself is still checked as before.
