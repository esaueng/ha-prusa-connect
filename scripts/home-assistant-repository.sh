#!/bin/sh
# Write the Home Assistant app repository that the ha-app branch holds
# (ADR-20261213-5gj): repository.yaml and the app's folder, whose
# config.yaml names the prebuilt image of one version.
set -eu

usage() {
    echo "Usage: $0 <app version> <output directory>" >&2
    exit 2
}

[ "$#" -eq 2 ] || usage
version=$1
if ! printf '%s\n' "$version" | grep -Eqx '[0-9]+\.[0-9]+\.[0-9]{14}'; then
    echo "The app version is the major and minor version and a commit time, such as 0.1.20261210082007." >&2
    exit 1
fi
mkdir -p "$2"
output=$(cd "$2" && pwd -P)
cd "$(dirname "$0")/.."

app=ha-prusa-connect
app_source=deploy/home-assistant/$app
image="ghcr.io/esaueng/{arch}-$app"

rm -rf "${output:?}/$app"
mkdir "$output/$app"
cp "$app_source/README.md" LICENSE "$output/$app/"
cp -R "$app_source/translations" "$output/$app/"
awk -v version="$version" -v image="$image" '
    /^#/ { next }
    /^version: / { print "version: \"" version "\""; print "image: " image; next }
    { print }
' "$app_source/config.yaml" > "$output/$app/config.yaml"
grep -qx "version: \"$version\"" "$output/$app/config.yaml"
grep -qx "image: $image" "$output/$app/config.yaml"

cat > "$output/repository.yaml" <<YAML
name: ha-prusa-connect
url: https://github.com/esaueng/ha-prusa-connect
maintainer: esaueng
YAML
cat > "$output/README.md" <<'MARKDOWN'
# ha-prusa-connect app repository

The Home Assistant app workflow writes this branch. Add
`https://github.com/esaueng/ha-prusa-connect#ha-app` under
**Settings > Apps > App store > ⋮ > Repositories**. Home Assistant then
offers each new version as an update.
MARKDOWN
