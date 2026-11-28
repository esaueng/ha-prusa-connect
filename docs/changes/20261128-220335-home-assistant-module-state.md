### Changed
- The API refuses to enable a second record database. The server keeps conflicting databases stopped at startup.

### Fixed
- The Home Assistant app uses `resources.db.records` with `/data/prusa-connect/records.db` to resolve `501 core.resource/STATE_NOT_CONFIGURED` when no record database is declared.
