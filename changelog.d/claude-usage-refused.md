### Fixed
- A Claude usage request refused with HTTP 403 while the CLI's token is still valid no longer shows
  "Sign-in expired" or asks to sign in again; the last numbers stay, the read is reported as failed,
  and Claude's status-line fallback can still be offered.
