### Fixed
- On Windows, direct-mode SSH port forwards now write `ssh`'s stderr to a private temporary file instead of a Bun pipe
  so bind failures are detected even when Windows `ssh.exe` hangs without exiting, cleanly stop the lingering process,
  and retry up to 3 times on a fresh local port before failing.
