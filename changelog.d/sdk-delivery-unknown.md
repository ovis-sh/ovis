### Fixed
- `@ovis/sdk` reports a write the host says may already have run (`delivery_unknown`, or any reply marked
  `prior_effect`) as `outcome_unknown` and not retryable, so `ovis sdk` and `ovis mcp` no longer tell a
  caller it is safe to send it again. Read the thread first.
