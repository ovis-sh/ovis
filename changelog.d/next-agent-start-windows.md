### Fixed
- On Windows with herdr 1, New work in the new screens starts the agent again. The new terminal opened, but Ovis took
  it for a broken one, as its shell was not running yet, and started nothing in it.
- On Windows, the first message you write in New work now goes to the agent as it starts, from PowerShell too. It used
  to stay behind as not delivered.
- On Windows, making a file under the name of another file now says that something of this name is there already.
