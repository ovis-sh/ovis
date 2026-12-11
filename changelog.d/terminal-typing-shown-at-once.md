### Added
- On a slow link (a relay, a PC far away) the letters you type at a shell prompt show at once, before the
  PC sends them back, with a faint underline until it does. It works only while the shell's line editor
  reads a line (bash 5.1 or later, zsh and fish, which turn on bracketed paste then), never at a password
  prompt outside it, and not in shells without bracketed paste. Settings > Terminal > Show typing at once:
  Auto (only on a slow link, the default), Always or Off.
