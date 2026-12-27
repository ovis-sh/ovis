### Fixed
- On Windows with herdr 1, New work in the new screens starts the agent again. The new terminal opened, but Ovis took
  it for a broken one, as its shell was not running yet, and started nothing in it.
