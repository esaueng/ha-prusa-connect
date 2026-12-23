# Changelog

What changed in this module, newest first. The top heading is the version
`module.yaml` declares and the version this process reports to the host, and
`changelog_test.go` fails when the three differ.

## 0.27.1 - 2026-12-23

### Changed

- Linting takes postcss-selector-parser 7.2.1 with the fix for GHSA-67xj-gfww-g738, and Storybook takes es-toolkit 1.54.0 for GHSA-mc5p-3gj7-h877. Nothing on the page changes.

## 0.27.0 - 2026-12-22

### Added

- A STEP and an OBJ file in Storage show a picture of the part, as an STL does. Their page gives its size, with the bodies of a STEP file or the triangles of an OBJ. This works with no slicer installed.

### Fixed

- A STEP assembly from Shapr3D is added to the build plate, with each part where the assembly places it. The plate refused it with `unsupported STEP entity: MAPPED_ITEM`.

## 0.26.0 - 2026-12-22

### Added

- An STL in Storage shows a picture of the part, in the list and on its page. The page also says the size of the part and how many triangles it has.

## 0.25.0 - 2026-12-22

### Added

- The page of an STL, a 3MF or a STEP file in Storage has a tab **Slices and prints**. It lists each slice of the model with its printer, material and time, and each print that ran one of them, on any printer. A slice leads to its G-code and a print to its page.
- A job records the models its plate was put together from, as `models` in the body of `POST /jobs` and in the job. `GET /jobs?file=<storage>:<path>` lists only the jobs sliced from one file. Jobs of an older version name no models, so a model sliced on the plate then shows no slices.
- A job says when another job wrote over its G-code, as `replaced_at`.

### Changed

- The body of a request may have 32 KiB, up from 16.

## 0.24.0 - 2026-12-22

### Added

- Models of the storages are added from the build plate, several at once, with **Add** and **From Storage**.
- **Slice** has a button of its own beside **Print**, and a card on the plate shows the progress of a print just started and leads to the printer's page.
- A printer whose last print has ended takes the next one, once you say that its bed is clear.
- Several selected parts are scaled together, and a turn by 90° is one press.

### Changed

- The Slicing page is laid out as one path to a print. The tools stand at the start of the plate, the print settings at its end, and a bar under it says what stops the print and holds Slice and Print.
- **Open in slicer** is the first action of an STL, a 3MF and a STEP file in Storage. **Slice** on a 3MF is now named **Slice without opening**, and an STL no longer has it.
- A model opened from Storage no longer replaces the plate kept from the last visit. The page asks whether it joins the plate or starts a new one.
- A print goes on when its page is left for another page of the app. A notice there says so and can take it back until the file goes to the printer.
- The files of a sliced plate go to a folder named `Sliced`, and its G-code is named after the model, without the digits that tell two plates apart.

### Fixed

- The page opened for a printer that reports no bed, so every part counted as outside. It opens for one with a known bed, and stays with it.
- A part added before the bed was known stood in the bed's corner, and a part a full bed had no room for stood on another one.
- Another preset kept the settings changed over the last one. They are set aside, and one press puts them back.
- Undo back to a plate that was sliced finds its slice again.

## 0.23.0 - 2026-12-22

### Added

- A PrusaSlicer the machine already has is found when the module starts, with no `local_binaries` setting. The module looks where a Debian, Ubuntu or Arch package puts it, in `/Applications`, and in `C:\Program Files\Prusa3D`.

## 0.22.2 - 2026-12-20

### Changed

- The page is built with Vite 8.3.7, which fixes GHSA-p4f5-76q4-ffq7 (CVE-2026-140097) in the development server. What the page does is unchanged.

## 0.22.1 - 2026-12-13

### Changed

- The page is linted with ESLint 10.16.0, which brings the patched cross-spawn and minimatch. What the page does is unchanged.

## 0.22.0 - 2026-12-13

### Fixed

- A reload of the Slicing page emptied the build plate. The browser now keeps the plate for the person signed in and puts it back as it was left: each part's place, rotation, scale, settings, modifiers and painting. It also comes back after a visit to another page. A page opened on a model from Storage starts from that model, unless the kept plate was opened on the same model.

## 0.21.4 - 2026-12-13

### Changed

- Built with Go 1.26.12 for GO-2026-7051 and GO-2026-7052.

## 0.21.3 - 2026-12-13

### Fixed

- When no PrusaSlicer 2 is installed, the preset pickers in Print settings now say so and point to the Slicers tab. They used to say that the printer matched no preset.

## 0.21.2 - 2026-11-30

### Fixed

