### Fixed
- When Ovis does not trust the home folder of a Mac because of an access list entry for an account that no longer exists,
  or for a group with a space in its name, it now says so and gives the command that removes the list. It used to say
  that it could not read the folder's owner and permissions, and the command it named changed nothing. The same goes for
  the phone apps. Such an entry that only allows reading no longer stops the connection.
