### Fixed
- The Home Assistant app keeps the server running during backups. Allow space for an extra copy of each SQLite database.
- The app retries temporary SQLite startup failures and sends a persistent Home Assistant notification if recovery fails.
