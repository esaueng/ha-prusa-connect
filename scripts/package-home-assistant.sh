#!/bin/sh
set -eu

usage() {
    echo "Usage: $0 <amd64|aarch64> <output directory>" >&2
    exit 2
}
[ "$#" -eq 2 ] || usage
case "$1" in
    amd64) docker_arch=amd64 ;;
    aarch64) docker_arch=arm64 ;;
    *) usage ;;
esac

mkdir -p "$2"
output=$(cd "$2" && pwd -P)
cd "$(dirname "$0")/.."

staging=$(mktemp -d)
trap 'rm -rf "$staging"' EXIT
app=ha-prusa-connect
app_source=deploy/home-assistant/$app
package=$staging/$app
mkdir "$package"
cp "$app_source/Dockerfile" "$app_source/README.md" "$app_source/run.sh" "$app_source/server.yaml" LICENSE "$package/"
cp -R "$app_source/translations" "$package/"
# Home Assistant offers an update only for a version newer than the installed
# one, and Supervisor rebuilds an app only while the two versions match. So the
# version orders the builds by commit time: the major and minor parts of
# VERSION, then the commit's UTC time as YYYYMMDDHHMMSS. Supervisor tags the
# app's image with the version, and a newer commit on main has a later time.
toplevel=$(git rev-parse --show-toplevel 2>/dev/null || true)
if [ -z "$toplevel" ] || [ "$(cd "$toplevel" && pwd -P)" != "$(pwd -P)" ]; then
    echo 'The app version is the commit time, so package the app from a git checkout of this repository.' >&2
    exit 1
fi
base=$(tr -d '[:space:]' < VERSION)
app_version=${base%.*}.$(TZ=UTC git log -1 --format=%cd --date=format-local:%Y%m%d%H%M%S)
sed -e "s/^arch: .*/arch: [$1]/" -e "s/^version: .*/version: \"$app_version\"/" \
    "$app_source/config.yaml" > "$package/config.yaml"
grep -qx "version: \"$app_version\"" "$package/config.yaml"

version=$(sh scripts/build-version.sh)
docker buildx build --platform "linux/$docker_arch" --target home-assistant-files \
    --file docker/server/Dockerfile --build-arg "BUILD_VERSION=$version" \
    --output "type=local,dest=$package/rootfs" .

archive=$app-$1.tar.gz
COPYFILE_DISABLE=1 tar --numeric-owner -czf "$staging/$archive" -C "$staging" "$app"
mv "$staging/$archive" "$output/$archive"
printf '%s\n' "$output/$archive"
