# D-0004: herdr-core is answered in process, not through an emulated socket

- Date: 2026-12-10
- Choice: On herdr-core the host answers herdr calls in its own process and listens on no herdr socket.
- Alternatives: Keep an adapter that serves herdr's unix socket API on top of herdr-core.
- Reason: The emulated socket was a second protocol to keep in step with nothing gained; a conventions rule now refuses a listener there.
- Link: https://github.com/ovis-sh/ovis/pull/5863
