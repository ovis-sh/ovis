# D-0002: Structure records are ceilings, lowered by a daily job

- Date: 2026-12-10
- Choice: Each record under `scripts/ratchets/` is a ceiling a pull request may stay under; only the tighten job lowers it.
- Alternatives: Exact-match records that every pull request rewrites.
- Reason: With parallel lanes, exact records made every pull request fight over the same files; a ceiling lets each one pass on its own.
- Link: https://github.com/ovis-sh/ovis/pull/5962
