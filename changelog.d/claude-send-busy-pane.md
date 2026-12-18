### Fixed
- A message sent from Chat to a Claude Code pane that is working is no longer left pasted in its
  input box without Enter, which refused every later send until the text was cleared in the
  terminal. The check before Enter now reads the box again for up to 1.5 seconds before it
  withholds the write; a draft that is not the message still withholds it.
