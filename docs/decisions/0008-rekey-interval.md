# D-0008: Each channel direction rekeys every 65536 records

- Date: 2026-12-10
- Choice: A protected relay channel rekeys each direction every 65536 records when the phone offers it.
- Alternatives: No rekey; a larger interval of 2^20 records.
- Reason: Long-lived sessions stop using one key for unbounded traffic, and the interval is small enough to be exercised in tests.
- Link: https://github.com/ovis-sh/ovis/pull/5855
