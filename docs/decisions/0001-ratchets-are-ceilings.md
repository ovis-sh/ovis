# D-0001: Structure records are ceilings, lowered apart from pull requests

- Date: 2026-12-10
- Choice: Each record under `scripts/ratchets/` is a ceiling a pull request may stay under; a separate tightening script lowers it.
- Alternatives: Exact-match records that every pull request rewrites.
- Reason: With parallel lanes, exact records made pull requests conflict over the same files; a ceiling lets each one pass on its own.
- Link: https://github.com/ovis-sh/ovis/pull/5962
