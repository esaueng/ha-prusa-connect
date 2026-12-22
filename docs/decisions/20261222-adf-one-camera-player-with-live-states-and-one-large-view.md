---
title: "ADR-20261222-adf: one camera player with live states and one large view"
description: "Every camera picture is drawn by one player that says whether the picture is live, how old it is or that the camera is silent, and every one of them opens the same large view with the print beside it."
date: 2026-12-22
status: proposed
supersedes: []
amends: [ADR-20261106-xm4, ADR-20261213-swn]
tags:
  - adr
  - cameras
---
# ADR-20261222-adf: one camera player with live states and one large view

<!-- nav:related -->
> [!NOTE]
> Index: [decisions](README.md) | Amends [ADR-20261106-xm4](20261106-xm4-a-printer-page-has-a-cameras-tab-and-a-module-draws-under.md), [ADR-20261213-swn](20261213-swn-a-camera-with-no-stills-takes-them-from-its-rtsp-stream.md) | Related: [ADR-20261106-km2](20261106-km2-a-module-offers-camera-types-that-the-core-runs-on-its.md)

A camera's picture was drawn in eight places by five pieces of code. Each had
its own controls, its own words for a failure and its own idea of when to read
a picture. None said how old a picture was, so a camera that had died looked
the same as one that worked. A live view that stopped kept its last frame under
the word Live.

Watching a print is one task, and a person starts it from any of those places.

## rules

### the player

1. Draw every camera picture with `CameraPlayer`. It has three variants:
   `full`, `tile` and `passive`. A new place takes one of them, and a new look
   is a new variant.
2. Keep the last picture when a read fails. Dim it and say how old it is. Only
   a camera that never sent a picture gets words in place of one. This replaces
   rule 4 of ADR-20261106-xm4 for a picture that does not load. A camera that is
   not running still shows no picture.
3. Say what the picture is in one place: live, connecting, reconnecting, or
   its age. Say Live only after the first decoded frame.
4. Treat a live view with no new frame for a few seconds as lost. Open it again
   with a growing wait and a bounded number of tries, then say why it failed
   and offer to try again. Close the old connection before the new one opens,
   because some cameras serve one viewer. For the same reason, read no still
   while a live view is open: a new picture is then its newest frame.
5. Read no picture and run no live view on a hidden page. A picture in a window
   of its own goes on.

### when live starts

6. A camera starts on its still for a person who has not played it. This
   browser remembers that a person left a camera live, and starts it live the
   next time on the printer's page and on a camera card. This amends rule 3 of
   ADR-20261106-xm4.
7. A page of many cameras never starts one live by itself.

### the large view

8. Every player that is not inside a link opens the same large view,
   `CameraMonitor`. It starts live. This amends rule 3 of ADR-20261106-xm4,
   which allowed no larger copy.
9. Draw the print beside the picture, or under it on a phone: the file, the
   progress, the time left and the temperatures. Pause, resume and stop go
   through the same controls as on the Now tab, with the same permission and
   the same question first. A printer with no print shows its state only.

### the still of an RTSP camera

10. When a take fails, answer the last image while it is under a minute old,
    with the time it was taken. This amends rule 4 of ADR-20261213-swn, which
    answered with no picture.

## enforcement

The `CameraStill` and `CameraLive` tests hold rules 2, 4 and 5. The
`CameraPlayer` tests hold rules 2, 3 and 6. The `CameraMonitor` test holds rules
8 and 9, and the camera wall's test holds rule 7. The `streamstill` tests hold
rule 10. Review holds rule 1.

## rejected

| option | why not |
|---|---|
| live wherever a camera is shown | a camera that serves one viewer would be taken by whoever opened a page first |
| a stream shared by all viewers in the server | the right answer to the row above, and a change of its own |
| the large view as a page with an address | closing it would lose the place on the page it was opened from |
| remember live on the server, per person | a phone on a slow link and a wall screen want different answers for one person |
