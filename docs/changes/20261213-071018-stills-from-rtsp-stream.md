### Added

- A Generic camera with an RTSP stream and no snapshot address now has still pictures. Until the camera sends a picture of its own, the server takes one frame from the stream with ffmpeg, at most every 5 seconds. The thumbnail and the Camera wall card show it, and the Home Assistant app includes ffmpeg.
