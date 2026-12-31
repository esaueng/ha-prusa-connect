# Spaghetti detection

This module looks at the camera pictures the server stores while a printer
prints. It warns when several of them look like a failed print, the kind that
ends as a ball of loose filament. When a person allows it for a printer, it
also pauses that printer.

The pictures stay on the server. A trained model scores each of them on the
server's own processor. An administrator downloads the model once, about
50 MB.

The module ships two programs. This directory holds the Go program, which
watches and serves the routes. `ui/` holds the browser bundle, which draws the
Spaghetti tab of a printer, the line on its card and the settings.

## Links

| what | where |
|---|---|
| the rules of this module | [ADR-20261231-spd](../../docs/decisions/20261231-spd-the-server-looks-at-its-own-pictures-for-a-failed-print.md) |
| how a module gets the right to pause one printer | [ADR-20261119-fet](../../docs/decisions/20261119-fet-a-person-lets-a-module-operate-one-printer-from-the-module.md) |
| the project the model is from | [github.com/oliverbravery/PrintGuard](https://github.com/oliverbravery/PrintGuard) |

## Set it up

1. Install **Spaghetti detection** under **Settings > Extensions**.
2. Open its settings and download the model.
3. Open the printer, then **Cameras**, and set **Keep a picture** to
   **Every 30 sec**. The module looks at the stored pictures only.
4. Open the **Spaghetti** tab of the printer. Turn on **Pause the print** there
   when the module may pause it. It is off by default, and turning it on takes
   the right to administer the printer.

## How it decides

| step | rule |
|---|---|
| when it looks | the printer prints, its switch is on, and a camera stored a picture |
| what a score is | how likely the picture shows a failure, from 0 to 1 |
| what a bad score is | 0.85 and up. **Fewer alerts** makes it 0.93 and **More alerts** 0.70 |
| when it warns | the newest picture is bad, one of the two before it is bad, and a second look at the whole picture agrees |
| how often it warns | once for a print, until a person says that the print is fine or resumes it. It then waits ten minutes |
| when it pauses | with the first alert of a print, on a printer a person allowed it for. A later alert of that print only warns |

In the test its author published, the model found 26 of 47 failed prints and
warned on 7 of 221 good ones. A warning can be wrong and a failure can be
missed, so it does not replace a look at the printer.

An alert is also an event, `alert`, on the server's event stream. An event
sink such as MQTT or a webhook passes it on to a phone or to Home Assistant.

## The model

The model is **PrintGuard Standard 3.2.0**, Copyright (C) 2026 Oliver Bravery.
Its license is [AGPL-3.0-only, or a commercial one from the
author](https://github.com/oliverbravery/PrintGuard/blob/v3.2.0/models/LICENSE.md).
This repository and its releases hold no copy of it. The module downloads three
files from the author's repository when an administrator asks for them, and
checks each one against the digest in `internal/detector/files.go`.

Whoever offers a server with this model to other people over a network, or
passes the model on, has to meet that license.

`internal/onnx` runs the model. It is written for this module and holds no
code of PrintGuard.

## Commands

| command | does |
|---|---|
| `make -C extensions check EXT=spaghetti-detection` | test both halves, pack a release and install it into a demo |
| `make test` | build, vet and test the Go half, in this folder |
| `pnpm run check` in `ui/` | lint, type-check and test the browser half in Chromium |
| `python testdata/make.py` | write the small models the tests run |

| path | purpose |
|---|---|
| `main.go` | the handshake with the server, the settings, the wiring |
| `internal/onnx/` | the reader and the operations of a model file |
| `internal/vision/` | from a picture to a score |
| `internal/detector/` | the download of the model, its digests, and its time in memory |
| `internal/watch/` | which pictures are looked at, the rule of an alert, the pause |
| `internal/store/` | the choices and the alerts on the disk |
| `internal/routes/` | the HTTP routes and their refusal codes |

## Configuration

| key | type | default | summary |
|---|---|---|---|
| `threads` | int | `0` | The threads one look at a picture may use. 0 takes half the processor, and at most 4. |
