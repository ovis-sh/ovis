### Fixed
- The agent browser no longer takes over the account of the computer. From 0.5.18 on it could, where
  Ovis opens web pages in Microsoft Edge, as on Windows without Chrome: Edge signs a new profile in by
  itself with the account that you use on the computer, and uses it at Microsoft's sites. In Ovis, Edge
  has another profile now, without that account. Sign in to your sites there once more; the page's
  panel says so until somebody has read it. The profile from before is not deleted, and no browser of
  Ovis uses it any more: it is the folder `agent-browser` in Ovis's state folder, and you can delete it.