- STEP files from SolidWorks with rational B-spline curves, such as McMaster-Carr parts, now import.

## 0.21.1 - 2026-11-29

### Fixed

- Prepare clears a failed Cancel request's error when a retry succeeds
- The settings drawer lets you delete unavailable personal presets and discard presets that could not be moved to the server. If a preset has already moved, the server keeps the saved version.

## 0.21.0 - 2026-11-29

### Added

- On a phone the Slicing page keeps the main tools in its tool row and puts the rest in More tools. It says that painting and the Advanced and Expert settings need a wider screen.

### Fixed

- A press on a part that was not selected went to the move handles that appeared under it, with a mouse or a finger. The part did not follow the drag, and now it does.
- The tools of the plate could not be reached with Tab once a model was added to an empty plate. They are now one stop of the tool row, and the arrow keys move between them.
- The settings drawer kept the focus where it was when it opened, and Escape did not close it. It now takes the focus, closes with Escape and gives the focus back to its button.

## 0.20.0 - 2026-11-29

### Changed

- The Slicing page takes an STL of up to 2,500,000 triangles and 128 MiB, and a plate of that many triangles in all. A 3MF or a STEP file keeps its bound of 300,000 triangles and 20 MiB.

### Fixed

- On a model of two million triangles, a hover, a press and a brush stroke answered in about 50 ms each, and 180 ms for a stroke step. They now answer in under a millisecond.
- Slicing a large plate held the page for up to a second and a half while it wrote the project. The view now keeps drawing while the project is written.

## 0.19.0 - 2026-11-29

### Added

- The Slicing page shows the stage and the percent of a running slice over the plate, from the server as they change, and its Cancel button stops the slice.
- Slice automatically, in the menu of the Print button, slices the plate on its own 1.5 seconds after it stops changing. A plate that changes during that slice cancels it, and a slice for a print or for the queue is never canceled this way.
- G-code sliced from the Slicing page carries the pictures of the plate that the printer shows in its file list and while it prints. Each picture has a size and a format that the printer preset's `thumbnails` setting names. A project that stores a PNG of each size under `Metadata/server-slicing/` gets them from any client, and `GET /presets` lists the sizes of each printer preset.
- `GET /jobs/{id}` takes `since` and `wait`, and answers once the job has changed since the revision a caller holds, so a page follows a running job without asking every second. A job names its `stage` and counts its changes in `revision`.

### Fixed

- A canceled job stopped the slicer, but a process the slicer was starting at that moment could survive. The job then ended five seconds late. A cancel now stops every process of the slicer, and a job is shown as ended only once its files are removed.

## 0.18.0 - 2026-11-29

### Added

- The Measure tool of the Slicing page measures between two picks on the objects: the distance, and the angle between faces or edges. It also gives the distance between parallel faces, and from a corner to a face's plane or an edge's line. A press near a corner or an edge snaps to it.
- Arrange can turn parts in steps of 45° to fit more on the bed, with Turn parts to fit in the Arrange menu.

### Changed

- Arrange places parts by the outline each one casts on the bed instead of its bounding box, so a part can stand in the corner of an L-shaped part. The overlap warning reads the shadow of each part's mesh too.

## 0.17.0 - 2026-11-29

### Added

- The Cut tool of the Slicing page cuts the selected object with a plane, at a typed height or dragged in the 3D view, level or tilted. It keeps the upper part, the lower part or both, closes each cut face, and lays the upper part on its cut face.
- A cut keeps the support and seam painting of every triangle the plane does not cut through, and the plate says how many painted triangles lost theirs. A mesh that is not closed is not cut.
- Split into objects and Split into parts, in the Arrange menu, split the selected object into the pieces of its mesh that do not touch. Each piece stays where it stood, with its painting and any hollow inside it.
- The transform panel mirrors the selected object across X, Y or Z, and the object keeps its support and seam painting.

## 0.16.0 - 2026-11-29

### Added

- The Slicing page moves, turns and scales the selected object with handles in the 3D view, as PrusaSlicer's Move, Rotate and Scale tools do. A drag snaps to 1 mm, 15° or 5 %, and to 0.1 mm, 1° or 1 % while Shift is held.
- A panel at the right of the plate takes a typed position and a turn about X, Y or Z in degrees. It also takes a scale in percent or in millimetres, on every axis or on one axis alone. A turn about X or Y puts the object back on the bed.
- Redo makes again each change Undo took back, from the button beside Undo, Ctrl+Shift+Z, ⌘⇧Z or Ctrl+Y.

### Changed

- A quarter turn with R keeps an object's height above the bed, and a scale keeps its lowest point where it was. Both put the object on the bed before.

