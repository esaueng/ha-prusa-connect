#!/bin/sh
# Paints two meshes with the TriangleSelector of PrusaSlicer 2.9.2, then has
# PrusaSlicer 2.9.2 save each project again, so the files here are written by
# it. PRUSASLICER names its executable, such as
# PrusaSlicer.app/Contents/MacOS/PrusaSlicer. The sources come from GitHub.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
tag=version_2.9.2
for f in TriangleSelector.cpp TriangleSelector.hpp; do
  curl -sfL -o "$work/$f" "https://raw.githubusercontent.com/prusa3d/PrusaSlicer/$tag/src/libslic3r/$f"
done
curl -sfL "https://gitlab.com/libeigen/eigen/-/archive/3.4.0/eigen-3.4.0.tar.gz" | tar xz -C "$work"
c++ -std=c++17 -O1 -DNDEBUG -I"$here/harness/include" -I"$work" -I"$work/eigen-3.4.0" \
  "$here/harness/main.cpp" "$work/TriangleSelector.cpp" -o "$work/paint"
"$work/paint" "$work"
for name in box ball; do
  triangles=$(grep -c '<triangle ' "$work/$name.model")
  python3 -I "$here/pack.py" "$work/$name.model" "$work/$name.3mf" "$triangles"
  "$PRUSASLICER" --export-3mf --output "$here/prusaslicer-2.9.2-paint-$name.3mf" "$work/$name.3mf"
  cp "$work/$name.json" "$here/paint-$name.json"
done
