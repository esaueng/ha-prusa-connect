### Changed

- The web app gives more of a phone's screen to your printers, jobs and files. A list no longer stands in a frame inside the page, and its filters fold behind one button beside the search, which shows how many are on.
- A printer card shows the temperatures and the material directly under the printer's name, and then the print. An idle printer's card no longer keeps an empty space for a print.
- The tabs of a printer, an extension and the server settings are one line that scrolls sideways. On a phone they took two rows.
- On a phone, a page inside a list shows one link back to that list above its title. The Edit and Wall view buttons of a dashboard and the Retired printers button are icons there.
- Pages in the light theme have lighter borders, and buttons, fields and cards share one rounder corner in both themes.
- [sdk] The theme in `@prusa/connect-ui` changes `--corner-sm` and `--corner-md` to 6px, makes the light `--border` lighter, and makes `--spacing-panel-padding`, `--spacing-panel-padding-mobile` and `--spacing-section-block` smaller. A module page that uses them changes its look with no edit.
- [sdk] `DetailTabs` with `segmented` no longer gives every tab the same width or wraps them into rows. The prop now only shows each tab's icon where there is room.

### Added

- [sdk] `Card` takes `density="listing"`, the panel for a list that has no frame on a phone. `ListingToolbar` takes `counts` and `countsActive`, for counts that filter the list when a person presses them.
