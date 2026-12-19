#!/bin/sh
# A merged squash message put another commit summary after the Changelog line.
# Keep its SHA-specific exception tied to the exact fragment it shipped.
set -e

case "$0" in
*/*) cd "${0%/*}/.." ;;
esac

sha=982dbcc304377a73bd427326e8aba82b4d26a247
fragment=docs/changes/20261219-164955-printer-registration-token.md
trailer=$(git log -1 --format=%B "$sha" | sed -n 's/^Changelog: //p' | head -1)
[ -n "$trailer" ]
git show "$sha:$fragment" |
    awk '/^- / {
        line = substr($0, 3)
        cut = index(line, ". ")
        print cut ? substr(line, 1, cut) : line
    }' |
    grep -Fxq -- "$trailer"
grep -Eq "^$sha no-trailer " scripts/changelog.exceptions
bash scripts/check-changelog.sh "$sha^..$sha" >/dev/null
echo "✓ squash changelog exception matches its shipped fragment"
