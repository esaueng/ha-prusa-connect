### Fixed
- A printer that lost its token, for example at a factory reset, can register again and comes back as the same printer after you approve its new code. Until now the server refused it, and the printer showed "Server error".
- A printer whose code ran out after 24 hours can register again without a restart of the server.
- The log says when a printer asks to register again while its first code waits for a decision.
- A printer is no longer let in by an approval that failed with an error.
