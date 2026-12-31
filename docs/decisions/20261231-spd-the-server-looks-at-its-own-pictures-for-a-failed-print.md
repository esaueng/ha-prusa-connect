---
title: "ADR-20261231-spd: the server looks at its own pictures for a failed print"
description: "An extension of this repository scores the stored camera pictures of a running print with the PrintGuard model, warns of a failed print, and pauses a printer only when a person allowed it."
date: 2026-12-31
status: accepted
supersedes: []
amends: []
tags:
  - adr
  - extensions
  - cameras
---
# ADR-20261231-spd: the server looks at its own pictures for a failed print

<!-- nav:related -->
> [!NOTE]
> Index: [decisions](README.md) | Builds on [ADR-20261119-fet](20261119-fet-a-person-lets-a-module-operate-one-printer-from-the-module.md) and [ADR-20261128-gyj](20261128-gyj-the-home-assistant-app-packages-the-buddy3d-extension.md)

A print that comes loose from the bed goes on for hours and ends as a ball of
filament. The server already stores camera pictures of a print. The extension
`extensions/spaghetti-detection` looks at them and warns.

## rules

1. Look at the pictures the server stored, on the server. Open no camera and
   send no picture anywhere.
2. Never put the model in this repository, in a release of the extension or in
   an image. Its license is AGPL-3.0-only or a commercial one, and it is the
   work of its author.
3. Download the model only when an administrator asks for it. Before that, show
   its name, its author, its license and its size.
4. Pin the version of the model and the SHA-256 of each file in
   `internal/detector/files.go`. Refuse a file with another digest, after the
   download and at each load.
5. Write the code that runs the model for this extension. Copy no code from a
   project under the GPL or the AGPL.
6. Raise an alert only on several bad pictures of one camera, and only when a
   second look at the whole picture agrees. Raise one alert for a print until
   a person ends it.
7. Pause a printer only with a grant on that printer, which a person writes
   from the Spaghetti tab as ADR-20261119-fet says. Ask the server for it
   before each pause. No printer has the grant after an install.
   Pause a print with its first alert only, while that alert stands and the
   server says that the same print still runs. A person who let a print go on
   is not overruled, also after a restart.
8. Say on the tab why nothing is looked at: the model is missing, no camera
   stores pictures, the last picture is old, or a picture could not be read.
   Never show an old result as the present one.
9. Carry the extension in the Home Assistant app beside Server slicing, and
   offer it through `core.modules_local`.

## enforcement

| rule | what holds it |
|---|---|
| 3 | `TestWhoMayChangeWhat`, and "name the author and the license before the download" in `detector-settings.svelte.test.ts` |
| 4 | `TestAFailedDownloadSaysWhyAndKeepsNothing`, `TestAChangedFileIsMissing` |
| 6 | `TestTheRule`, `TestTheSecondOpinionCanCallItOff`, `TestAFailedPrintRaisesOneAlertAndIsNotPaused` |
| 7, the grant | `TestAFailedPrintRaisesOneAlertAndIsNotPaused`, `TestAGrantedPrinterIsPaused` |
| 7, the print | `TestAPauseThatIsNoLongerRightIsNotSent`, `TestARestartKeepsWhatAPersonSaid` |
| 8 | `spaghetti-tab.svelte.test.ts`, `TestAnOldPictureSaysNothing` |
| 9 | the Home Assistant archive test installs it from the app and reads its state |

Rules 1, 2 and 5 are held by review.

## rejected

| option | why not |
|---|---|
| the model of Obico | its code is AGPL-3.0, it runs as a server of its own, and it takes a container beside the app |
| the smaller PrintGuard models | in the author's test of 47 failed prints, Legacy found none, Light found 17 and Standard found 26 |
| ONNX Runtime through cgo | the image builds with no C compiler, and the library has no build for each platform an extension ships |
| a service on the internet that looks at the pictures | the pictures show a person's home, and the server works with no internet |
| pause on by default | the model is wrong on some good prints, and a pause can ruin one |
| train a model here | there are no labelled pictures to train it with |

## open items

- The extension sends no message to a phone by itself. An event sink passes
  the event `alert` on
- The numbers above are from the author of the model. The extension has not
  been measured on a set of pictures of its own
