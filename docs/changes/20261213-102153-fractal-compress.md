### Security

- The bundled Fractal module is 1.0.1, built with `github.com/klauspost/compress` v1.20.5. It fixes GHSA-fpmh-frq8-7rj8 (CVE-2026-116591), where a zstd frame of two blocks panics the decoder, and a server with Fractal 1.0.0 installed is offered the update.
