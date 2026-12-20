### Fixed
- Adding a Windows PC over SSH no longer fails with "Only Linux, macOS (x64 or arm64) and Windows
  (x64) PCs are supported." when its setup script is long: a PowerShell script past 4 KB now goes to
  the PC by sftp and runs from that file, as cmd.exe refuses a command line of 8191 characters or
  more and a shared SSH connection on macOS can fail to start one near 8 KB.
