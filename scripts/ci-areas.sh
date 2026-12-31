#!/usr/bin/env bash
# Says which areas of the tree a change touches, so that a job in
# .github/workflows/ci.yml whose inputs did not change can skip.
# ADR-20261222-qjs says which jobs may skip and why.
#
# Usage:
#   bash scripts/ci-areas.sh BASE HEAD   reads `git diff --name-status -M BASE HEAD`
#   bash scripts/ci-areas.sh             reads lines of that form on standard input
#   bash scripts/ci-areas.sh --all       says that every area changed, for the
#                                        nightly run and a run a person starts
#
# A line is a status letter, a tab and a path. A rename or a copy carries two
# paths. A line with no tab is read as a changed path.
#
# Standard output is one line per area, `name=true` or `name=false`, and then
# `extensions=`, a JSON list of the extensions whose gate must run. That is
# the form GITHUB_OUTPUT reads. Standard error names the areas each path gave,
# so a run says why a job ran.
#
# The areas:
#
#   all      a path that decides what every job runs, or a path no rule below
#            names. Every area and every extension is then true
#   go       the Go modules, and every file outside them that Go code reads
#   web      the client packages, the web app, and every file they read
#   docs     the prose: docs/ and every Markdown file
#   changes  the changelog fragments under docs/changes/
#   removed  a path was deleted or renamed. A link in the documentation can
#            name any file in the tree
#
# The narrow areas. Each names the paths most likely to break a slow suite, so
# a pull request runs that suite only for them. The nightly run runs it always:
#
#   image    what the container image and the Home Assistant app are built from
#   modules  what a third party builds from: the sdk, the client packages as a
#            registry serves them, the examples, the modules under packages/,
#            and the event sink adapters that need a real broker
#   sign_in  a path that reaches the sign-in at an identity provider
#
# A path that only the repository gates read gives no area.
# internal/arch/ci_areas_test.go runs this script. It also refuses a file that
# Go code or the web packages read when this script puts that file in another
# area.
set -euo pipefail

all=false
go=false
web=false
docs=false
changes=false
removed=false
image=false
modules=false
sign_in=false

