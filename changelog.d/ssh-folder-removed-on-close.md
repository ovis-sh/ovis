### Fixed
- Closing the connection to an SSH PC could leave a `/tmp/herdr-ssh-*` folder behind when Ovis runs
  on a Bun older than 1.5. The folder is now removed again once ssh has ended.
