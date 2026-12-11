### Fixed
- A managed Ovis (started by the herdr plugin or as a service) no longer writes into a state folder
  it will refuse: its launcher checks the folder first and stops with the reason and what to change
  when the folder is a link, belongs to another account, or another Ovis serving herdr-core holds it.
