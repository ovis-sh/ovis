# D-0007: A session resumes inside its window without a new handshake

- Date: 2026-12-10
- Choice: When both ends support it, a reconnect inside the resume window continues the session with no new Noise handshake and no full repaint; a replayed or older generation is refused.
- Alternatives: A fresh handshake and a full screen on every reconnect.
- Reason: Phones drop connections often; a resume keeps the session's keys and screen instead of starting over.
- Link: https://github.com/ovis-sh/ovis/pull/5986
