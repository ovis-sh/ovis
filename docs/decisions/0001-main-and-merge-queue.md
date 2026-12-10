# D-0001: One main branch, merged through the merge queue

- Date: 2026-12-06
- Choice: Every change lands on `main` through a pull request and the merge queue, which runs the required checks on top of `main` before it merges.
- Alternatives: A `dev` branch released by tag; merging a green pull request straight into `main`.
- Reason: One branch keeps every lane on the same base, and the queue tests the exact commit that lands, so `main` gets a verdict per commit.
- Link: CONTRIBUTING.md
