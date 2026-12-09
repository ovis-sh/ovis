### Changed
- Agent tool calls across the hub socket, MCP server, HTTP `POST /api/fap`, WebSocket
  `fap-events`, remote-PC calls, and `ovis agent` CLI now speak official FAP (`fap`) natively
  without the intermediate `fap/1` translation layer.

### Removed
- Removed the legacy `ovis-harness/0` and proprietary `fap/1` contracts, legacy `agent_*` MCP tool
  aliases, and legacy `ovis agent <verb>` CLI aliases in favor of native FAP calls (`thread_create`,
  `thread_send`, `thread_read`, `thread_interrupt`, `thread_close`, `ovis agent call <op>`, and
  `ovis agent events`).