## 0.15.0 - 2026-11-29

### Added

- The Slicing page paints supports and seams on the faces of an object with PrusaSlicer's brushes, a circle, a sphere and a smart fill, to enforce, block or erase. The Paint tool can shade the faces past the support threshold of the print settings, and the object list marks an object that is painted.
- A PrusaSlicer project opened on the Slicing page keeps the support and seam painting of its objects through moving, turning, scaling and Undo, and the plate is sliced with it.
- An object opened through a mirror is opened without its support and seam painting, and the import notes say so. It can be painted again on the plate.
- A stroke that would make the painting of one triangle longer than the server takes is refused, and the Paint tool says why.

## 0.14.0 - 2026-11-29

### Added

- A plate keeps the support and seam painting of its objects when it is sliced, and PrusaSlicer prints the supports and seams painted on it. A job whose painting PrusaSlicer would misread fails with `server-slicing/NOT_A_PROJECT`, and the message names the object and the triangle.

## 0.13.0 - 2026-11-29

### Changed

- The print settings of the Slicing page are a drawer at the right of the plate, with PrusaSlicer's Simple, Advanced and Expert modes. The material choice is a printer, a print and a filament preset. A printer of one tool is matched to its printer preset by the model and nozzle it reports.

### Added

- Advanced and Expert show PrusaSlicer's own settings, labels, tooltips, units and choices, grouped as its Print and Filament tabs are. A search finds any setting, and a changed setting is marked with a button that gives the preset's value back.
- Save the changes as a print or filament preset of your own, and rename it, delete it or go back to the vendor's preset. The server keeps your presets for you alone, at most 32.
- `GET /user-presets`, `PUT /user-presets/{id}` and `DELETE /user-presets/{id}` read and change the caller's own presets. The client names each preset, so a save sent again is the same save, and a deleted preset is not made again.

### Fixed

- Adding a setting to an object no longer needs the other objects unselected first. The settings shown are those of the object pressed last.

## 0.12.0 - 2026-11-29

### Added

- A job may name a printer, a print and a filament preset with `presets` in the body of `POST /jobs`, and change their settings for that job with `overrides`. The presets come from the vendor bundle of the installed PrusaSlicer 2, and a print or filament preset fits a printer exactly when PrusaSlicer says it does.
- `GET /presets` lists the printer presets, `GET /presets/compatible` the print and filament presets that fit one, and `GET /presets/values` the settings a job may change. Each saved profile is offered as a printer, a print and a filament preset that together slice as the profile does.
- An override takes a number, a switch or a choice of a print or filament preset, checked against PrusaSlicer 2.9.2's definition. G-code, scripts, file names, notes and printer settings are refused.

### Fixed

- An object may set `support_material_contact_distance` and `support_material_bottom_contact_distance` below 0, as PrusaSlicer allows. The module refused it.

## 0.11.2 - 2026-11-28

### Fixed

- A slice fails if an object is missing from the G-code, even when an unescaped name makes the object metadata unreadable.
- Imported 3MF objects keep the model config's volume order when all their volumes are solid.

## 0.11.1 - 2026-11-28

### Fixed

- Imported STEP models use smaller triangles where needed to make curved surfaces smoother.

## 0.11.0 - 2026-11-28

### Added

- The Slicing page lists the objects of the plate beside it, with their model part and modifiers. A row selects, renames, hides or deletes an object, and the list and the 3D view share one selection.
- An object can have its own layer height, infill, infill pattern, walls, top and bottom layers, supports and brim.
- A box, cylinder or sphere added inside an object works as a modifier, a negative volume, a support blocker or a support enforcer. It is drawn see-through in its type's colour and moves and scales like a part. Undo takes back each change.
- The plate is sliced as a 3MF project with one object per part, so each object keeps its settings and modifiers, and a printer can cancel one object. The Preview names each labelled object.
- A PrusaSlicer 2 project brings its modifiers, negative volumes, support tools and object settings onto the plate. An object of several solid volumes keeps each one with its own settings, and the volumes keep their order, so a negative volume cuts the same volumes as in PrusaSlicer.

### Fixed

- Save STL lists the storages that take an STL, with or without G-code, and slicing the ones that take a 3MF project and G-code.

## 0.10.0 - 2026-11-28

### Added

