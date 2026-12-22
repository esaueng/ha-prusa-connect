---
title: "ADR-20261222-2a6: the slicer module finds the PrusaSlicer the machine already has"
description: "Server slicing uses a PrusaSlicer in the usual place of the operating system with no setting, and the Home Assistant app carries the one of its Debian release."
date: 2026-12-22
status: proposed
supersedes: []
amends:
  - ADR-20261026-ydf
  - ADR-20261119-r6y
tags:
  - adr
---
# ADR-20261222-2a6: the slicer module finds the PrusaSlicer the machine already has

<!-- nav:related -->
> [!NOTE]
> Index: [decisions](README.md) | Amends [ADR-20261026-ydf](20261026-ydf-the-slicer-extension-slices-with-the-public-prusaslicer.md) and [ADR-20261119-r6y](20261119-r6y-home-assistant-runs-the-server-as-a-local-app.md)

GitHub publishes no Linux build of PrusaSlicer after 2.8.1 for x86-64 and 2.7.4
for arm64. Those builds need GTK, a library for windows and buttons, and the
image of the Home Assistant app had none. So a person installed the
extension and could not slice. Debian 13, the base of that image, packages
PrusaSlicer 2.9.2 for both architectures. It is the release the settings table
of the module is generated from.

## rules

1. At its start, look for a PrusaSlicer in the places a package manager or
   the PrusaSlicer installer uses on this operating system. List the paths in
   `slicers.MachineBinaries`. Take only paths that need an administrator of
   the machine to write.
2. Treat a binary found this way as one named in `local_binaries`: list it by
   the version its banner names, never remove it, and report one that does not
   start. A path with no file is not reported.
3. When `local_binaries` names the same file or version, list that one only.
4. Install the `prusa-slicer` package of Debian in the image of the Home
   Assistant app. Leave out files that only its window reads.
5. Never put a slicer in a release of the module.

## enforcement

`TestThePrusaSlicerOfTheMachineIsFoundWithNoSetting` holds rules 1 to 3. The
Home Assistant archive test installs the extension with no slicer setting and
slices a cube with the vendor presets. It runs on amd64 for a pull request and
on both architectures before a release.

## rejected

| option | why not |
|---|---|
| search `PATH` | a directory on it may be writable by a person who is no administrator |
| build PrusaSlicer without its window in this repository | an hour of build for each architecture and a program this project would then maintain |
| let the page install 2.8.1 from GitHub in the app | the image still needs GTK for it, and 2.8.1 has no presets for the CORE One |

## open items

- The package adds about 560 MB to the installed image. An image with no
  libraries for windows needs a build without them
- Debian 13 stays at 2.9.2. Printers added to PrusaSlicer later have no vendor
  presets until the base image moves to the next Debian release
