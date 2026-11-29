---
title: "ADR-20261129-qy3: Presets come from the vendor bundle of the installed slicer"
description: "A job is sliced with a printer, a print and a filament preset from the bundle the installed PrusaSlicer ships, with the settings a person changed over them."
date: 2026-11-29
status: proposed
supersedes: []
amends: [ADR-20261124-vc5, ADR-20261129-rt6]
tags:
  - adr
---
# ADR-20261129-qy3: Presets come from the vendor bundle of the installed slicer

<!-- nav:related -->
> [!NOTE]
> Index: [decisions](README.md)

PrusaSlicer slices with three presets: a printer, a print (the quality) and a
filament. A vendor bundle is the INI file of presets a PrusaSlicer release
ships, such as `resources/profiles/PrusaResearch.ini`. A preset may inherit
from others, and a print or a filament says which printers it fits with an
expression, `compatible_printers_condition`. These rules say where the Slicing
page gets its presets and what a job may change over them.

## rules

1. Read the presets from the `PrusaResearch.ini` of the PrusaSlicer 2 that slices the job: beside its executable, or unpacked once from its AppImage. When there is none, offer the saved profiles alone and say why.
2. Resolve `inherits` as PrusaSlicer does: the parents in the order listed, then the preset's own settings. Refuse a bundle with a missing parent or a loop. Never offer a preset whose name starts with `*`.
3. Offer a printer preset of an FFF printer whose model and variant the bundle describes.
4. Decide what fits a printer as `is_compatible_with_printer` and `is_compatible_with_print` in PrusaSlicer's `Preset.cpp` do. A preset of another vendor never fits. A `compatible_printers` list wins over the condition. Evaluate a condition with PrusaSlicer's operators and arithmetic.
5. Never offer a preset whose condition the module cannot parse or evaluate, and log it once. PrusaSlicer offers such a preset, but the module cannot know that it fits.
6. Name a vendor preset `vendor:<name>` and a saved profile `profile:<name>`.
7. Split each saved profile of `stl_profiles` into a printer, a print and a filament preset, by the option lists of `Preset.cpp`. The three together slice exactly as the profile does. A saved profile is shared and only an administrator changes it, in the module's settings. A job that names `profile` and `settings` is sliced as before.
8. Keep a person's own presets on the server, in a file of the module's data directory, as a base preset and the settings changed over it. Only the person who made one reads or changes it, and an administrator sees none. Hold each to rule 9 and to a base of its kind in the catalog of the slicer a job with presets takes. The client names each preset, and a put of an id makes the preset or writes over the person's own, so a retry is the same write. Make a preset and count the person's presets, at most 32, in one step. Remember the last 256 ids each person deleted, and make none of them again. A job still names the base presets and sends the settings as `overrides`. Move each preset a person kept in the module store as `moved-<old id>`, create-only, so a late move changes nothing the person edited since. Empty its record only once the server has that id or says it was deleted. Write a plate's choice of a moved preset to the new id, and drop a choice of a deleted one.
9. Take an override only for a setting of a print or filament preset that is a number, a switch or a choice. Never take text, which is where G-code, scripts, file names and notes are, and never a printer setting. Check each value against PrusaSlicer's definition, and an extruder number against the printer's extruders.
10. Slice a job with presets with the slicer whose bundle checked it, and check the presets again when it runs.
11. Write the config as the printer, the print, the filament and the overrides, in that order. Drop `inherits`, `alias`, `renamed_from`, the compatibility settings and `post_process`. Write a per-extruder setting once for each extruder, and set `printer_settings_id`, `print_settings_id` and `filament_settings_id`.
12. Generate the settings table, the page's setting catalog and the `slicer.ps.*` texts in English and Czech with `go generate ./internal/options` from `PrintConfig.hpp`, `PrintConfig.cpp`, `Preset.cpp`, `Tab.cpp` and `PrusaSlicer_cs.po` of one PrusaSlicer release tag. The labels, tooltips, units, choices, pages and groups are PrusaSlicer's own.

## enforcement

| gate | holds |
|---|---|
| `TestCompatiblePresetsMatchPrusaSlicer` | rules 3 to 5, against `--query-print-filament-profiles` of the PrusaSlicer installed on the machine |
| `TestResolvedSettingsMatchPrusaSlicer` | rules 2 and 11, against `--save` of that PrusaSlicer |
| `TestNoSettingThatRunsACommandOrWritesAFileIsSafe` | rule 9 |
| `TestEverySafeSettingIsANumberASwitchOrAChoiceOfAPrintOrFilament` | rule 9, over every setting of the table |
| `TestASavedProfileIsThreePresetsThatMakeItWholeAgain` | rule 7 |
| `TestTheRealSlicerSlicesAPlateWithPresetsAndOverrides` | rules 10 and 11, through a real PrusaSlicer and its G-code |
| `TestCreatesAtTheLastPlaceMakeOnePreset`, `TestAWriteSentAgainIsTheSameWrite`, `TestADeletedPresetIsNotMadeAgain` | rule 8: one step, a retry makes nothing twice, and a deleted preset stays deleted |
| `TestAPersonCannotReadOrChangeAnothersPresets`, `TestAPresetIsHeldToThePresetsAndTheSettingsAJobTakes` | rule 8: the owner alone, and rule 9 for a person's preset |

The tests against PrusaSlicer skip on a machine without one.
`PRUSASLICER_BINARY` names one for the first two, and `SLICER_INTEGRATION=1`
with `SLICER_BINARY` runs the last.

## rejected

| option | why not |
|---|---|
| Ask the PrusaSlicer command line which presets fit, on each request | A second for each printer, a data folder with the models installed, and no saved profiles. |
| Keep a copy of the bundle in the module | It drifts from the slicer that slices, and the module would offer presets that slicer does not have. |
| Shared presets of every person in the module's settings | Only an administrator may write those settings, so every person who saves a preset would need to be one. |
| A person's presets in that person's module store | A preset and the list of presets were two records, and one could be kept without the other. |
| A hand-written list of the settings a job may change | It differs from the slicer as soon as PrusaSlicer adds a setting. |

## open items

- A job loads the one filament into every extruder of a printer.
- Unpacking the bundle of an AppImage runs the AppImage once.
- A text PrusaSlicer has not translated to Czech shows in English.
