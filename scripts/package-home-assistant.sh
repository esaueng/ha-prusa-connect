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
# Home Assistant offers an update when the app's version differs from the
# installed one, so each commit gets its own version: the major and minor parts
# of VERSION, the number of commits in the history, then the commit. Two
# branches can hold the same number of commits, and the commit tells them
# apart. Supervisor tags the app's image with the version, and a Docker tag
# cannot hold a plus sign, so a hyphen joins the commit. A shallow clone would
# count only the commits it fetched.
toplevel=$(git rev-parse --show-toplevel 2>/dev/null || true)
if [ -z "$toplevel" ] || [ "$(cd "$toplevel" && pwd -P)" != "$(pwd -P)" ]; then
    echo 'The app version counts commits, so package the app from a git checkout of this repository.' >&2
    exit 1
fi
if [ "$(git rev-parse --is-shallow-repository)" != false ]; then
    echo 'The app version counts every commit. Fetch the full history with git fetch --unshallow.' >&2
    exit 1
fi
base=$(tr -d '[:space:]' < VERSION)
app_version=${base%.*}.$(git rev-list --count HEAD)-$(git rev-parse --short=12 HEAD)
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
