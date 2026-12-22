### Fixed
- A message you were writing stays in its box, and a chat stays a chat, when Ovis restarts or one read
  cannot tell which herdr it reached. On Windows with herdr-core this emptied the box and closed the chat
  at every restart, so at every update. Text still goes to Recover unsent text when another herdr really
  took the other one's place, and Ovis now says so. (by @dudedagger42)
- A chat opened from a link or an alert no longer turns into the terminal while herdr reads no agent in
  the pane for a moment. (by @dudedagger42)
