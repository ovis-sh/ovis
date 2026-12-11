### Fixed
- On herdr-core, an arrow, Home or End key pressed right after typing no longer waits about 3 seconds once the
  terminal view has caught up after falling behind on output.
- On herdr-core, pasted or typed text that contains `ESC [ I` or `ESC [ O` reaches the program whole instead of
  losing those bytes as if the terminal had reported a focus change.
