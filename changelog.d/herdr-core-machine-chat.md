### Fixed
- Chat shows the conversation of a Claude Code running on another machine of herdr-core (`hc machine
  add`), which said it had recorded none. It is read there through this PC's core, with nothing of
  Ovis installed on that machine (#4994).
- The model and effort of a Claude Code on such a machine can be picked in Ovis, not only in its
  terminal.
- Chat sends to a Claude Code on such a machine, through herdr-core's own send. Every message was
  refused with "This PC can't send to the selected conversation". A message for later (Alt+Enter)
  still cannot be kept for it.
