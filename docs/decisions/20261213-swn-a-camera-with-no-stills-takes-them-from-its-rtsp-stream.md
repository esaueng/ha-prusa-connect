---
title: "ADR-20261213-swn: a camera with no stills takes them from its RTSP stream"
description: "A Generic camera that sends no pictures and has no snapshot address gets its still image from one frame of its RTSP stream, decoded by ffmpeg."
date: 2026-12-13
status: proposed
supersedes: []
amends: []
tags:
  - adr
---
# ADR-20261213-swn: a camera with no stills takes them from its RTSP stream

<!-- nav:related -->
> [!NOTE]
> Index: [decisions](README.md) | Amended by [ADR-20261222-adf](20261222-adf-one-camera-player-with-live-states-and-one-large-view.md) rule 10

Many cameras, such as those behind a UniFi Protect console, offer an RTSP
stream and no still image. A Generic camera with only a stream address shows
nothing in its thumbnail or on the camera wall until somebody plays it. The
RTSP driver relays the stream and decodes nothing, so this server has no
picture to serve.

## rules

1. A Generic camera with an `rtsp://` or `rtsps://` stream address and no
   `snapshot_url` answers a snapshot with the last picture the camera sent.
   While it has sent none, it answers with one frame of the stream.
2. Open the stream through the camera's RTSP driver, in its first H.264 or
   H.265 format, so the driver's credentials and redirect rules apply. When
   the camera refuses that format, try the next. Pipe
   the elementary stream into `ffmpeg` from `PATH` on standard input, and
   read one JPEG from its standard output. Never give `ffmpeg` the address,
   so no password or token shows in the process list, and send its error
   output nowhere.
3. Keep the result of a take, a picture or a failure, for 5 seconds. Callers
   who arrive during a take share it. A caller waits at most 8 seconds, and
   stops before its own deadline, so it never outlasts the host's 10 second
   call limit. A caller who stops waiting gets the last image when it is
   under a minute old, with the time it was taken. A page of cameras then opens each stream at most every 5
   seconds. Bound one take, opening the stream included, to 20 seconds and
   8 MiB. The RTSP driver ends a handshake when its caller's context ends,
   even inside the session timeout the camera announced.
4. A failed take is no frame: the server answers with no picture and logs
   nothing, as for a camera that has sent none.
5. Without `ffmpeg` on `PATH`, the camera answers as before: it has produced
   no frame.
6. Install `ffmpeg` in the Home Assistant app image.

## enforcement

The `streamstill` tests run a stand-in `ffmpeg` and stream. They check that
`ffmpeg` reads the opened stream and gets no address. A picture or a failure
is reused within 5 seconds, and callers share a take and may leave it. A
caller hears there is no frame, or gets the last image, before its deadline.
A take ends when `ffmpeg` stops reading or the stream does not open in time, and a refused format is
followed by the next. Output that is not one JPEG, or is too
large, is no frame. The RTSP driver tests check that a PLAY the camera never answers ends with
the caller's context. The Generic camera tests check the order: a sent picture first, a
stream frame while there is none, and nothing without `ffmpeg`. The Home
Assistant app check encodes a JPEG with the installed `ffmpeg` as the server's
user.

## rejected

| option | why not |
|---|---|
| Decode H.264 and H.265 in Go | No maintained pure Go decoder covers both, and writing one is out of scope |
| Keep each stream open and hold its newest frame | A camera wall would hold every stream open all the time |
| A setting that turns stream stills on | An empty snapshot address already means the camera has no stills of its own |
