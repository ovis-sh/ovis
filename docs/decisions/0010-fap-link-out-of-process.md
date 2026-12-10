# D-0010: omo-harness runs as a child behind a typed Link

- Date: 2026-12-10
- Choice: The host starts omo-harness's `link serve` as a child process and talks to it over the Link types in `packages/fap-link`.
- Alternatives: Vendor omo-harness source into the host.
- Reason: No outside source to keep in step, and the Link package has no runtime dependencies, so the web side can import its types alone.
- Link: https://github.com/ovis-sh/ovis/pull/5839
