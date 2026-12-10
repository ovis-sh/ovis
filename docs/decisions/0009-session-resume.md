# D-0009: A session resumes inside its window without a new handshake

- Date: 2026-12-10
- Choice: A reconnect inside the resume window continues the session with no new handshake and no full repaint; a replayed or older generation is refused.
- Alternatives: A fresh handshake and a full screen on every reconnect.
- Reason: Phones drop connections often; a resume keeps the screen and costs one round trip instead of a repaint.
- Link: https://github.com/ovis-sh/ovis/pull/5986
