# D-0003: Apps and packages folders

- Date: 2026-12-09
- Choice: Programs live under `apps/` and shared code under `packages/`, as Bun workspaces with a dependency graph test.
- Alternatives: Keep the old top-level `server/`, `shared/` and `src/` roots; split into more packages (client, agent core, UI) at once.
- Reason: One layout makes who may import what checkable; the extra packages each had one consumer, so they wait.
- Link: https://github.com/ovis-sh/ovis/pull/5825