- A job may slice a 3MF project with a saved profile. Each object and each of its parts keeps the settings the project gives it in `Slic3r_PE_model.config`, over the profile and the job's `settings`. The G-code labels every object with `M486`, so a printer can cancel one object.
- A project sliced with a saved profile takes no print, filament or printer setting, bed or custom G-code of its own: the slicer reads a copy of its objects alone. A project that marks an object as not to print is refused, and a job whose G-code leaves an object out fails and names it.
- A setting of an object or a part that PrusaSlicer does not read there, or a value it does not read, fails the job with `server-slicing/SETTING_INVALID` before the slicer runs. The message names the object and the setting. The list of settings is generated from the definitions of PrusaSlicer 2.9.2.

## 0.9.0 - 2026-11-28

### Added

- Preview the G-code of a sliced plate in the Slicing workspace, layer by layer and move by move, coloured by feature, speed, height, width, fan, temperature, volumetric flow or tool. Slice only and Print open the Preview, and a plate changed after its slice is marked out of date with an offer to slice again.

## 0.8.3 - 2026-11-28

### Fixed

- When files added together cannot be opened, one line on the build plate says how many, and Show lists each file and why. The alert stays in the upper half of the plate, and Dismiss closes it.
- A file that cannot be added now says why, such as a damaged 3MF, a 3MF with no 3D model or only modifiers, or an empty STL. A file over an import limit names only that limit.
- A 3MF file stored with ZIP64 records, as Bambu Studio saves it, opens on the build plate. It was refused as an invalid model.
- The Undo button of the build plate is named Undo for screen readers.

## 0.8.2 - 2026-11-28

### Fixed

- The workspace now keeps the printer you chose and each printer's print settings, and the listings keep their columns and view, which earlier versions never saved. If the printer or its settings cannot be saved, the workspace says so.
- Print, Add to queue and Slice wait until your printer and settings are loaded. If you close or reload the tab while one is still being saved, the browser asks first.

## 0.8.1 - 2026-11-28

### Fixed

- A print or queue entry stops before its next request when the plate or printer changes during the upload or the job's creation, and that request is not sent again. Once the print or the entry is sent, the page reports the server's answer, even if the printer changed meanwhile.
- A drag that ends where it began, or R pressed while the button is still down, no longer adds an Undo step that changes nothing.

## 0.8.0 - 2026-11-28

### Added

- Add a STEP file (`.step` or `.stp`) to the build plate, or open one from Storage with **Open in slicer**. The browser meshes its solids in millimetres at a tolerance you can change, as one part.

## 0.7.0 - 2026-11-28

### Added

- Add a sliced plate to a busy printer's queue. Install the Print queue module and approve the call from Server slicing to use it.
- If the Print queue cannot be reached, retry the check from the Slicing page.
- Slicing checks queue access and the plate again before adding a print, including when you try again after a failure.

## 0.6.0 - 2026-11-28

### Changed

- The Slicing page opens on the build plate. The PrusaSlicer versions, the jobs and the API are reached from its ⋯ menu, and their addresses are the same.

### Added

- The build plate holds several parts. Select, move, rotate, scale, lay flat, arrange, copy and remove them, and undo each step. A part outside the print volume turns red and stops the print.
- Choose a printer for the plate. The bed takes the printer's size, and Print slices the plate and starts it on an idle printer, with the print time once the plate is sliced. Layer height, material, supports, infill, walls and brim are kept for each printer.

- An STL job may change the layer height, the infill, the walls, the supports and the brim of its saved profile, sent as `settings` in `POST /jobs`. `GET /slicers` lists what each saved profile prints with under `prepare_settings`.

## 0.5.0 - 2026-11-28

### Added

- Open a 3MF in Prepare and move, rotate or scale its objects together. Prepare keeps their positions from the file and slices them with the selected profile.

## 0.4.0 - 2026-11-24

### Added

- Prepare an STL on a 3D build plate. Choose a saved profile, place the model and slice it into the selected storage.

## 0.3.0 - 2026-11-24

### Added

- Slice STL files from Storage with a saved PrusaSlicer profile.

## 0.2.4 - 2026-11-21

### Fixed

- A project with a post-processing script, or with an output file name that has a folder in it, fails with `server-slicing/NOT_A_PROJECT` before PrusaSlicer runs. The message says which setting to clear. A project too large for the 3MF reader is checked too, and one whose settings are too large to check fails the same way.

## 0.2.3 - 2026-11-16

### Changed

- The job page's name moves from the monospaced face to the theme's sans face. The page sets it through the page trail's `sansPage` property, which replaces `monoPage`.

## 0.2.2 - 2026-11-16

### Changed

- `module.yaml` lists under `egress` every connection the module makes outside Prusa Connect, with why and what it sends.

## 0.2.1 - 2026-11-16

### Changed

- `module.yaml` names the licence the extension is released under, OCL v1.1 + Micro v1 + NoSaaS v1 + SWAtt v1.

## 0.2.0 - 2026-11-12

