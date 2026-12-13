FROM debian:trixie-slim@sha256:3a39a0592364683e6bab97937b72cad5a8fa6dcbbee90edb3bb48c7f8e94f258

# ffmpeg takes a still image from a camera's RTSP stream for a camera that
# sends none of its own (adapters/camera/streamstill).
RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg \
    && rm -rf /var/lib/apt/lists/*

RUN groupadd --gid 10001 prusa \
    && useradd --uid 10001 --gid 10001 --no-create-home --shell /usr/sbin/nologin prusa \
    && install -d -m 0755 /etc/ssl/certs /usr/local/share/ha-prusa-connect

LABEL org.opencontainers.image.source="https://github.com/esaueng/ha-prusa-connect"
COPY --chmod=0755 rootfs/prusa_connect /prusa_connect
COPY --chmod=0755 rootfs/ha-prusa-connect-config /usr/local/bin/ha-prusa-connect-config
COPY --chmod=0644 rootfs/etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
COPY rootfs/opt/modules/buddy3d-camera /opt/modules/buddy3d-camera
COPY rootfs/opt/modules/server-slicing /opt/modules/server-slicing
RUN chmod -R u=rwX,go=rX /opt/modules/buddy3d-camera /opt/modules/server-slicing \
    && chmod 0755 /opt/modules/buddy3d-camera/buddy3d-camera_linux_* \
        /opt/modules/server-slicing/server-slicing_linux_*
COPY --chmod=0644 server.yaml /usr/local/share/ha-prusa-connect/server.yaml
COPY --chmod=0755 run.sh /usr/local/bin/ha-prusa-connect

ENTRYPOINT ["/usr/local/bin/ha-prusa-connect-config", "serve"]
