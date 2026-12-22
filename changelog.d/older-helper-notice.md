### Fixed
- The notice that an older Ovis helper is still running on a PC goes away once that helper is gone. It
  stayed until Ovis restarted. Ovis asks the PC again when it connects and when a page opens, and keeps
  the notice while the helper runs or the PC cannot say.
- The command in that notice stops the helper on a Mac also when copied from the page. The page drew two
  spaces in it as one, and the copied command then did nothing.
