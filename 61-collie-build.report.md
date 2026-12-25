# 61 Collie build report

## Plan

The first change is the server piece. It adds a small Claude stream-json channel, a persisted Collie folder, protocol entities and events, and one Collie conversation that uses the existing chat, question, message and stop paths. The channel keeps its input FIFO and append-only output file in the Collie folder. Its current session id and partial answer are held by the server while it runs, and the output file is reread after a server restart. The folder is created below the configured Ovis state folder, with a stable `.collie` directory for Ovis-owned files and a `MEMORY.md` file for later client work. Starting is lazy. The first message is the only action that starts Claude.

Files for the server piece are `next/protocol/v1-first.ts`, `next/protocol/v1.ts`, `next/server/channel.ts`, `next/server/chats.ts`, `next/server/questions.ts`, `next/server/list.ts`, `next/server/talk.ts`, and `next/server/index.ts`. Tests cover protocol decoding, channel input and stream-json output, no-start-before-message, partial text, questions and permissions, stop, and restart from the output file. A later client piece will lazy-load Collie screens after the Work/Collie switch so the normal `/next` load remains under the existing budget. Hand-over, memory editing and Codex are subsequent pieces and remain behind the server switch until sign-in is complete.

## Status

- Plan written before code.
- Server implementation: in progress.
- Client, hand-over, memory, Codex and sign-in: not started.
- Measurements and the honest channel-versus-terminal comparison: not run yet.

## A and B checkpoint

The server channel and the first Collie client are implemented in this worktree. The channel uses Claude stream-json through an Ovis-owned FIFO and append-only output file, starts on the first message, streams whole partial text as `live` events, maps questions and permissions to the existing cards, accepts answers and stop, and rereads its output after an Ovis restart. The protocol has a Collie entity, live events and a Collie call shape. The list now has a Work / Collie switch and a lazy Collie chat route. The normal list remains the default. The Collie chat is fetched only after its route is opened.

Checked on the remote test box. The focused server suite passed 32 tests and 108 assertions. A client build passed type checking for all `next` files. The built normal first load is 162,475 gzip bytes out of 164,000. `next/ways/run.ts collie` has no Collie way yet, so it walked 0 ways. The Collie route was kept lazy to preserve the first-load limit.

The production host does not yet create a Collie binding. Until the host wake-up lifecycle and sign-in are added, the Collie entity is available only to callers that pass a channel binding to `createNext`. This keeps the feature off by default. The next work is to create the persisted Collie shell pane on the first call, add the real `OVIS_COLLIE=1` host switch, and then wire hand-over and permissions.

## Lazy host lifecycle

`OVIS_COLLIE=1` now enables a persisted binding in the herdr host. No Collie pane or Claude process is created at Ovis startup. The first `POST /v1/collie` creates a hidden shell workspace under `Collie/collie`, starts the Claude FIFO command in that shell, and delivers the same first message. The channel then exposes its pane in the Collie entity while filtering the pane and workspace out of Work. A normal host with no switch remains unchanged.

The lazy lifecycle integration passed 2/2 tests. The focused channel, list and Collie suite passed 33/33. The first load after the lifecycle change was 162,491 / 164,000 gzip. The Collie way still has no browser way and was not walked.

## Verification note

The remote `UNIT_SHARD=next` run completed 5,537 pass, 9 fail and 3 skip across 282 files. The runner reported 9.23% CPU throttling. Eight failures were `next/server/writing.test.ts` 15-second timeouts. The remaining protocol inventory failure was caused by adding the Collie literal and Claude/Codex enum, and is fixed in `ba5d5de69e`. Its targeted test is 5/5. The writing failures are infra-suspect and need a clean, unthrottled rerun.
