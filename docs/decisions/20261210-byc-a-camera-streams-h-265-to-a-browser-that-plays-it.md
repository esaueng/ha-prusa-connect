---
title: "ADR-20261210-byc: a camera streams H.265 to a browser that plays it"
description: "An RTSP camera may send H.264 or H.265. The host relays either one over WebRTC unchanged, in the codec the browser's offer names, and answers CAMERA_CODEC_NOT_PLAYABLE to a browser that names neither."
date: 2026-12-10
status: proposed
supersedes: []
amends:
  - ADR-20261106-ypn
tags:
  - adr
  - cameras
---
# ADR-20261210-byc: a camera streams H.265 to a browser that plays it

<!-- nav:related -->
> [!NOTE]
> Index: [decisions](README.md) | Related: [ADR-20261106-ypn](20261106-ypn-a-camera-is-one-generic-type-with-a-still-source-and-an.md)

Many IP cameras send H.265, also called HEVC. A UniFi Protect camera does when
its Enhanced Encoding setting is on. The `rtsp` driver refused such a camera,
because no browser played H.265 over WebRTC, the protocol the host uses to
send a camera's video to a browser.

That has changed. Chrome plays H.265 over WebRTC from version 136 on desktop
and Android when the device can decode it in hardware
([Chrome 136](https://developer.chrome.com/release-notes/136),
[intent to ship](https://groups.google.com/a/chromium.org/g/blink-dev/c/3h8lL8a377c)).
Safari plays it on Apple devices
([WebKit](https://lists.webkit.org/pipermail/webkit-changes/2024-January/296849.html)).
Firefox does not
([bug 2014236](https://bugzilla.mozilla.org/show_bug.cgi?id=2014236)).

The host still decodes nothing. It reads where each NAL unit and each picture
ends, and copies the bytes into RTP packets. A NAL unit is one piece of an
H.264 or H.265 stream, such as a slice of a picture or a parameter set.

## rules

1. `sdk/cameraapi` has the format `h265/annexb`: an H.265 elementary stream
   with Annex-B start codes. Camera contract 1.1.0 adds it.
2. The `rtsp` driver reads the first H.264 or H.265 video track a camera
   describes. It declares both formats, because the codec is known only when
   the camera answers DESCRIBE. The codec the camera described last comes
   first.
3. `Open` in the codec the camera does not send is refused with
   `ErrFormatNotSupported` after DESCRIBE and before SETUP.
4. The driver refuses a track with SRTP keys (`a=crypto`) with
   `ErrEncrypted`, and an H.265 track whose `sprop-max-don-diff` is above
   zero with `ErrNoVideo`. It reads plain RTP in decoding order only.
5. The host opens a live view in the first declared stream format whose
   codec the browser can receive. The offer names that codec on its one
   video section, the browser receives on it, and the media engine
   negotiates it. The relay sends that codec unchanged. An offer of more
   than one video section is refused with 400, because a camera is one track.
6. When no declared stream opens and one was passed over because the browser
   cannot receive its codec, the host answers 406
   `core.validation/CAMERA_CODEC_NOT_PLAYABLE` with the codec as a param. The
   codec is the one a stream opened in, settled by opening the candidates
   and not read off the declaration. A camera that opens none answers 404. The camera's picture shows that codec and
   what the person can do.
7. `generic` with an `rtsp://` or `rtsps://` stream address declares both
   codecs, in the order the `rtsp` driver gives. This amends
   ADR-20261106-ypn rule 2, where such an address was an H.264 stream.

## enforcement

The tests named here are in the package the rule is about.

| rule | gate |
|---|---|
| 1 | `TestTheFormatVocabularyIsClosed` in `sdk/cameraapi` |
| 2 | `TestAnH265CameraIsAnAnnexBStream` and `FuzzH265DepacketizerTakesAnyPacket` in `rtsp` |
| 3 | `TestAskingForTheOtherCodecIsRefusedBeforeSetup` in `rtsp` |
| 4 | `TestTheVideoTrackIsChosenOrRefusedWithAReason` in `rtsp` |
| 5 | `TestTheLiveViewIsOpenedInACodecTheBrowserPlays` in `internal/app` |
| 5 | `TestAnOfferOfAnotherH265ProfileDoesNotCountAsH265` in `webrtc` |
| 6 | `TestAnOfferWithoutH265IsRefusedForAnH265Camera`, and the Cameras tab's test |
| 7 | `TestTheStreamAddressDecidesTheFormat` in `generic` |

## rejected

| option | why not |
|---|---|
| [convert H.265 to H.264 on the server](#why-the-server-does-not-convert-the-video) | the server would decode and encode every picture |
| ask the camera for H.264 | RTSP has no request for a codec |
| learn the codec when the camera is declared | the camera may be off, and its owner can change the codec later |
| one format, `h26x/annexb`, for both codecs | a browser has to be told the codec before the first byte |
| decrypt SRTP | the same address without `?enableSrtp` sends plain RTP, and TLS still protects it |

### Why the server does not convert the video

Converting means decoding and encoding every picture for every viewer. A
Raspberry Pi 5 has no hardware video encoder. The server would also need
ffmpeg, a large program outside the single binary it ships as. A person who
needs the camera in Firefox can set the camera to H.264 instead.
