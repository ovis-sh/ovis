### Fixed
- Approving what GitHub Copilot asks from Chat no longer fails with "The question on screen changed"
  while the same question is still there. Copilot blinks its logo and turns the marks of the tools it
  runs beside a question, and Ovis took each of those for a new question.
- Copilot's card shows only what Copilot asks, not the last lines of the terminal above it.
- "Yes, and don't ask again for these files" on a file change of Codex works from Chat where Codex
  runs on Ovis's own app server. It was refused with the same words.
- Answering a question Codex asks while it goes on working no longer fails now and then with "The
  question on screen changed". Codex counts the seconds it has worked, and when the count moved on while
  Ovis checked which conversation the terminal shows, Ovis took it for another screen.
