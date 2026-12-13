---
title: "ADR-20261213-tre: A printer is updated to official firmware in one confirmed step"
description: "The server finds the newest official Prusa firmware build for a printer's model, checks the file it downloads, puts it on the printer's USB drive and flashes it, after one confirmation and with the permission a flash takes."
date: 2026-12-13
status: proposed
supersedes: []
amends: []
tags:
  - adr
---
# ADR-20261213-tre: A printer is updated to official firmware in one confirmed step

<!-- nav:related -->
> [!NOTE]
> Index: [decisions](README.md)

A person could already update a printer without help from the server. They
download the `.bbf` file from GitHub, upload it on the Files tab and press
Flash. These rules make that one action. The person confirms one build, and the
server does each step the person did, with the same checks. A wrong file, a
wrong model or a flash during a print can stop a printer from working. So every
rule below refuses before the printer is flashed.

## rules

1. Read builds only from the releases of `prusa3d/Prusa-Firmware-Buddy` on GitHub, at most once an hour. After a read that fails, wait five minutes before the next one, and answer the list read before it meanwhile. Never read a draft, a release marked as a prerelease, or a version with a prerelease tag.
2. Offer a build only when its file name names the printer's model as a whole word, such as `MK4S` in `MK4_MK4S_MK3.9_MK3.9S_firmware_8.0.3.bbf`. The INDX build is offered only to an INDX model. A file that names a word the table in `internal/printer/firmware` does not know is skipped.
3. Offer the newest release that carries a build for the model. When that release carries more than one build for it, such as one per language, offer none: the person installs one from the Files tab.
4. Offer a build only when it is newer than the version the printer reports. Never offer an older build, the same build or a build for a version that cannot be compared. Compare versions only in `internal/printer/profile`.
5. Download only over HTTPS, only from GitHub's hosts, redirects included, and only a release download of the repository in rule 1. Stop at the length GitHub declares, and keep the file only when its SHA-256 equals the digest GitHub publishes for it. Offer no build that has no digest.
6. Install only the build the person confirmed. The update request repeats the version and the SHA-256 the offer named, and the server refuses it when the offer now names another build.
7. Take the permission that `core.command.flash` takes, for the offer as well as for the update. A marked verb needs a grant that names it, or ownership of the printer.
8. Put the file at the top of the printer's USB drive through the same transfer a send uses. Then send `core.command.flash` through the same command path a person uses, so the driver refuses it while the printer prints.
9. Never flash when the person stopped waiting before the file landed. A closed page and a Firmware card that went away both end the request. The file stays on the drive and the printer does not restart.
10. Run one update per printer at a time, until its transfer ends, even when the person left before it did.
11. Read nothing from the internet when `core.firmware_updates` is off. The offer then answers `status: off`, and the update is refused with `core.printer/FIRMWARE_UPDATES_OFF`.
12. Flash only a file the printer confirmed whole and in place, at the length sent. Where the printer reported a modification time after the send, the file must still carry it. Otherwise refuse with `core.printer/FIRMWARE_NOT_LANDED`. The printer reads the name once more when it flashes, and that last read cannot be held.

## enforcement

`internal/printer/firmware` tests the choice of build against the real release
file names. It tests the download against a local HTTPS server, and each of
these cases leaves no file behind:

- a changed byte, a short file and a long file
- plain HTTP, another host and another repository
- a redirect off the allowed hosts

`internal/printer/profile` tests the version comparison. `internal/app` tests
the whole update against a fake printer:

- the order of transfer and flash, and the permission in both directions
- a request for another build, and a file that fails its check
- a caller who leaves, and a second update while the first file moves
- a printer that refuses the flash
- a file the printer did not confirm, and a file replaced before the flash

The store and the card in `packages/svelte` test that a card that goes away
ends the request. `TestFirmwareTextIsNeverOrdered` and the forbidigo rule keep
any other package from ordering a reported version.

## rejected

| option | why not |
|---|---|
| Trust the file because it came over HTTPS | A digest catches a file that changed on a mirror or on the way, and costs one hash. |
| Check Prusa's signature on the server | The printer's bootloader already checks it. A copy here would have to follow every change to the format. |
| Choose a MINI build by the language the person reads | Each MINI build holds two languages. A wrong guess leaves the printer in a language its users may not read. |
| Flash in the background after the caller leaves | The person would not see the printer about to restart, and might start a print in the meantime. |
| Read the release list when the server starts | It would contact GitHub with no page open. A server with no internet access would log a failure at every start. |

## open items

- The printer checks Prusa's signature, so a build from a fork that Prusa did not sign stops at the printer. Nothing here offers such a build.
- The MINI is never updated in one step while its builds come one per language pair.
