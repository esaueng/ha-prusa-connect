# Server slicing

This module turns a 3MF project into G-code on this server, with the command
line of the public PrusaSlicer. A person, a page or another program on the
network asks for a job. The job names a project and where the G-code goes. The
project is in one of the server's storages, or it comes with the request. A
worker runs PrusaSlicer in a separate process and checks that it wrote a file.
For an STL file the job selects a saved PrusaSlicer profile. The module reads
the print time, the filament and the objects out of the G-code, and
writes the file into the storage. A printer then prints it like any other
file there.

The module ships two programs. This directory holds the Go program, which runs
the jobs and serves the routes listed below. `ui/` holds the browser bundle,
which draws the Slicing page. The page opens on a build plate. Its ⋯ menu leads to a list of the PrusaSlicer versions, a list of the jobs, and an API page drawn from `openapi.json`. Each operation there names the token scope it needs in `x-scope` and the codes it refuses with in `x-codes`. Its refusal responses are written from `internal/routes`, and `openapi_test.go` holds all of it to the routes.

## Links

| what | where |
|---|---|
| the rules of this module and its API | [ADR-20261026-ydf](../../docs/decisions/20261026-ydf-the-slicer-extension-slices-with-the-public-prusaslicer.md) |
| why it is named server-slicing | [ADR-20261112-ej7](../../docs/decisions/20261112-ej7-the-slicing-extension-is-named-server-slicing.md) |
| how a module writes a file into a storage | [ADR-20261026-c7m](../../docs/decisions/20261026-c7m-a-module-writes-a-file-into-a-storage.md) |
| how a project is read and rewritten | [ADR-20261026-w6a](../../docs/decisions/20261026-w6a-a-3mf-project-is-read-by-a-core-reader-and-one-dialect-per.md) |
| the PrusaSlicer releases | [github.com/prusa3d/PrusaSlicer/releases](https://github.com/prusa3d/PrusaSlicer/releases) |

## Commands

| command | does |
|---|---|
| `make -C extensions check EXT=server-slicing` | test both halves, pack a release, install it into a demo and slice a project with a stand-in slicer |
| `make test` | build, vet and test the Go half, in this folder |
| `SLICER_INTEGRATION=1 go test -run TestTheRealSlicer -v .` | install PrusaSlicer 2.9.6 and 3.0.0-alpha12 from GitHub and slice small projects with them, on macOS |
| `SLICER_INTEGRATION=1 SLICER_BINARY=<path> go test -run TestTheRealSlicerSlicesAPlate -v .` | slice two plates with objects that have their own settings, with a PrusaSlicer 2 on this machine |
| `SLICER_INTEGRATION=1 SLICER_BINARY=<path> go test -run TestTheRealSlicerPrintsThePaint -v .` | slice a plate with painted supports and seams, and check where the support and the seams print |
| `pnpm run check` in `ui/` | lint, type-check and test the browser half in Chromium |
| `pnpm run storybook` in `ui/` | draw every component of the page in every state |

| variable | required | default | description |
|---|---|---|---|
| `SLICER_INTEGRATION` | no | empty | `1` runs the integration test, which downloads about 280 MB |
| `SLICER_INTEGRATION_CACHE` | no | a temporary folder | where the integration test keeps the download, named by its SHA-256 |
| `SLICER_BINARY` | no | empty | the PrusaSlicer 2 executable the plate test runs |
| `SLICER_PLATE_OUT` | no | empty | a folder the plate test writes the projects it slices into |

| path | purpose |
|---|---|
| `main.go` | the handshake with the server, the settings, the wiring |
| `internal/catalog/` | the versions offered, the manifest format, and which GitHub asset fits this host |
| `internal/feed/` | the GitHub Releases API reader and the copy of its answer on disk |
| `internal/install/` | the download, the digest check, the unpacking and the installed versions |
| `internal/runner/` | one run of the slicer, with its bounds |
| `internal/gcodemeta/` | what a G-code file says about its print |
| `internal/thumbnails/` | the pictures of the plate, written into the G-code |
| `internal/modelview/` | the picture and the size of an STL, an OBJ and a STEP file in Storage |
| `internal/remus/` | the STEP reader of the server |
| `internal/project/` | the project prepared for one selection, with the reader of the threemf module |
| `internal/options/` | the settings an object and a part may change, generated from PrusaSlicer's config definitions |
| `internal/fixture/` | the small projects the tests slice |
| `internal/jobs/` | the queue, the workers and the record of each job |
| `internal/routes/` | the HTTP routes and their refusal codes |
| `ui/src/plate/` | the plate: its parts, settings, modifiers, painting and transform tools, Undo, the 3D view and the 3MF project |
| `ui/src/preview/` | the G-code reader and its worker, and the Preview's store and 3D view |
| `testdata/fake-slicer.sh` | the stand-in slicer the tests run |

## Configuration

| key | type | default | summary |
|---|---|---|---|
| `max_jobs` | int | `1` | How many projects slice at the same time. |
| `max_queued` | int | `16` | How many jobs may wait. One more is refused until a job finishes. |
| `timeout_minutes` | int | `30` | How long one slicer run may take before it is stopped. |
| `threads` | int | `0` | The threads one slicer run may use. 0 lets the slicer choose. |
| `max_project_mib` | int | `512` | The largest project a job takes, in MiB. |
| `keep_jobs` | int | `200` | How many finished jobs the module remembers. |
| `github_releases` | bool | `true` | Offer the PrusaSlicer releases that GitHub publishes, read from its API every six hours. |
| `github_token` | secret | `` | A GitHub token for reading the releases, which raises the limit of 60 requests an hour. |
| `manifest_url` | string | `` | An https address or an absolute path of a manifest of builds you host. Empty offers none. |
| `local_binaries` | list | `[]` | Absolute paths of more PrusaSlicer executables on this machine. One in the usual place is found without this. |
| `stl_profiles` | object | `{}` | Saved STL profiles. Each key names a profile and each value is the text of a PrusaSlicer config export. |

A PrusaSlicer the machine already has is found with no setting. The module
looks for the executable in these places when it starts:

| system | place |
|---|---|
| Linux | `/usr/bin/prusa-slicer`, where the Debian, Ubuntu and Arch packages put it |
| macOS | `/Applications/PrusaSlicer.app` and `/Applications/Original Prusa Drivers/PrusaSlicer.app` |
| Windows | `C:\Program Files\Prusa3D\PrusaSlicer` |

On Debian, `apt-get install --no-install-recommends prusa-slicer` is enough.
The program runs with no display. Name an executable in any other place, such
as `/usr/local/bin`, in `local_binaries`.

### Saved profiles for STL files

Select the printer, nozzle, filament and print settings in PrusaSlicer 2.x. Use
**File → Export → Export Config** to save them as one INI file. In **Settings →
Extensions → Server slicing**, enter its text as a value in the
`stl_profiles` object. For example, this command makes the JSON value for
one profile.

```sh
jq -Rs '{ "core-one-petg": . }' core-one-petg.ini
```

In **Storage**, choose **Slice** for an STL and select a profile. A REST
client sends the same name as `profile` in the job body or the upload
query. The default output name includes the chosen profile.

A job may change some settings of the profile for that job alone. It sends
them as `settings` in the body of `POST /jobs`. Each one it leaves out keeps
the profile's value.

| field | what it changes |
|---|---|
| `layer_height_mm` | the layer height, from 0.05 to 0.6 mm |
| `infill_percent` | the infill density, from 0 to 100 |
| `walls` | the perimeters of each layer, from 1 to 20 |
| `supports` | `off`, `build_plate` for supports that stand on the bed only, or `everywhere` |
| `brim_width_mm` | the brim, from 0 to 50 mm. 0 prints no brim |

`GET /slicers` answers what each profile prints with before a change, under
`prepare_settings`, with the material of its first extruder.

#### A 3MF project with a saved profile

A job may name a saved profile for a 3MF project too. The Slicing page sends
its plate this way. The project then holds the geometry: one object for each
part of the plate, where it stands, and its modifiers. The profile holds the
printer, the material and the print settings, with the job's `settings` over
them. The module also sets `gcode_label_objects = firmware`, so the G-code
labels each object with `M486` and a printer can cancel one object alone.

An object and each of its parts may change settings of their own, as
PrusaSlicer does. They are stored as `metadata` lines in
`Metadata/Slic3r_PE_model.config`, such as
`<metadata type="object" key="fill_density" value="40%"/>`. An object's own
setting wins over the profile and over the job's `settings`. The slicer is
given a copy of the project that holds its model files and
`Slic3r_PE_model.config` alone. The project's own print, filament and printer
settings, its bed, its custom G-code and its layer ranges are dropped. A
setting the profile leaves out takes PrusaSlicer's default and never the
project's value.

The support and seam painting on the triangles of a model part stays in the
copy, as PrusaSlicer writes it in `slic3rpe:custom_supports` and
`slic3rpe:custom_seam`. PrusaSlicer does not check this painting as it reads
it, so the module checks it first. A job fails with
`server-slicing/NOT_A_PROJECT` when the painting of a triangle does not read
as PrusaSlicer 2.9 writes it. It fails the same way when the painting of one
triangle is longer than 16 Mi digits, a safety cap far above any project's.
The message names
the object and the triangle. The painting of a modifier, a negative volume or
a support volume is left out of the copy, as PrusaSlicer never slices with it.

Every object of such a project is printed. A project that marks an object as
not to print is refused with `server-slicing/SELECTION_INVALID`. PrusaSlicer
leaves out an object that stands outside the profile's print volume. So the
module counts the object copies the G-code labels, and a job whose G-code
labels fewer copies than the project prints fails and names the objects.
PrusaSlicer gives the labels names of its own, so they are counted and never
compared. An object of modifiers alone prints nothing and has
no label.

PrusaSlicer stops reading a project at a setting it does not know. So before
the slicer runs, the module checks each setting of each object and part
against PrusaSlicer's own definitions. An object takes the settings of
PrusaSlicer's `PrintObjectConfig` and `PrintRegionConfig`. A model part or a
modifier takes those of `PrintRegionConfig` only, and a negative volume or a
support tool takes none. A value must have the kind and the bounds
PrusaSlicer gives it. A job that fails the check fails with
`server-slicing/SETTING_INVALID`, and its message names the object and the
setting:

```json
{"code": "server-slicing/SETTING_INVALID",
 "message": "the object \"Bracket\": fill_density is from 0 to 100, and the value is 140"}
```

The list of settings is generated from the `PrintConfig.hpp` and
`PrintConfig.cpp` of the PrusaSlicer 2.9.2 release tag, by
`go generate ./internal/options`, and `internal/options/table.go` names the
release and the digest of each file. A setting that a later release adds is
refused until the list is generated again from that release. A project sliced
with a profile is sliced whole, and its selection names no bed or item.

Profiles take a complete config for a filament printer. Clear any
post-processing scripts before exporting. Keep a PrusaSlicer 2.x binary
installed to run STL jobs with these profiles.

### Printer, print and filament presets

A job may name three presets in place of a saved profile, as PrusaSlicer
does: a printer preset, a print preset (the quality) and a filament preset.
The module reads them from the vendor bundle the installed PrusaSlicer 2
ships, `PrusaResearch.ini`. It finds the file beside the executable, or
unpacks it once from an AppImage into `bundles/` in its data folder. The job
is sliced by that same PrusaSlicer.

A preset may inherit from others, and the module resolves that as PrusaSlicer
does. A print or filament preset fits a printer when PrusaSlicer says it
does: the module evaluates `compatible_printers_condition` and
`compatible_prints_condition` the same way. A test compares its answers with
those of a real PrusaSlicer on every printer of the CORE One, MK4S and MINI.

| route | answers |
|---|---|
| `GET /presets` | the printer presets, the PrusaSlicer they come from and the bundle's version |
| `GET /presets/compatible?printer=<id>` | the print and filament presets that fit the printer, and its defaults |
| `GET /presets/values?printer=<id>&print=<id>&filament=<id>` | each setting a job may change, as the two presets set it |

Each saved profile of `stl_profiles` is offered as three presets too, a
printer, a print and a filament named `profile:<name>`. Chosen together they
slice exactly as the profile does. A vendor preset is named `vendor:<name>`.
A job names the three presets as `presets`, and the settings the person
changed over them as `overrides`:

```json
{"source": {"storage": "local", "path": "plates/bracket.3mf"},
 "presets": {"printer": "vendor:Original Prusa MK4S HF0.4 nozzle",
             "print": "vendor:0.20mm SPEED @MK4S HF0.4",
             "filament": "vendor:Prusament PLA @MK4S HF0.4"},
 "overrides": {"fill_density": "25%", "temperature": "220"}}
```

An override names a PrusaSlicer setting and gives its value as a PrusaSlicer
config writes it. The module takes a setting of a print or filament preset
that is a number, a switch or a choice, and checks the value against
PrusaSlicer's definition. It never takes text, which is where G-code, scripts,
file names and notes are, and never a setting of the printer preset, which
only an administrator changes. A job that names presets that do not fit
together, or a setting it may not change, is refused with
`server-slicing/INVALID`. A job names presets or a saved profile, never both.

The module keeps a person's own print and filament presets in
`user-presets.json` in its data directory. Each one is a base preset and the
settings changed over it. Only that person reads or changes it, and an
administrator sees none of them. A job never names one: the Slicing page sends
its base preset and its settings as `overrides`.

| route | does |
|---|---|
| `GET /user-presets` | the caller's presets, in the order they were made, and how many one person keeps |
| `PUT /user-presets/{id}` | save a preset under an id the client chose, or write over the caller's preset of that id |
| `DELETE /user-presets/{id}` | delete one of the caller's presets |

A preset is `{"kind":"print","name":"Strong","base":"<id>","values":{...}}`.
Its JSON is at most 8 KiB. Its base must be a print or filament preset of the
slicer a job with presets takes. Each value must be a setting of that kind a
job may change, and is checked as an override is. A vendor base while that
slicer's bundle cannot be read is refused with
`server-slicing/PRESETS_UNAVAILABLE`, which may pass.

The client names each preset, such as with a random UUID. A put of an id the
caller has no preset under makes one, answered `201`. A put of one the caller
has writes over it, answered `200`. So the same put sent again after a lost
answer makes nothing twice. A person keeps at most 32, and the module makes a
preset and counts the caller's presets in one step. The module remembers the
last 256 ids each person deleted, and a put of one is refused with `410`
`server-slicing/PRESET_DELETED`. A put with `?create=only` makes the preset or answers
the caller's own as it is, and writes nothing over it.

The Slicing page kept these presets in the person's module store before
0.13.0. The first time it reads the presets, it puts each one it finds there
as `moved-<old id>` with `?create=only`, so a late move changes no preset
edited since. It empties a record once the server has that id, or says it was
deleted. A refusal that may pass leaves the record for the next visit.
A preset the server does not take is left too, and the drawer says why. A
plate that chose an old preset is written over to choose it by its new id. A
plate that chose one deleted since takes its vendor preset again, and the
drawer says so.
[ADR-20261129-qy3](../../docs/decisions/20261129-qy3-presets-come-from-the-vendor-bundle-of-the-installed-slicer.md)
records these rules.

### Prepare a plate and print it

**Slicing** opens on the build plate of a printer. **Open in slicer** on an
STL, 3MF or STEP file in Storage opens the file there too, and **Slice without
opening** on a 3MF slices it as it is. The page is one path from a model to a
print. The row above the plate adds models and chooses the printer. The tools
stand at the start of the plate and the print settings at its end. The bar
under it slices and prints.

The row above the plate has, in order:

| control | does |
|---|---|
| **Prepare**, **Preview** | the plate, or the G-code it was sliced into |
| **Objects** | opens the object list, and counts the objects |
| **Add** | opens STL, 3MF and STEP files of this device, or chooses models in Storage. Files dropped on the plate are added too |
| **Undo**, **Redo** and the view | takes the last change back or makes it again, and looks at the plate from an angle or from above |
| printer | the printers you may see, with state, model, material and bed size. The plate takes the chosen printer's bed |
| print settings | opens and closes the settings drawer, and names the layer height, the material and the infill |
| ⋯ | the PrusaSlicer versions, the jobs and the API |

The page opens for a printer whose bed it knows, a free one if there is one,
and stays with it until you choose another.

The tools at the start of the plate:

| tool | does |
|---|---|
| **Move** | a part follows the pointer, and Shift-click adds it to the selection. Arrows over the selected part move it on one axis |
| **Rotate** | the rings over the selected part turn it about X, Y or Z. A turn about X or Y puts it back on the bed |
| **Scale** | the handles over the selected part scale it along one of its own axes, or the same on every axis from the middle |
| **Lay flat** | the flat face under the pointer lights up. A click turns the part so that face lies on the bed |
| **Cut** | a plane through the selected part, typed or dragged, level or tilted. **Cut** keeps the upper, the lower or both |
| **Paint** | paints supports or the seam on a part |
| **Measure** | picks a corner, an edge or a face, and gives the distance and angles between two picks |
| **Arrange** | arranges by outline, turning parts in steps of 45° to fit if asked. Its menu also adds copies and splits a part |

The bar under the plate counts the parts, and says what stops the print and
how far a slice is. **Slice** slices the plate and opens the Preview, and
**Print** sends it to the printer.

The keys R, Delete and Ctrl+Z (⌘Z on a Mac) turn the selection by 90°,
remove it, and take the last change back. Ctrl+Shift+Z or Ctrl+Y (⌘⇧Z on a
Mac) makes it again. A part that is outside the print volume turns red, and
the plate does not print until it fits.

The browser keeps the plate for the person signed in, in IndexedDB, a
database each browser has for the pages it opens. A reload, or a visit to
another page and back, puts the plate back as it was left: each part's
place, rotation, scale, settings, modifiers and painting. Undo starts empty
again. A page opened on a model from Storage asks whether that model joins the
kept plate or starts a new one. It does not ask when the kept plate was opened
on the same model. When the browser cannot keep the plate, the page says that a reload
will empty it.

A drag of a handle snaps to 1 mm, 15° or 5 %, and to 0.1 mm, 1° or 1 % while
Shift is held. With one part selected, a panel beside the tools takes typed
values of the tool in use. Move takes a position. Rotate takes a turn in
degrees, or 90° at a press. Scale takes percent or millimetres, on every axis
or on one, and mirrors the part across X, Y or Z. With several parts selected
it scales them by the same amount. Every change of the handles and the panel
is one step of Undo.

A mirror keeps the part's support and seam painting where it was painted.
A cut closes each cut face, so both parts stay solid, and lays the upper part
on its cut face unless asked not to. A part whose mesh is not closed is not
cut, and the plate says so. A triangle the plane cuts through loses its
painting, and every other triangle keeps it. A split keeps the painting of
every triangle.

A new STL or STEP part goes to free space on the bed, or beside a bed that
has none. Each object of a 3MF is a part of
its own, in the position stored in the file. A part below the bed is lifted
onto it, and a part that stands on another keeps its height. Arrange and
**Add a copy** read each part as the rectangle around it, so an L-shaped part
takes its whole rectangle. Arrange reads the outline each part casts on the
bed instead, on a grid of 1 mm, so a part can stand in the corner of an L.
When a part has no room, Arrange moves nothing and Add a copy adds nothing,
and the plate says so. Parts whose shadows overlap at the same height are
counted in the status line as a warning.

#### The settings drawer

The settings drawer stands at the end of the plate. It is open on a wide page,
and closed on a narrow one, where it covers part of the plate. The page keeps
the mode and whether the drawer is open.

At its top are the three presets. For a printer of one tool, the printer
preset is chosen from the model and the nozzle the printer reports, and a
person may choose another. For a printer of several tools, such as an XL, the
person chooses it. The print
and filament presets list those that fit the printer preset, with the
person's own presets first. The plate takes the printer preset's bed, and no
more than the printer's own.

| mode | shows |
|---|---|
| Simple | the layer height, the supports, the infill, the walls, the brim and the storage for the files |
| Advanced | PrusaSlicer's Advanced settings, in the pages and groups of its Print and Filament tabs |
| Expert | every setting a job may change |

The labels, tooltips, units and choices are PrusaSlicer's own. The search box
finds a setting of either preset in any mode. A setting changed from the
preset is marked **Changed**, and the button beside it gives the preset's
value back. **Reset all** gives back every one. The page keeps the changes for
each printer and sends them as `overrides` with the job. The changes belong
to the preset they were made over: another preset sets them aside, and one
press puts them back.

The menu beside the print or the filament preset saves the changes as a
preset of the person's own. For a preset of the person's own it also saves
the changes into it, renames it or deletes it. **Use the vendor's preset**
drops the changes and the person's preset. A person
keeps up to 32 presets, in that person's own store, and nobody else sees
them.

**Print** saves the plate as a 3MF project with a unique name, slices it, and sends
the G-code to an idle printer, which starts it. Once the plate is sliced, the
button shows the print time from the G-code. A change to the plate or to the
settings slices it again. The plate, its settings, the printer and its bed
may change while the plate is sliced. If the printer changes state or any
part of the plate changes or stops fitting, the plate stays on the page and
shows a message. The same check runs before each request of the send, from
the upload to the start of a print or a queue entry. A request it stops is
not sent again.

A print goes on when you leave the page for another one of the app. A notice
there takes it back for as long as nothing has reached the printer. It
runs in the browser, so a closing tab asks first, and signing out ends it. A
slice without a print ends with the page. Once the print is sent, a card on
the plate shows its progress and leads to the printer's page.

A printer whose last print has ended may still hold it. **Print** asks whether
the bed is clear before it starts.

A printer that is printing shows **Add to queue** instead. Install and enable the Print
queue module and approve the call from Server slicing to use this button.
Your account needs permission to operate Print queue and the printer and to
read the storage that holds the G-code. Slicing checks queue access again
before adding the file. After the file is added, Slicing shows how many
prints are waiting.

The menu beside the button downloads the G-code, saves the placed STL, or
slices the plate by itself once it stops changing. A saved STL keeps its
position when it is opened again.

Slicing uses the selected presets. A 3MF project's print settings, colours,
material assignments, support and seam painting, and plate definitions are
dropped. Its objects keep their own settings and their modifiers, negative
volumes and support tools, when PrusaSlicer 2 saved the project. An object
made of several solid volumes keeps each one, with its own settings, and the
list shows each under its object. A Bambu
Studio project brings its solid parts only. Export one plate at a time if the
project has several plates. If the page cannot read the part roles, including
those in PrusaSlicer 3 projects, export the solid model as STL or
geometry-only 3MF.

#### Objects, their settings and their modifiers

**Objects** opens the object list beside the plate, and the page keeps whether
it is open. Each object is one row, with its model part and its modifiers
under it.

- A row selects its object or modifier, as a press in the 3D view does.
  Shift adds an object to the selection.
- **Rename**, or a double click, names an object or a modifier. Enter keeps
  the name and Escape drops it.
- The eye hides an object in the 3D view. The plate still prints it.
- A badge counts the settings an object or a modifier has of its own.

Under the list, the object or modifier pressed last shows its settings, even
when other objects are selected too. **Add a setting** gives it one of these,
at the presets' value. The button beside a setting gives it back to the
presets.

| setting | object | modifier | PrusaSlicer keys |
|---|---|---|---|
| layer height | yes | no | `layer_height` |
| infill | yes | yes | `fill_density` |
| infill pattern | yes | yes | `fill_pattern` |
| walls | yes | yes | `perimeters` |
| top layers, bottom layers | yes | yes | `top_solid_layers`, `bottom_solid_layers` |
| supports: off, everywhere, only in enforcers | yes | no | `support_material`, `support_material_auto` |
| brim width | yes | no | `brim_width`, `brim_type` |

**Add modifier** puts a box, a cylinder or a sphere inside the object, in the
middle of it and half its size. Its type is one of these, and the 3D view
draws it see-through in the type's colour:

| type | colour | does |
|---|---|---|
| modifier | amber | changes the settings inside it |
| negative volume | grey | cuts its shape out of the object |
| support blocker | red | prints no support inside it |
| support enforcer | blue | prints support inside it, also when the object's automatic supports are off |

Only a modifier takes settings. A modifier moves, turns and scales with its
object. Press it in the 3D view once its object is selected, then drag it, or
type its centre and its size in millimetres. Delete removes the selected
modifier, and Undo takes back every change in this section.

The plate is sliced as one 3MF project, `<name>-<hex>.3mf`, in the folder
`Sliced` of the storage, with the G-code beside it, so the storage must take
`.3mf` files. **Save STL** lists the
storages that take `.stl` files. Each object of the plate is one object of the project, and the
G-code labels each with `M486`, so a printer can cancel one object.

A plate holds 2,500,000 triangles in all, copies included. An STL file may
be up to 128 MiB, which a binary STL of that many triangles fits in. A 3MF or
a STEP file may be up to 20 MiB and bring 300,000 triangles, because the
browser reads it whole as text or meshes it first. A 3MF archive can expand
to 64 MiB.

A large model stays quick to work with. Each part's triangles are sorted
into a tree of boxes the first time the pointer passes over it. A hover, a
press or a brush stroke then tests a few dozen triangles instead of every
one.
Writing the project for a slice pauses after every 20,000 triangles and
every megabyte it compresses, so the view keeps drawing while it writes.

#### STEP files

The browser reads a STEP file with
[Remus](https://github.com/esaueng/remus), a B-rep kernel compiled to
WebAssembly. A B-rep is a solid stored as its exact surfaces. Remus places
every body where the file's assembly puts it and converts the file's length
unit, such as inches, to millimetres. It then turns the surfaces into
triangles. All the bodies of one file become one part, because Remus writes
them as one mesh.

**STEP mesh (mm)** appears above the plate once a STEP file has been added. It
is the largest distance between a triangle and the exact surface: 0.01 mm
unless you enter another value from 0.001 to 1 mm. It applies to STEP files
added after it changes. A smaller tolerance gives more triangles. A file
whose mesh has more than 300,000 triangles, or that takes longer than one
minute, is not added, and the plate asks for a larger tolerance. Remus also
limits how finely it divides a curve, by an angle it fixes itself.

Remus refuses a file it cannot read exactly and the plate gives its reason. A
file that holds only surfaces or only a tessellated shape has no solid and is
refused too.

Remus runs in a Web Worker, `ui/assets/step-worker-<hash>.js` in the bundle,
of about 6.4 MB. The browser loads it for each STEP file and stops it when
the mesh arrives or the page closes, so the page stays responsive and Remus's
memory is freed. The WebAssembly travels inside the worker's script, because
a module reaches the network only through the SDK.

Remus publishes no package. `ui/vendor/remus-wasm-io` holds its translator
copied byte for byte from one commit, with the SHA-256 of each file.
`pnpm run check` holds the copy to those sums.
[ui/vendor/remus-wasm-io/README.md](ui/vendor/remus-wasm-io/README.md) says
where the files come from and how to update them.

### On a phone, by touch and by keyboard

On a plate narrower than 40 rem, such as a phone's, the tools stand in a row
under the first one, with Move, Rotate, Scale and Arrange. **More tools** holds
Lay flat, Cut, Measure, Undo, Redo and the view. Painting needs a wider screen, and the menu says so.
The settings drawer shows the Simple settings alone there, with a sentence
that says the others need a wider screen.

One finger on the empty bed turns the view, and two fingers pan and zoom it.
A tap selects a part, and one finger on a part drags it. The handles of the
layer slider in the Preview are as tall as a finger needs.

Every control of the page is reached with Tab and has a name a screen
reader says. The settings drawer takes the focus when its button opens it,
closes with Escape outside a field, and gives the focus back to that button.
The progress bar of a slice jumps to each new reading when the browser asks
for reduced motion.

### Pictures of STL, OBJ and STEP files

These files hold a shape and no picture. The server asks this module about each
one (`file_analysis` in `module.yaml`), and the module draws the part from the
front, a little to the right and from above. Storage shows the picture in the
list and on the page of the file, with the size of the part. The page also
gives the number of triangles of an STL and an OBJ, and the number of bodies of
a STEP file.

| file | largest | how it is read |
|---|---|---|
| `.stl` | 256 MiB | in pieces, and none is kept, so a large file needs no more memory than a small one |
| `.obj` | 128 MiB and 5 million points | in pieces. The points stay in memory, at 12 bytes each |
| `.step`, `.stp` | 20 MiB, as on the plate | by Remus, one file at a time, with at most 256 MiB of WebAssembly memory |

A file over its limit, or one that takes longer than 15 seconds, shows no
picture. The server keeps each answer until the file changes. The wait for
another STEP file and for the first compile is not part of the 15 seconds.

A call ends after 21 seconds, also when the storage does not answer, and the
server then asks again the next time. Only a first compile goes on for longer,
because its result serves the next STEP file.

An STL and an OBJ name no unit. The size takes them to be in millimetres, with
the height along Z, as PrusaSlicer does. Many programs write an OBJ with the
height along Y, and such a part lies on its back in the picture and in the
slicer. An OBJ is not added to the build plate.

A STEP file is read with the same copy of
[Remus](#step-files) that the page uses, so what one refuses the other refuses
too. The module holds the WebAssembly and runs it with
[wazero](https://github.com/tetratelabs/wazero), so no slicer has to be
installed. No point of the triangles is further than 0.025 mm from the exact
surface, and the size is read from them. A file of 19 MiB took the module to
360 MiB while it was read, beside what a running slicer holds. The module
gives that memory back when the file is read.

The first STEP file after an install or an update makes the module compile
Remus. That took 2 seconds and 250 MiB on a desktop computer, and takes longer
on a Raspberry Pi. The list does not wait for it, and shows the picture the
next time it is opened. The result, about 20 MB, is kept in the folder
`step-reader` of the module's data, and later files start in a tenth of a
second. A processor wazero cannot compile for runs Remus about ten times
slower.

### The slices and prints of a model

The page of an STL, 3MF or STEP file in Storage has a tab **Slices and
prints**. It lists the jobs that sliced the model, alone or on a plate with
others, and the prints that ran their G-code on any printer. A slice leads to
its G-code, or to its job when it wrote none. A print leads to its page.

A plate records which files in Storage its parts came from, and the job keeps
them as `models`. A part opened from this device names no file. A file that
was renamed or moved is another file to the tab.

A print is tied to a slice by the name of the file it ran and by its time. A
file renamed on the way to the printer is not found. The module keeps the
newest jobs only, and an older slice leaves the tab with its job.

### Preview the sliced G-code

**Prepare** and **Preview** at the start of the row above the plate switch
between the plate and the G-code it was sliced into. Preview opens once the
plate has a finished slice, and **Slice** and **Print** open it when they
finish.
If the plate or its settings change after the slice, Preview still shows the
old G-code, marks it out of date and offers to slice again.

- **Layer slider**, on the right. Two handles set the highest and the
  lowest layer shown. The arrow keys move a handle one layer, or ten with
  Shift. Home and End move it to the end, and the mouse wheel moves the top
  handle.
- **Move slider**, at the bottom. It plays the moves of the top layer one by
  one and shows where the nozzle is, the feature and the speed.
- **Legend**. It colours the toolpath by feature type, speed, layer height,
  width, fan speed, temperature, volumetric flow or tool. With feature type,
  each feature shows its time and its share of the print, and can be hidden.
  Travel moves, retractions, seams and a faint model can be shown.
- **Status line**. It shows the slicer's print time, the filament in grams
  and metres, its cost when the profile gives the filament a price, and the
  number of layers.
- **Object labels**. Each object the G-code labels is named in the view, at
  the middle of its outline. The button under the legend hides the names.

The page reads the G-code from the storage the job wrote it to, as it
arrives, in a Web Worker, `ui/assets/gcode-worker-<hash>.js` in the bundle.
The worker reads text G-code and binary G-code (`.bgcode`), and decodes the
binary blocks itself: deflate, heatshrink and MeatPack. Measured in headless
Chromium on a Mac, a generated 100 MB file of 4 million moves reads
in about half a second, and the page keeps answering meanwhile. **Stop**
ends a read and the worker with it. The time of each feature is its share of
the slicer's estimate, split by the length and the feed rate of its moves.
The sliced files the tests read are under `ui/src/preview/testdata/`, and
the `README.md` there says how each one was made.

A slicer uses a lot of memory, so the module asks the host for 2560 MiB
(`needs.memory_mib` in `module.yaml`). The operator overrides that figure per instance as `memory_mib` on the resource spec (ADR-20261027-5m4).
The figure is one PrusaSlicer 3.x run of a 2 M triangle project plus the
module. Measured on macOS, PrusaSlicer 3.0.0-alpha12 peaks at 2199 MiB on that
project (1858 MiB with `--threads 1`) and at about 740 MiB on a trivial one.
Version 2.9.6 peaks at 1278 to 1390 MiB.

The host tells the module its budget. The module keeps 64 MiB for itself and
divides the rest by `max_jobs`, and that is what one run may hold. A module
that you start yourself has no budget and no bound. On a Raspberry Pi with 4 GB, set
`max_jobs` to 1. The settings answer shows the result as `limits.memory_mib`,
which is read only. The `memory_mib` setting is gone. An install or an update drops it from the module's settings by itself. A server-slicing module declared in `config.yaml` keeps the key and fails to start with `RESOURCE_PLUGIN_SETTINGS` until you delete it there. A higher `max_jobs` needs a higher budget: at the default 2560 MiB, two jobs get 1248 MiB each, less than a large project peaks at.

## Where the slicers come from

An administrator installs a version on the Slicing page, or with
`POST /slicers/install`. The module downloads it and checks its SHA-256. It
unpacks it into its data directory beside the other versions, and runs it once
with `--help` to check that it is the version it was offered as. A download is
kept under its digest, so installing the same build again does not download
it again.

The offered versions come from three places, in this order:

1. a manifest you host, named in `manifest_url`. A build in it replaces the
   GitHub build of the same version on the same platform
2. the GitHub releases of `prusa3d/PrusaSlicer`, when `github_releases` is on
3. the executables named in `local_binaries`, which are installed already

### The GitHub releases

The module reads the release list from the GitHub Releases API when it
starts and every six hours. It sends the ETag of the copy it keeps on disk,
so an unchanged list costs nothing, and it keeps offering that copy while
GitHub is out of reach. Without a token GitHub answers 60 requests an hour
for each address. A server behind a shared address can set `github_token`.
An administrator can ask for a new reading with `POST /slicers/refresh`, at
most once a minute.

The module offers the releases from 2.7.0 up to the next major version, 4.0.0.
2.7.0 is the first release that writes binary G-code and the printer metadata
the module reads the print details from. A version 4 may change the command
line or the project format. Drafts and releases outside the range are not
shown. A release in the range without a build for this host is shown greyed
out, with the reason.

| host | the asset taken | releases with one |
|---|---|---|
| macOS, Apple and Intel | the `.dmg`, which is universal | every release |
| Windows, x86-64 | the `.zip` | every release |
| Linux, x86-64 | the GTK3 `.tar.bz2`, or else the GTK3 AppImage for newer distributions, run with `--appimage-extract-and-run` | up to 2.8.1 |
| Linux, arm64 | the GTK3 `.tar.bz2` | up to 2.7.4 |

PrusaSlicer ships Linux from 2.9 as a Flatpak, which this module does not
install. So a newer version on Linux comes from a manifest you host, or from
a binary already on the machine named in `local_binaries`. The Windows builds
are offered and have not been run by this module's tests.

GitHub publishes the SHA-256 of every asset uploaded since mid-2025, and the
download is checked against it. An older release has none. Its card says "No
checksum", and an install needs an administrator to confirm it, sent as
`"unverified": true`. Without it the install is refused with
`server-slicing/UNVERIFIED`.

A final release newer than the default version is announced on the Slicing
page. The module never installs it by itself.

### The manifest

A manifest is a JSON file. Each release names its version and channel. Each
build names the operating system and the processor it runs on and where to
download it. It also names the SHA-256 of the download, how it is packed, and
where the executable is inside it:

```json
{
  "schema": 1,
  "releases": [
    {
      "version": "2.9.6",
      "channel": "stable",
      "builds": [
        {
          "os": "linux",
          "arch": "arm64",
          "url": "https://builds.example.com/prusaslicer-2.9.6-cli-linux-arm64.tar.gz",
          "sha256": "<64 lowercase hex characters>",
          "size": 41234567,
          "archive": "tar.gz",
          "binary": "prusaslicer-2.9.6/bin/prusa-slicer"
        }
      ]
    }
  ]
}
```

| field | what it holds |
|---|---|
| `version` | `2.9.6` or `3.0.0-alpha12` |
| `channel` | `stable` for a final release, `prerelease` otherwise |
| `os`, `arch` | `linux`, `darwin` or `windows`, and `amd64` or `arm64` |
| `url` | an https address. A redirect is followed only to another https address |
| `sha256` | the digest of the download. A download that does not match is deleted |
| `size` | the size in bytes, optional. A download of another size is refused |
| `archive` | `tar.gz`, `tar.bz2`, `zip`, `dmg` on macOS only, or `file` for the executable itself |
| `binary` | the executable's path inside the archive. A `file` build names none |
| `args` | optional `--flags` put before every other argument, such as `--appimage-extract-and-run` for an AppImage |

A manifest with one wrong entry is refused whole.

### A command-line build for Linux on arm64

This module does not build PrusaSlicer. A build without the graphical
interface is the smallest one to host for a Raspberry Pi: PrusaSlicer's own
CMake option `-DSLIC3R_GUI=OFF` builds it without wxWidgets and OpenGL. To
offer it:

1. Build PrusaSlicer 2.9.6 from the public source with `-DSLIC3R_GUI=OFF` for
   linux/arm64, and install it with its `resources` folder beside the binary.
2. Pack the installed folder as a `.tar.gz` and publish it on an https
   address you control.
3. Write a manifest with one build: `os` linux, `arch` arm64, `archive`
   tar.gz, `binary` the path of `prusa-slicer` inside the archive, and the
   SHA-256 of the archive.
4. Set `manifest_url` to the manifest's address, or to its absolute path on
   the server, and restart the module. The version appears under the offered
   slicers on the Slicing page.

## The routes

Every path is relative to `/api/v1/modules/<namespace>`. The server checks who
is calling before the module sees the request. A read takes `view_resource`
on the module, which a token with the `read` scope reaches. Anything else
takes `operate_resource`, which a token with the `operate` scope reaches.

| route | scope | does |
|---|---|---|
| `GET /status` | read | whether the module can slice, the job counts and the bounds |
| `GET /slicers` | read | the installed and the offered slicers, the installs that run, the default |
| `POST /slicers/install` | administer | install one offered version |
| `POST /slicers/refresh` | administer | read the GitHub releases again, at most once a minute |
| `DELETE /slicers/{version}` | administer | remove one installed version |
| `PUT /slicers/default` | administer | choose the version a job gets |
| `GET /jobs` | read | the caller's jobs, newest first, or every job for an administrator |
| `POST /jobs` | operate | slice a project in a storage |
| `POST /jobs/upload` | operate | slice a project sent as the body, at most 1 MiB |
| `GET /jobs/{id}` | read | one job |
| `POST /jobs/{id}/cancel` | operate | stop one job |
| `POST /jobs/{id}/enqueue` | operate | add the caller's finished job to a printer's queue |
| `GET /print-queue/{device}` | read | check whether the caller may add to a printer's queue |
| `GET /presets` | read | the printer presets of the installed slicer and the saved profiles |
| `GET /presets/compatible` | read | the print and filament presets that fit a printer preset |
| `GET /presets/values` | read | the settings a job may change, as a print and a filament preset set them |
| `GET /user-presets` | read | the caller's own print and filament presets |
| `PUT /user-presets/{id}` | operate | save or change a preset of the caller's own |
| `DELETE /user-presets/{id}` | operate | delete a preset of the caller's own |

Send `{"device_id":"mk4"}` to `POST /jobs/{id}/enqueue`. The job must belong
to the caller and have a finished print file. Slicing sends the file's storage
and path to Print queue as the caller. A successful response has status `201`
and includes the waiting count when available. The availability
check returns `204` when the caller may add a file. Queue space and access to
the file are checked when it is added.

The four slicer routes download and run a program on the server, so the
module also asks the server whether the caller may configure modules,
`configure_resource` on the module kind. An administrator's session has it,
and a token reaches it only with the `administer` scope.

A job is taken while the request is open. The module reads the project as
the caller, so a person who may not read it learns nothing about it. It also
asks the server whether the caller may write into the target storage. A worker
slices the job later, as the module. Before it reads the project and before it
writes the G-code, it asks the server again whether the caller may still read
and write there. A person who lost the permission in between gets a failed
job and no file.

```sh
curl -s -X POST "$SERVER/api/v1/modules/com.github.aux.prusa3d.server-slicing/jobs" \
  -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"source":{"storage":"local","path":"models/bracket.3mf"},"format":"bgcode"}'
```

`source` is what the slicer reads. A plate put together from several files
names them in `models`, at most 64, each with a `storage` and a `path`. The
module records them and never reads them.
`GET /jobs?file=local:models/part.stl` lists only the jobs that name this file,
as their source or as a model.

A job whose G-code another job writes over says when that write began, in
`replaced_at`. From then on the file at its `result.path` may be the other
job's. Two jobs that write the same file take turns.

The answer is the job, queued. `GET /jobs/{id}` then shows its `progress`,
from 0 to 100, and its `stage`: `reading`, `preparing`, `starting`, `slicing`,
`writing`, or `stopping` after a cancel. `step` is what PrusaSlicer last
printed, such as `Making infill`. Every change of the job adds one to its
`revision`. A caller that follows a running job names the revision it holds:

```sh
curl -s "$SERVER/api/v1/modules/com.github.aux.prusa3d.server-slicing/jobs/$ID?since=7&wait=5" \
  -H "authorization: Bearer $TOKEN"
```

That answer comes once the revision is past 7, once the job has ended, or
after 5 seconds, the most `wait` takes. The server ends a call into a module
after 10 seconds and runs at most 8 at a time for one module. So the module
holds at most 4 waiting reads, and answers any more at once.
`POST /jobs/{id}/cancel` stops a running job. It stops the slicer and every
process the slicer started, and removes the job's files. A job canceled before
it writes its G-code writes none.

Once it is `done`, its `result` holds the path of the G-code and its SHA-256.
It also holds the estimated print time, the filament, the pictures, and the
objects a printer can cancel one by one. Each object carries the number the G-code labels it
with, `M486 S<id>`, and its outline on the bed.

### What a job writes

The G-code goes to the folder the request names, or beside the project. The
file name starts with eight characters of a hash of the storage and the path
asked for. A dash, the name asked for and the extension of what the slicer
wrote follow: `.bgcode` or `.gcode`. Asked for `sliced/bracket`, a job writes a file such as
`sliced/3f9a01c2-bracket.bgcode`, and `result.path` names it. A plate the
Slicing page saved as `Sliced/bracket-<12 hex digits>.3mf` leaves those digits
out of the G-code's name, which a printer shows. The same request
always gives the same name. A file of that name stops the job with
`server-slicing/OUTPUT_EXISTS`, unless the request sets `overwrite`. The failed job
then names that file under `error.existing`, with its `storage` and its
`path`. So a client that wants the output that is there already reads its name
from the job, and never works the name out itself:

```json
{
  "state": "failed",
  "error": {
    "code": "server-slicing/OUTPUT_EXISTS",
    "message": "sliced/3f9a01c2-bracket.bgcode is in the storage local already. Ask to overwrite it, or name another file",
    "existing": { "storage": "local", "path": "sliced/3f9a01c2-bracket.bgcode" }
  }
}
```

The hash comes first because of the printer. A printer that stores files on
FAT also gives each file an 8.3 short name, made from the first six characters
of the long name. Outputs of one project begin alike, so they would share one
short name, and some printers then lose the second file of a transfer. The
hash makes the first six characters differ for every path. The name is cut so
that it is at most 167 bytes with its extension, the longest name the printer
firmware keeps since 6.4.0.

PrusaSlicer 2.9.6 writes binary G-code when it is asked with `"format":
"bgcode"`. PrusaSlicer 3.0.0-alpha12 writes text G-code whatever it is asked,
and the job then carries a warning.

### Pictures in the G-code

A printer shows a picture of each file in its list and while it prints. It
reads the picture from the G-code. PrusaSlicer draws those pictures with
OpenGL, and its command line on a server with no display writes none. So the
Slicing page draws them. The printer preset's `thumbnails` setting names each
picture, such as `16x16/QOI, 313x173/QOI, 440x240/QOI, 480x240/QOI` for a
CORE One. The page draws the plate once for each size and stores each picture
as a PNG in the project it slices, at
`Metadata/server-slicing/thumbnail-<width>x<height>.png`.

After PrusaSlicer has written the G-code, the job reads the sizes from the
config it sliced with, or from the project's own settings. It writes each
picture in the format the setting names: PNG, JPG or QOI. In a text file the
pictures follow the first line, as `; thumbnail_QOI begin 16x16 <length>`
comment blocks. In a binary file they are thumbnail blocks after the printer
metadata, each with its CRC-32. That is where PrusaSlicer puts its own.
`result.thumbnails` then lists the pictures read back from the file.

G-code that has pictures already keeps them, and a project with no pictures
is sliced as it is. A missing size is a warning on the result, and so is a
picture that is not a PNG of the size its name says. Neither fails the job. `GET /presets` lists the sizes of each printer preset under
`thumbnails`, so another client can store pictures the same way.

### Why a job fails

| code | what happened |
|---|---|
| `server-slicing/SOURCE_NOT_FOUND` | the project is no longer in the storage |
| `server-slicing/SOURCE_DENIED` | the caller, or the module, may no longer read the storage |
| `server-slicing/SOURCE_TOO_LARGE` | the project is over `max_project_mib` |
| `server-slicing/NOT_A_PROJECT` | the file is not a 3MF project, or it has a post-processing script or an output folder. The message says which |
| `server-slicing/NOT_PRUSASLICER` | another program saved the project, such as OrcaSlicer. The message names it |
| `server-slicing/NO_SLICER` | no installed slicer can slice it. A project saved by PrusaSlicer 3 needs PrusaSlicer 3 |
| `server-slicing/SLICER_TOO_OLD` | the version the job named is older than the one that saved the project |
| `server-slicing/SELECTION_INVALID` | the project has no such bed or setup, or a chosen item does not stand whole on the bed |
| `server-slicing/SETTING_INVALID` | an object or a part has a setting PrusaSlicer does not read there, or a value it does not read |
| `server-slicing/NOTHING_TO_PRINT` | every object is off the bed, or none is printable |
| `server-slicing/NO_OUTPUT` | the slicer ended and wrote no file, or an empty one |
| `server-slicing/SLICER_FAILED` | the slicer stopped with an error |
| `server-slicing/TIMEOUT` | the slicer ran longer than `timeout_minutes` |
| `server-slicing/MEMORY` | the slicer held more than the memory one run may hold |
| `server-slicing/OUTPUT_EXISTS` | the G-code file is there already. `error.existing` names it |
| `server-slicing/OUTPUT_DENIED` | the caller, or the module, may no longer write into the storage |
| `server-slicing/OUTPUT_FAILED` | the storage did not take the file |
| `server-slicing/INTERRUPTED` | the module stopped while the job waited or ran |
| `server-slicing/INTERNAL` | the module failed. The server's log has the reason |

A failed job carries the last lines the slicer printed under `error.log`.

## How the slicer runs

PrusaSlicer exits with status 0 even when it writes nothing, for a bed with
nothing on it. So the module never trusts the status. It checks that the file
exists and is not empty, and reads its first bytes to tell binary from text.

- the slicer is a separate process in a process group of its own. A timeout,
  a cancel or a memory bound stops the whole group
- its arguments are a list, and no shell ever reads them
- its environment holds `PATH`, a locale of `C`, and a home in the job's own
  folder. No other variable of the server's environment reaches it
- `--datadir` points it at an empty folder, so it reads no profile of the
  server's user. It slices with the settings saved in the project, or with
  the saved profile the job names, which `--load` reads after the project
- on Linux and macOS a watch reads the memory of its process group twice a
  second and stops it over the memory one run may hold. Windows has no such watch
- what it prints is read line by line, each line cut at 2 KiB, and the last
  60 lines are kept
- the job's folder is deleted when the job ends, whatever the outcome

PrusaSlicer renders no picture on the command line. It copies the picture
saved in the project into the G-code, so the pictures of a result are those of
the project.

## Slicing one bed or some objects

The PrusaSlicer command line slices bed 0 alone, and has no option to leave an
object out. Slicing another bed, or only some objects to print again after a
failed print, needs the project rewritten first. The chosen bed becomes the
one the command line slices, and every object that is not chosen is marked as
not printable. The module reads and rewrites the project with the reader of the threemf module.
It does this for every job, so a PrusaSlicer 3 project slices the bed the job
names and not the one it was saved with.

A job names a `selection`: the printer `setup`, the `bed`, and the build
`items` to print. A build item is one placed copy of an object, counted from 0
in the order of the project's build list. No items means every printable item
on the bed.

```json
{"source": {"storage": "local", "path": "plates/brackets.3mf"}, "selection": {"bed": 1, "items": [4, 7]}}
```

A selection may name `positions` instead of `items`, to print copies. Each
position is a build item and the point on the bed where the centre of its box
stands, as `threemf.Arrange` answers them. The first position of an item
moves the item there, and each further one adds a copy of it. So twenty clips
need one clip in the project. The project's own settings are kept, and the
module refuses a copy that stands off the bed or on another copy with
`server-slicing/SELECTION_INVALID`. The PrusaSlicer command line does not arrange a
3MF project itself.

```json
{"source": {"storage": "local", "path": "plates/clip.3mf"},
 "selection": {"bed": 0, "positions": [{"item": 0, "x": 60, "y": 60}, {"item": 0, "x": 90, "y": 60}]}}
```

The G-code labels each object for the printer, `M486 S<id>`. A result names
the build item and the instance each label came from, matched by where the
object stands on the bed. So a page can cancel one object on the printer, or
print some of them again from the project.

## Installing it

The module asks for a data directory and for three permissions it uses as
itself: `read_storage`, `write_storage` and `configure_resource`.

```console
prusa-connect module add github.com/prusa3d/server-slicing@0.7.0 -from <release> -approve
```

`-approve` grants the data directory and the permissions the manifest lists. That is the viewer role, which reaches `read_storage`, and `write_storage` on the storage kind, so the module writes G-code as itself. The Extensions page asks for the same approval. The operator writes no grant of their own.

The module uses `configure_resource` only to ask whether a person may change
the installed slicers. It needs no grant for it.

To enable **Add to queue**, approve the request shown under **Extensions**.

> May call the routes of the module com.github.aux.prusa3d.simple-queue.

The host grants calls by module namespace. Server slicing uses this grant
only for `POST /printers/{device}/entries` and makes each call as the person
using Slicing. Print queue is optional. Slicing and direct printing work
without it.
