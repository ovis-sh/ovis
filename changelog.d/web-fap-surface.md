### Added
- Lazy-loaded FAP agent link thread surface (`FapThreadView`), thread directory and stream hooks
  (`useFapThreads` and `useFapThread`), and URL-driven activation (`?fap=1` / `?fap_thread=...`)
  that keep ordinary terminal and chat views free of eager agent-link loading and sockets.
- Read-only watch mode presentation, takeover write-lock hydration across remounts, draft
  preservation on `writes_held` send rejections, abortable mid-handshake socket teardown, race-safe
  terminal handoff selection, and silent cold replay of historical thread failures.
