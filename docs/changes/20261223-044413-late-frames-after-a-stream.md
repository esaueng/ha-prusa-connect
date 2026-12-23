### Fixed
- [sdk] A module that gives up a file write halfway keeps its connection to the server. The server could take the module's last message on that write for a broken protocol and stop the connection.
- [sdk] The server no longer keeps a small record in memory for some of the files a module reads, which stayed there until the module stopped.
