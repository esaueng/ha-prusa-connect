### Fixed
- [sdk] A module's store sends one write per key at a time, so the core keeps the newest value whatever order its answers arrive in. A refusal is reported, and the record put back as the core last answered, only for a key's newest write. `ModuleStore.loadError` says why the first read failed.
- [sdk] `ModuleStore.saving` is true while a write is on its way or waiting, so a page can ask before the tab closes. A waiting write is held only in the page, and closing the tab loses it.
