### Fixed
- When a site asks for a passkey on a page beside an agent, as Google does in its sign-in window, you can
  press "Try another way" there again. Chrome asked for the passkey in a box of its own that the page's
  picture never showed, and ignored every press and key until it was closed. Pages that agents use no
  longer bring up that box, also in your own Chrome, so sign in there with a password or a code instead.
- For agents: `browser.hand_over` answers with the `target_id` of the window that it handed over, and no
  longer with that of the page behind it. Where that is stays hidden while the person has the page.
