### Fixed
- An SSH PC whose home folder is on an NFSv4 drive, as on many clusters, connects again. Since 0.5.17 Ovis refused it
  even when the folder was yours alone. Ovis checks the owner and the permissions there; it cannot see an access list on
  the drive that lets another account write, and the review of a new setup says so.
- When Ovis does refuse a PC's home folder, it says why and what helps: the permissions, another owner, a Mac's access
  list, or a folder it could not read. It no longer advises `chmod g-w,o-w ~` where that changes nothing.
