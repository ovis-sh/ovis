### Fixed
- Adding a Windows PC over SSH says why it failed. When PowerShell did not run there, Ovis showed
  that `sh` was missing, which is so on every Windows PC, and showed it in unreadable characters
  where Windows is not in English. It now shows PowerShell's own error, in that PC's language.