# The extensions whose gate must run, with a space around each name. An
# extension is a folder under extensions/ that holds a module.yaml.
every_extension=" "
for manifest in "$(dirname "$0")"/../extensions/*/module.yaml; do
	every_extension="$every_extension$(basename "$(dirname "$manifest")") "
done
extensions=" "

# The paths that decide whether the sign-in works.
sign_in_paths='^scripts/check-oidc-providers\.sh$
^docker/(keycloak|authentik|authelia)-fixture/
^docker/mock-oidc/
^frontend/test/oidc/
^sdk/authapi/
^adapters/auth/
^internal/platform/auth/
^internal/app/(auth|authsetup|accounts|bearer|principal|setup[a-z]*)(_test)?\.go$
^internal/app/config/setup
^internal/app/resourcehost/principal
^internal/app/builtin/adapters\.go$
^internal/authz/(bootstrap|orgrole)(_test)?\.go$
^internal/transport/http/httpapi/(auth|setup[a-z]*)(_test)?\.go$
^internal/transport/http/loginguard/
^packages/svelte/src/shell/(setup-wizard|sign-in|first-run)/
^packages/svelte/src/data/(session|setup-flow)\.
^packages/svelte/src/data/services/auth\.
^packages/svelte/src/domain/principal\.
^packages/svelte/locales/en\.(setupWizard|signIn|firstRun)\.json$
^frontend/src/app\.svelte$
^frontend/src/lib/first-run\.
^frontend/src/lib/stores/(session-expiry|signed-in)\.'

# areas_of prints the areas of one path. The first pattern that matches wins,
# so a narrow pattern comes before a wide one. `extensions` stands for every
# extension, and `extension:NAME` for one.
areas_of() {
	case "$1" in
	# The sign-in lane's own inputs: the script `make oidc-providers-check`
	# runs and the fixtures of the three providers. No other job reads them,
	# and the sign-in list above names each of them.
	scripts/check-oidc-providers.sh | docker/keycloak-fixture/* | docker/authentik-fixture/* | \
		docker/authelia-fixture/*)
		echo "" ;;

	# Deciding what a job runs or what it runs with: the workflow, its setup
	# and this script, the toolchain pins, the core's dependencies, and what
	# git leaves out of a checkout.
	.github/workflows/ci.yml | .github/actions/* | scripts/ci-areas.sh | go.mod | go.sum | go.work | \
		go.work.sum | .nvmrc | VERSION | package.json | .npmrc | docker-compose*.yml | \
		.gitattributes | .gitignore | */.gitignore)
		echo all ;;

	# Read only by the repository gates, which run on every change: the commit,
	# changelog, writing, Makefile, secret and Go version checks, actionlint and
	# the architecture tests.
	scripts/changelog.exceptions | scripts/check-changelog.sh | scripts/check-changes.sh | \
		scripts/check-commit-style.sh | scripts/check-docs-commit-scope.sh | scripts/check-hooks.sh | \
		scripts/check-go-version.sh | scripts/go-releases.tsv | \
		scripts/check-makefile.sh | scripts/check-release-changelog.sh | scripts/check-secrets.sh | \
		scripts/check-writing-style.sh | scripts/ci-local.sh | scripts/cut-release-changelog.sh | \
		scripts/new-*.sh | scripts/test-changelog-squash-exception.sh | scripts/writing-style.baseline | \
		.githooks/* | .github/* | .gitleaks.toml)
		echo "" ;;

	# The other scripts, each in the area of the job that runs it. A script no
	# line names runs everything.
	scripts/check-docs-*.sh)
		echo docs ;;
	scripts/build-cross-full.sh | scripts/check-binary-budget.sh | \
		scripts/check-reachability.sh | scripts/check-side-modules.sh | scripts/reachability.allow)
		echo go ;;
	scripts/check-embedded-app.sh | scripts/check-journey.sh | scripts/check-listing-search.sh)
		echo web ;;
	scripts/check-client-sdk-install.sh | scripts/check-example-spools.sh | \
		scripts/pack-example-modules.sh | scripts/registry-*.sh)
		echo modules ;;
	scripts/check-container-*.sh | scripts/check-home-assistant-app.sh | \
		scripts/home-assistant-repository.sh | scripts/package-home-assistant.sh | \
		scripts/publish-home-assistant-image.sh)
		echo image ;;
	scripts/*)
		echo all ;;

	# Every core lane calls its targets. The narrow lanes do too, and the
	# nightly run holds those to a change here.
	Makefile)
		echo go web docs ;;

	# internal/arch and the tests of the commands read these.
	docker/server/* | .dockerignore | deploy/* | cmd/home-assistant-config/*)
		echo go image ;;
	docker/*)
		echo go modules ;;

	# The changelog fragments. The changelog gates run on every change, and the
	# documentation site checks the links in them.
	docs/changes/*)
		echo changes ;;

	# Under docs/, and read by Go code and by the client package's tests.
	docs/errors/* | docs/vocabularies/*)
		echo go web docs ;;

	# Under docs/, and read or written by Go code: the catalogues and the pages
	# the generators under cmd/ write, and the record one test reads.
	docs/wire/* | docs/extensions/* | docs/decisions/20260825-dee-* | \
		docs/src/content/docs/reference/* | \
		docs/src/content/docs/authorization-vocabulary.md | docs/src/content/docs/capabilities.md | \
		docs/src/content/docs/config.md | docs/src/content/docs/device-issues.md | \
		docs/src/content/docs/device-models.md | docs/src/content/docs/error-codes.md | \
		docs/src/content/docs/event-types.md | docs/src/content/docs/extensions.md | \
		docs/src/content/docs/plugin-wire-protocol.md | docs/src/content/docs/resource-kinds.md | \
		docs/src/content/docs/writing-a-module.md)
		echo go docs ;;

	docs/*)
		echo docs ;;

	# The captures the documentation build renders its API and protocol pages
	# from.
	adapters/events/mqtt/testdata/shipping-asyncapi.yaml | internal/arch/testdata/shipping-sse-asyncapi.yaml | \
		internal/arch/testdata/retired-openapi3.json)
		echo go docs ;;

	# The dependencies of the packages every browser bundle builds from. The
	# image installs them, and so does each extension and each example.
	packages/svelte/package.json | packages/svelte/pnpm-*.yaml | packages/standards/package.json | \
		packages/standards/pnpm-*.yaml | packages/typescript/package.json | packages/typescript/pnpm-*.yaml)
		echo go web image modules extensions ;;
	frontend/package.json | frontend/pnpm-*.yaml)
		echo web image ;;

	# The projects that install the client packages from a registry.
	packages/typescript/testdata/consumers/*)
		echo modules ;;

	# Read by Go code and by the web packages: the generated client, the
	# files of the component library a Go test or generator reads, the test
	# modules both sides load, the document the client is generated from, the
	# Fractal module's client with the fragment it is generated from, and the
	# setpoint bounds the component library holds its editors to.
	packages/typescript/*)
		echo go web modules extensions ;;
	packages/svelte/src/slots/* | packages/svelte/src/i18n/locale.svelte.ts | \
		packages/svelte/locales/en.printerCode.json | packages/svelte/src/styles/tokens.css)
		echo go web extensions ;;
	packages/fractal/client/* | packages/fractal/openapi.json)
		echo go web modules ;;
	# packages/graphql generates its schema from that document too.
	internal/transport/http/httpapi/openapi.json)
		echo go web modules ;;
	internal/printer/profile/bounds.json | test/modules/*)
		echo go web ;;

	# The component library's own tests and stories. An extension's bundle
	# holds neither.
	packages/svelte/*.test.ts | packages/svelte/*.stories.svelte)
		echo web ;;
	packages/svelte/* | packages/standards/*)
		echo web extensions ;;
	frontend/*)
		echo web ;;

	# What the extensions' gates share. The image packs its modules with the
	# two pack scripts.
	extensions/scripts/pack-release.sh | extensions/scripts/write-checksums.sh)
		echo image extensions ;;
	extensions/scripts/* | extensions/Makefile | extensions/extension.mk)
		echo extensions ;;
	# The web app's Storybook serves the fleet-stats bundle, and its stories
	# use the materials client's types.
	extensions/fleet-stats/ui/*)
		echo web extension:fleet-stats ;;
	extensions/materials/client/*)
		echo web extension:materials ;;
	# The image compiles server-slicing without cgo and packs it, and
	# server-slicing reads projects with the reader in threemf.
	extensions/server-slicing/*_test.go)
		echo extension:server-slicing ;;
	extensions/server-slicing/*.go | extensions/server-slicing/go.* | extensions/server-slicing/module.yaml | \
		extensions/server-slicing/*/package.json | extensions/server-slicing/*/pnpm-*.yaml)
		echo image extension:server-slicing ;;
	# The image packs spaghetti-detection too.
	extensions/spaghetti-detection/*_test.go)
		echo extension:spaghetti-detection ;;
	extensions/spaghetti-detection/*.go | extensions/spaghetti-detection/go.* | \
		extensions/spaghetti-detection/module.yaml | extensions/spaghetti-detection/*/package.json | \
		extensions/spaghetti-detection/*/pnpm-*.yaml)
		echo image extension:spaghetti-detection ;;
	extensions/threemf/*_test.go)
		echo extension:threemf extension:server-slicing ;;
	extensions/threemf/*.go | extensions/threemf/go.*)
		echo image extension:threemf extension:server-slicing ;;
	extensions/threemf/*)
		echo extension:threemf extension:server-slicing ;;
	extensions/*/*)
		local name=${1#extensions/}
		echo "extension:${name%%/*}" ;;

	# The web app's tests build the browser half of an example.
	examples/*)
		echo go web modules ;;

	# The image builds an extension of another repository against this sdk.
	sdk/*_test.go)
		echo go ;;
	sdk/*)
		echo go image modules extensions ;;

	# The half of the core that installs, starts and serves an extension.
	internal/extension/* | internal/app/module* | internal/app/resourcehost/* | \
		internal/transport/http/httpapi/module* | cmd/demo/* | cmd/generate-client-sdk/*)
		case "$1" in
		*_test.go) echo go ;;
		*) echo go extensions ;;
		esac ;;

	adapters/events/* | packages/fractal/* | packages/graphql/*)
		echo go modules ;;
	.golangci.yml)
		echo go extensions ;;
	cmd/* | internal/* | adapters/* | test/* | tools/* | config/* | compose/*)
		echo go ;;

	.agents/* | AGENTS.md | CLAUDE.md | README.md)
		echo docs ;;

	# A path no rule names. Nobody has said what reads it, so everything runs.
	*)
		echo all ;;
	esac
}

# add_extension names one extension to check. A folder that is gone, or holds
# no module.yaml, has no gate to run.
add_extension() {
	case "$every_extension" in *" $1 "*) ;; *) return 0 ;; esac
	case "$extensions" in *" $1 "*) return 0 ;; esac
	extensions="$extensions$1 "
}

mark() {
	local path=$1 found
	found=$(areas_of "$path")
	case " $found " in
	*" docs "*) ;;
	*)
		case "$path" in
		docs/*) ;;
		*.md | *.mdx) found="$found docs" ;;
		esac
		;;
	esac
	if printf '%s\n' "$path" | grep -qE "$sign_in_paths"; then
		found="$found sign_in"
	fi
	echo "$path: ${found:-only the repository gates}" >&2
	for area in $found; do
		case "$area" in
		all) all=true ;;
		go) go=true ;;
		web) web=true ;;
		docs) docs=true ;;
		changes) changes=true ;;
		image) image=true ;;
		modules) modules=true ;;
		sign_in) sign_in=true ;;
		extensions) extensions=$every_extension ;;
		extension:*) add_extension "${area#extension:}" ;;
		esac
	done
}

read_changes() {
	local status first second
	while IFS=$'\t' read -r status first second || [ -n "$status" ]; do
		[ -n "$status" ] || continue
		if [ -z "$first" ]; then
			first=$status
			status=M
		fi
		case "$status" in
		D* | R*) removed=true ;;
		esac
		mark "$first"
		if [ -n "$second" ]; then
			mark "$second"
		fi
	done
}

if [ "$#" -eq 1 ] && [ "$1" = --all ]; then
	all=true
elif [ "$#" -eq 2 ]; then
	diff=$(git diff --name-status -M "$1" "$2")
	read_changes <<<"$diff"
elif [ "$#" -eq 0 ]; then
	read_changes
else
	echo "usage: $0 BASE HEAD | $0 --all | $0 < output of git diff --name-status" >&2
	exit 2
fi

if [ "$all" = true ]; then
	go=true
	web=true
	docs=true
	changes=true
	removed=true
	image=true
	modules=true
	sign_in=true
	extensions=$every_extension
fi

list=""
for name in $extensions; do
	list="$list${list:+,}\"$name\""
done

echo "all=$all"
echo "go=$go"
echo "web=$web"
echo "docs=$docs"
echo "changes=$changes"
echo "removed=$removed"
echo "image=$image"
echo "modules=$modules"
echo "sign_in=$sign_in"
echo "extensions=[$list]"
