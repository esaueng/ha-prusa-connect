---
title: "ADR-20261129-rt6: A plate is sliced as a 3MF project the page writes, with a saved profile"
description: "The Slicing page writes its plate as a PrusaSlicer 2 project with an object per part, and the module slices it with a saved profile after checking each object's settings."
date: 2026-11-29
status: proposed
supersedes: []
amends: [ADR-20261124-vc5, ADR-20261124-pcs]
tags:
  - adr
---
# ADR-20261129-rt6: A plate is sliced as a 3MF project the page writes, with a saved profile

<!-- nav:related -->
> [!NOTE]
> Index: [decisions](README.md)

A plate on the Slicing page holds several objects. Each one may change some
print settings for itself and may carry modifiers: shapes that change the
settings inside them, cut the model, or block or add support. PrusaSlicer
keeps all of this in a 3MF project. These rules say who writes that project
and how the module slices it with a saved profile.

## rules

1. Write the plate in the browser as a PrusaSlicer 2 project. Each object of the plate is one object of `3D/3dmodel.model`, placed by its build item. Its modifiers are further volumes of the same object.
2. Store each object's name and settings, and each volume's name, type and settings, as `metadata` lines in `Metadata/Slic3r_PE_model.config`. Write no `Metadata/Slic3r_PE.config`.
3. Save the project in Storage and slice it with `POST /jobs`, naming a saved profile and the plate's `settings`. Uploads go through Storage because a module request body takes 1 MiB.
4. Slice a copy of the project that holds its model files and `Slic3r_PE_model.config` alone (`threemf.GeometryOnly`). The project's own print, filament and printer settings, its bed, its custom G-code and its layer ranges never reach the slicer. A key the profile leaves out takes PrusaSlicer's default and never the project's value.
5. Give the slicer the profile with `--load`. An object's or a volume's own settings win over the profile.
6. Refuse a project that marks an object as not to print. Fail the job when the G-code's labels leave out any object with a model part, as PrusaSlicer does with an object outside the profile's print volume. Count the copies the G-code labels against the copies the project prints; never match a label by its name or by where it stands.
7. Set `gcode_label_objects = firmware` on every project sliced with a profile, so the G-code labels each object with `M486` and a printer can cancel one.
8. Before the slicer runs, check every setting of every object and volume. An object takes the settings of PrusaSlicer's `PrintObjectConfig` and `PrintRegionConfig`. A model part or a modifier takes those of `PrintRegionConfig`. A negative volume or a support tool takes none. A value has the kind and the bounds PrusaSlicer gives it. Fail the job with `server-slicing/SETTING_INVALID` and name the object and the setting.
9. Generate the list of settings with `go generate ./internal/options` from the `PrintConfig.hpp` and `PrintConfig.cpp` of one PrusaSlicer release tag. Never edit `table.go` itself. Generate it again when the server's PrusaSlicer moves to a new minor release.
10. Slice a project with a profile whole. Its selection names no bed and no item.

## enforcement

`internal/options` tests the generated table against what PrusaSlicer 2.9.2
defines and checks each kind of value. `internal/jobs` tests that a project
with a profile reaches the slicer with the profile, the job's settings and
the object labels. It also tests that each kind of wrong setting fails the job.
`TestTheRealSlicerSlicesAPlateWithObjectSettings` slices plates with a real
PrusaSlicer 2 when `SLICER_INTEGRATION` and `SLICER_BINARY` are set. It checks
the infill of each object, a modifier's walls, a support blocker and a
support enforcer in the G-code. `TestTheRealSlicerTakesNoProjectSettingsWithAProfile`
checks that a project's temperature, custom G-code and bed never reach the
G-code of a profile that leaves the temperature out.

## rejected

| option | why not |
|---|---|
| The server builds the 3MF from meshes the page uploads | The page has the meshes and their places. The server would need a second mesh format and a second writer. |
| Write the whole config into `Slic3r_PE.config` and slice without `--load` | The page sees the names of the profiles and never their text (ADR-20261124-vc5 rule 2). |
| A list of allowed settings that a person writes | It differs from the slicer the server runs as soon as PrusaSlicer adds or renames a setting. |
| Read the list from `--help-fff` of the installed slicer | The help names no config class, so it cannot say which settings an object or a part may change. |
| `gcode_label_objects = octoprint` | It writes comments a printer does not read, so a Prusa printer cannot cancel one object. |

## open items

- A project sliced with a profile slices one bed. A plate with more beds than one is not built.
