### Fixed
- The agent browser does not take over the account of the computer, as Microsoft Edge would by itself
  in a new profile. Where Ovis opens web pages in Edge, that has a new profile of its own now: sign in
  to your sites there once more. The page's panel says so until somebody has read it. The profile from
  before is not deleted, and no browser of Ovis uses it any more: it is the folder `agent-browser` in
  Ovis's state folder.
