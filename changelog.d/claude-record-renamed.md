### Fixed
- A Chat message to Claude Code is no longer refused, or left in the input box without Enter, when Claude saves its own
  state in the same moment. It does so several times a turn, and once more when it names a new conversation, about when
  its first reply ends.
- The first message right after Claude Code starts is sent. Before, it could be refused because the conversation had
  "changed". While Claude is still starting, the message says so.
