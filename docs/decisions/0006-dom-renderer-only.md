# D-0006: The DOM renderer stays; WebGL2 is not shipped

- Date: 2026-12-10
- Choice: Terminals keep drawing through the DOM renderer; the WebGL2 renderer built for it was not merged.
- Alternatives: Ship WebGL2 on real GPUs with a DOM fallback.
- Reason: On an Apple M1 WebGL2 was about twice as busy as DOM at 1 pane and showed about half the frames at 50 panes, so it missed the bar it had to meet.
- Link: https://github.com/ovis-sh/ovis/pull/5851
