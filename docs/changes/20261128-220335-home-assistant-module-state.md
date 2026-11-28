### Fixed
- Home Assistant fixes module state error `501 core.resource/STATE_NOT_CONFIGURED` by setting `resources.db.records` to use `/data/prusa-connect/records.db` when no record database is declared.
- The API refuses to enable a second record database. Module state continues to use the active database.
