### Fixed
- Sending a message to a busy Pi in Chat no longer shows the message twice while Pi waits to record
  it in its transcript. The pending "Sent to Pi · waiting for transcript" row is hidden while the
  in-timeline waiting bubble already represents that send, and still surfaces if confirmation
  degrades or after a reload without a timeline bubble.
