#!/usr/bin/env bash
# Refuses a credential in the files a commit would carry. `make secrets-check`
# runs it, and CI runs that target on every event.
#
# gitleaks reads every file under the directory it is given, ignored ones
# included, so a local .env or a build under bin/ would fail the run. The scan
# reads a copy of the files git tracks or would add instead, which on a clean
# checkout is the same set CI reads.
#
# With a RANGE argument, such as `main..HEAD`, it also reads every commit in
# the range: the content each commit added, including a file a later commit
# deleted again, and the commit messages. A credential that was committed and
# then removed is still public in the history, so the scan of the files alone
# misses it. A merge commit is read as its diff against its first parent, so a
# credential added while resolving a conflict shows too. CI passes the range
# the event added.
#
# .gitleaks.toml holds the rules and the fixture values that pass. A finding is
# printed with the value redacted. To fix one, remove the credential and revoke
# it, or add the exact value to .gitleaks.toml when it is a made-up fixture.
set -euo pipefail

RANGE=${1:-}

GITLEAKS_VERSION=v8.30.1

ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT"

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT INT TERM

# -c lists a tracked file deleted from the working tree too, which tar cannot read.
git ls-files -z -co --exclude-standard |
	while IFS= read -r -d '' f; do [ -f "$f" ] && printf '%s\0' "$f"; done |
	tar --null -T - -cf - | tar -xf - -C "$TMP"

echo "scanning $(find "$TMP" -type f | wc -l | tr -d ' ') files with gitleaks $GITLEAKS_VERSION"
cd "$TMP"
go run "github.com/zricethezav/gitleaks/v8@$GITLEAKS_VERSION" dir . \
	--config .gitleaks.toml --redact --no-banner --verbose
echo "OK    no credential found in the files"

if [ -n "$RANGE" ]; then
	cd "$ROOT"
	echo "scanning the commits in $RANGE and their messages"
	go run "github.com/zricethezav/gitleaks/v8@$GITLEAKS_VERSION" git . \
		--config .gitleaks.toml --log-opts="--diff-merges=first-parent $RANGE" --redact --no-banner --verbose
	git log --format=raw "$RANGE" |
		go run "github.com/zricethezav/gitleaks/v8@$GITLEAKS_VERSION" stdin \
			--config .gitleaks.toml --redact --no-banner --verbose
	echo "OK    no credential found in the commits"
fi
