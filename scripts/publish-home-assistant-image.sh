#!/bin/sh
# Build the image of one Home Assistant app archive and push it as
# ghcr.io/esaueng/<arch>-ha-prusa-connect:<app version> (ADR-20261213-5gj).
# The caller has signed in to ghcr.io and passes the same credentials in
# ACTOR and GH_TOKEN, and runs one publisher per architecture at a time.
set -eu
: "${ACTOR:?}" "${GH_TOKEN:?}"

[ "$#" -eq 1 ] || { echo "Usage: $0 <app archive>" >&2; exit 2; }
archive=$1
case "$archive" in
    *-amd64.tar.gz) arch=amd64 docker_arch=amd64 ;;
    *-aarch64.tar.gz) arch=aarch64 docker_arch=arm64 ;;
    *) echo "The archive name must end in -amd64.tar.gz or -aarch64.tar.gz." >&2; exit 2 ;;
esac

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
tar -xzf "$archive" -C "$work"
app=$work/ha-prusa-connect
version=$(sed -n 's/^version: "\(.*\)"$/\1/p' "$app/config.yaml")
printf '%s\n' "$version" | grep -Eqx '[0-9]+\.[0-9]+\.[0-9]{14}'
name=esaueng/$arch-ha-prusa-connect
image=ghcr.io/$name:$version

# A version names one build. Two commits in one second share a version, and
# Home Assistant would not see the second image as an update.
# Only a registry that answers "not found" lets the push go ahead.
token=$(curl -fsS -u "$ACTOR:$GH_TOKEN" \
    "https://ghcr.io/token?scope=repository:$name:pull,push" | sed -n 's/.*"token":"\([^"]*\)".*/\1/p')
[ -n "$token" ]
status=$(curl -sS -o /dev/null -w '%{http_code}' --head -H "Authorization: Bearer $token" \
    -H 'Accept: application/vnd.oci.image.index.v1+json, application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.v2+json, application/vnd.docker.distribution.manifest.list.v2+json' \
    "https://ghcr.io/v2/$name/manifests/$version")
case "$status" in
    200)
        echo "$image is already published. It stays as it is." >&2
        printf '%s\n' "$image"
        exit 0
        ;;
    404) ;;
    *)
        echo "ghcr.io answered $status for $image, so the push waits for the next build." >&2
        exit 1
        ;;
esac
docker buildx build --platform "linux/$docker_arch" \
    --label "io.hass.type=addon" --label "io.hass.arch=$arch" \
    --label "io.hass.version=$version" \
    --tag "$image" --push "$app"
printf '%s\n' "$image"