### Changed

- The module is named `server-slicing`, and its title is Server slicing. Its module path is `github.com/prusa3d/server-slicing`, so its namespace and its marketplace id are `com.github.aux.prusa3d.server-slicing`. The server sees it as a new module: install it again. The new install has a new data folder, so install the PrusaSlicer versions again there, and remove the old `slicer` module. The jobs of the old module stay in its data folder.
- Every error code starts with `server-slicing/`, so `slicer/OUTPUT_EXISTS` is now `server-slicing/OUTPUT_EXISTS`. A client that matches a code changes its prefix.
- The page is titled Slicing. Its address is the same.

## 0.1.10 - 2026-11-11

### Fixed

- The Slicers page explains how to get a build when PrusaSlicer publishes none for this system, and no longer only when the list is empty.

## 0.1.9 - 2026-11-11

### Changed

- Built with Go 1.26.11 for GO-2026-6859.

## 0.1.8 - 2026-11-09

### Added

- A job that stops with `slicer/OUTPUT_EXISTS` names the file that is there already under `error.existing`, as `storage` and `path`. A client that wants that output reads the name there and no longer works it out from the request.

## 0.1.7 - 2026-11-04

### Fixed

- The Slicer page carries a page title, and its tabs and its job and release lists look like the rest of Prusa Connect.

## 0.1.6 - 2026-11-04

### Fixed

- A search or a filter that matches nothing offers the way back to every row.

## 0.1.5 - 2026-11-03

### Fixed

- The API tab no longer shows the row of document links in the framed reference on a server reached over plain HTTP. Its `Core API` link opened a page that refuses to be framed.

## 0.1.4 - 2026-10-29

### Changed

- A slicer run is bounded by the memory budget the host gives the module, less 64 MiB for the module, shared by `max_jobs`. The `memory_mib` setting is gone. An install or an update drops it from the slicer's settings by itself. A slicer declared in `config.yaml` keeps the key and fails to start with `RESOURCE_PLUGIN_SETTINGS` until you delete it there. The module asks the host for 2560 MiB. The settings answer still shows `memory_mib` as the derived figure, read only.

## 0.1.3 - 2026-10-29

### Added

- The page of a 3MF project has a Slice button. It opens a dialog on the Slicer page for the bed, the kind of G-code and whether to replace a file of the same name. Sending it opens the job it queued.

## 0.1.2 - 2026-10-29

### Changed

- A position may turn its copy by a right angle, as `threemf.Arrange` places a copy that fits only turned.

## 0.1.1 - 2026-10-29

### Changed

- The API tab shows the module's routes in the core's API reference page, framed below the getting-started part, so they read the way the core's routes do. It keeps the address, the token scopes, the curl example and the reasons a job fails, and links to the reference on its own.

## 0.1.0 - 2026-10-27

### Added

- Slices a 3MF project from a storage, or one sent with the request, into G-code with the PrusaSlicer command line, and writes the G-code into a storage. A job slices the whole project, or one bed and some of its objects. It reports its progress, the print time, the filament and the pictures, and the objects a printer can cancel with the build item each came from.
- An administrator installs any PrusaSlicer release from 2.7.0 that GitHub publishes for the server's platform, or any version from a manifest of builds they host, and chooses the default. The release list is read from GitHub every six hours. Each download is checked against the SHA-256 GitHub publishes, and a release without one installs only when the administrator confirms it. Several versions are installed side by side, and a newer final release is announced but never installed by itself.
- A job may name positions instead of objects: copies of objects on the bed, as `threemf.Arrange` places them. The project's settings are kept, so an object prints twenty times from a project that holds it once.
- The G-code file name starts with eight characters of a hash of the path asked for, then the name asked for, at most 167 bytes in all. Outputs of one project then differ in their first six characters, so a printer that stores files on FAT keeps each one under its own short name.
- A project another program saved, such as an OrcaSlicer project, fails before the slicer runs, and the job names that program.
- The Slicer page lists the PrusaSlicer versions and the jobs the way the app's other lists do, one row each. A search and filters narrow the versions by channel, state and version line, and the jobs by state, slicer and project. A row opens a detail. A version shows the file it downloads, the SHA-256 it is checked against and the installed executable. A job shows its settings, its G-code, and the end of what PrusaSlicer printed when it failed. The address keeps the tab, the filters and the open row.
- The Slicer page has an API tab. It shows the address of this server, the scope a token needs for each route and a curl example that slices a project from start to end. Every route is listed with its parameters, an example answer and the codes it refuses with. The tab is drawn from the module's OpenAPI document, which now names the scope and the codes of each route.
