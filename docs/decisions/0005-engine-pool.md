# D-0005: Eight terminals per terminal engine instance

- Date: 2026-12-10
- Choice: Terminals take their engine from a pool: at most 8 share one WASM instance, and a ninth starts another.
- Alternatives: One instance per terminal; one instance for every terminal.
- Reason: One per terminal costs memory with many panes; one for all lets a single trap restart every terminal. A trap now restarts only its own instance's terminals.
- Link: https://github.com/ovis-sh/ovis/pull/5841
