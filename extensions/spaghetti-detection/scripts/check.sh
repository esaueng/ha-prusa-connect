#!/bin/sh
# The spaghetti detection module, built, installed and driven end to end.
#
# What it does, in order:
#
#   1. builds, vets and tests the Go half
#   2. holds the typed client to the module's OpenAPI fragment
#   3. lints and tests the browser half, then builds the bundle
#   4. lays the module out as a release and installs it with
#      `prusa-connect module add` into a scratch modules directory
#   5. starts the demo with the module, and over the API: reads the model,
#      which is not there, changes the choices of a printer, and lets the
#      module pause that printer and takes that back, which only the core's own
#      answer can show
#
# It downloads no model. The way from a picture to an alert is in the Go
# tests, with small models of their own.
#
# The Core is the checkout this folder sits in, two levels up. Its tools build
# the demo and install the release; nothing is written there but its ignored
# build output, and the scratch files live under ./bin.
#
# The whole run is one function, called on the last line, so the shell parses
# this file to its end before executing any of it.
main() {

HERE=$(cd "$(dirname "$0")/.." && pwd)
CORE_DIR=$(cd "$HERE/../.." && pwd)

# Git Bash on Windows answers pwd with /c/..., and the core cannot open that
# path when it reads it from config.yaml, so the paths take the C:/... form.
if command -v cygpath > /dev/null 2>&1; then
	HERE=$(cygpath -m "$HERE")
	CORE_DIR=$(cygpath -m "$CORE_DIR")
fi
cd "$HERE" || exit 1

CLIENT_DIR=$HERE/client
UI_DIR=$HERE/ui
NAME=spaghetti-detection
MODULE=github.com/esaueng/spaghetti-detection
NAMESPACE=com.github.aux.esaueng.spaghetti-detection
MOUNT=/api/v1/modules/$NAMESPACE

WORK_ROOT=$CORE_DIR/bin/spaghetti-detection
RELEASE=$WORK_ROOT/release
MODULES_DIR=$WORK_ROOT/modules
DEMO_DIR=$WORK_ROOT/demo
CONFIG=$WORK_ROOT/config.yaml
FIRST_PORT=${SPAGHETTI_PORT:-18299}

CI=true
export CI

for tool in go pnpm curl python3; do
	if ! command -v "$tool" > /dev/null 2>&1; then
		echo "FAIL  $tool is not on PATH, and this lane needs it."
		exit 1
	fi
done

WORK=$(mktemp -d)
DEMO_PID=

cleanup() {
	if [ -n "$DEMO_PID" ]; then
		kill "$DEMO_PID" 2> /dev/null
		wait "$DEMO_PID" 2> /dev/null
	fi
	rm -rf "$WORK"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

STEPS=0
step() {
	WHAT=$1
	shift
	STEPS=$((STEPS + 1))

	printf '%2d. %s...\n' "$STEPS" "$WHAT"

	if "$@" > "$WORK/step.log" 2>&1; then
		return 0
	fi

	echo "FAIL  $WHAT"
	cat "$WORK/step.log"
	exit 1
}

rm -rf "$WORK_ROOT"
mkdir -p "$MODULES_DIR" "$DEMO_DIR" "$RELEASE"

VERSION=$(sed -n 's/^version:[ 	]*//p' module.yaml | head -1)
if [ -z "$VERSION" ]; then
	echo "FAIL  module.yaml declares no version"
	exit 1
fi
echo " 0. the module declares version $VERSION"

# json_field prints one field of a JSON file, by a Python expression over d.
json_field() {
	python3 -I -c 'import json,sys; d=json.load(open(sys.argv[1])); print(eval(sys.argv[2]))' "$1" "$2"
}

# ── The Go half ──────────────────────────────────────────────────────
step "the Go half builds and vets" sh -c "go build ./... && go vet ./..."
step "the Go half's tests pass" go test -count=1 ./...

# ── The two packages the browser half links to ───────────────────────
if [ ! -f "$CORE_DIR/packages/svelte/dist/build/module.js" ]; then
	step "the component library builds" sh -c \
		"cd '$CORE_DIR/packages/svelte' && pnpm install --frozen-lockfile && pnpm run build"
fi

if [ ! -f "$CORE_DIR/packages/typescript/dist/index.js" ]; then
	step "the client SDK builds" sh -c \
		"cd '$CORE_DIR/packages/typescript' && pnpm install --frozen-lockfile && pnpm run build"
fi

# ── The typed client ─────────────────────────────────────────────────
step "the typed client is what the fragment generates" sh -c \
	"cd '$CORE_DIR' && go run ./cmd/generate-client-sdk -module -check \
	 -document '$HERE/openapi.json' -namespace $NAMESPACE -name spaghetti-detection-client -out '$CLIENT_DIR'"
step "the typed client installs" sh -c "cd '$CLIENT_DIR' && pnpm install --frozen-lockfile"
step "the client types match the fragment" sh -c \
	"cd '$CLIENT_DIR' && pnpm run generate:types && git diff --exit-code src/generated/"
step "the typed client builds" sh -c "cd '$CLIENT_DIR' && pnpm run build"

# ── The browser half ─────────────────────────────────────────────────
step "the browser half installs" sh -c "cd '$UI_DIR' && pnpm install --frozen-lockfile"
step "Chromium for the browser tests installs" sh -c \
	"cd '$UI_DIR' && pnpm exec playwright install chromium"
step "the browser half lints, type-checks and its tests pass" sh -c \
	"cd '$UI_DIR' && pnpm run check"
step "the browser half builds into a bundle" sh -c "cd '$UI_DIR' && pnpm run build"

if [ ! -f "$UI_DIR/dist/module.yaml" ] || [ ! -f "$UI_DIR/dist/ui/index.js" ]; then
	echo "FAIL  $UI_DIR/dist is missing module.yaml or ui/index.js"
	exit 1
fi

# ── The release ──────────────────────────────────────────────────────
BINARY="${NAME}_$(go env GOOS)_$(go env GOARCH)$(go env GOEXE)"

pack() {
	go build -o "$WORK_ROOT/$BINARY" . || return 1
	sh "$CORE_DIR/extensions/scripts/pack-release.sh" "$UI_DIR/dist" "$WORK_ROOT/$BINARY" "$RELEASE"
}
step "the release packs" pack

cat > "$CONFIG" <<- YAML
	core:
	  overlay: $DEMO_DIR/resources.json
	  modules: $MODULES_DIR
	  authz:
	    database: $DEMO_DIR/config.d/authz.db
YAML

CORE=$WORK_ROOT/prusa-connect$(go env GOEXE)
DEMO=$WORK_ROOT/demo-server$(go env GOEXE)
STAMP="-X github.com/prusa3d/prusa-connect/internal/kernel/version.stamped=$(cd "$CORE_DIR" && sh scripts/build-version.sh)"

step "the core and the demo build" sh -c \
	"cd '$CORE_DIR' && go build -ldflags '$STAMP' -o '$CORE' ./cmd/prusa-connect && \
	 go build -ldflags '$STAMP' -o '$DEMO' ./cmd/demo"

step "the module installs" "$CORE" module add "$MODULE@$VERSION" -config "$CONFIG" -from "$RELEASE" -approve

port_free() {
	curl -sS -o /dev/null --max-time 2 "http://127.0.0.1:$1/" > /dev/null 2>&1
	[ "$?" -eq 7 ]
}

pick_port() {
	port=$FIRST_PORT
	while [ "$port" -lt $((FIRST_PORT + 50)) ]; do
		if port_free "$port"; then
			DEMO_ADDR=127.0.0.1:$port
			BASE_URL=http://$DEMO_ADDR
			return 0
		fi
		port=$((port + 1))
	done
	echo "no free port from $FIRST_PORT up on 127.0.0.1" >&2
	return 1
}

step "a free port for the demo" pick_port
echo "    the demo binds $DEMO_ADDR"

# ── The demo ─────────────────────────────────────────────────────────

"$DEMO" -config "$CONFIG" -dir "$DEMO_DIR" -addr "$DEMO_ADDR" \
	-printers 1 -flap 0 -cameras=false >> "$WORK/demo.log" 2>&1 &
DEMO_PID=$!

wait_for() {
	# wait_for <seconds> <command...>: retries until the command passes.
	limit=$1
	shift
	waited=0
	while [ "$waited" -lt "$limit" ]; do
		if ! kill -0 "$DEMO_PID" 2> /dev/null; then
			echo "the demo ended before this passed" >&2
			cat "$WORK/demo.log" >&2
			return 1
		fi
		"$@" > /dev/null 2>&1 && return 0
		waited=$((waited + 1))
		sleep 1
	done
	cat "$WORK/demo.log" >&2
	return 1
}

healthy() { curl -fsS "$BASE_URL/api/v1/health"; }

read_password() {
	PASSWORD=$(sed -n 's/^ *password  *//p' "$WORK/demo.log" | head -1)
	[ -n "$PASSWORD" ]
}

sign_in() {
	rm -f "$WORK/cookies"
	curl -fsS -c "$WORK/cookies" -X POST "$BASE_URL/api/v1/auth/login" \
		-H 'content-type: application/json' \
		-d "{\"username\":\"demo\",\"password\":\"$PASSWORD\"}"
}

# call writes the body to $WORK/out.json. It fails when the status is not the
# one named first, after printing the body, so a refusal's code is in the log.
call() {
	want=$1
	shift
	status=$(curl -sS -b "$WORK/cookies" -o "$WORK/out.json" -w '%{http_code}' "$@") || return 1
	[ "$status" = "$want" ] && return 0
	echo "$status and not $want: $(cat "$WORK/out.json")" >&2
	return 1
}
get() { call 200 "$BASE_URL$1"; }
send() {
	want=$1
	method=$2
	path=$3
	shift 3
	call "$want" -X "$method" "$BASE_URL$path" -H 'content-type: application/json' "$@"
}
# is reads one field of the last answer and compares it.
is() {
	found=$(json_field "$WORK/out.json" "$1") || return 1
	[ "$found" = "$2" ] && return 0
	echo "$1 is $found and not $2" >&2
	return 1
}

step "the demo serves" wait_for 120 healthy
step "the demo prints an account" wait_for 60 read_password
step "the demo account signs in" wait_for 60 sign_in
step "the module's routes answer" wait_for 60 get "$MOUNT/detector"

# ── The drive ────────────────────────────────────────────────────────

model() {
	get "$MOUNT/detector" && is "d['phase']" missing && is "d['author']" "Oliver Bravery" && is "d['done']" 0
}
step "no model is on a new server, and its author is named" model

a_printer() {
	get /api/v1/devices || return 1
	PRINTER=$(json_field "$WORK/out.json" "next(x['id'] for x in d['items'] if x['kind'] == 'printer')")
	[ -n "$PRINTER" ]
}
step "the demo has a printer" wait_for 60 a_printer

fresh() {
	get "$MOUNT/printers/$PRINTER" && is "d['enabled']" True && is "d['sensitivity']" normal &&
		is "d['may_change']" True && is "d['pauses']" False && is "d['detector']" missing
}
step "a printer is watched, and the module may not pause it" fresh

unknown() { call 404 "$BASE_URL$MOUNT/printers/no-such-printer"; }
step "a printer that is not there is not found" unknown

choose() {
	send 200 PUT "$MOUNT/printers/$PRINTER" -d '{"enabled":true,"sensitivity":"low"}' &&
		get "$MOUNT/printers/$PRINTER" && is "d['sensitivity']" low && is "d['threshold']" 0.93
}
step "the sensitivity is changed" choose

# The switch on the page writes this grant as the person who presses it. What
# the module answers next is the core's word on what the module may do.
GRANTS=/api/v1/grants/device
allow() {
	send 201 POST "$GRANTS/$PRINTER" -d "{\"relation\":\"operator\",\"subject\":\"sink:$NAME\"}" &&
		get "$MOUNT/printers/$PRINTER" && is "d['pauses']" True
}
step "a person lets the module pause the printer" allow

take_back() {
	send 204 DELETE "$GRANTS/$PRINTER?relation=operator&subject=sink:$NAME" &&
		get "$MOUNT/printers/$PRINTER" && is "d['pauses']" False
}
step "a person takes that back" take_back

echo "OK    the spaghetti detection module passed $STEPS steps"
echo
echo "      installed into  $MODULES_DIR"
echo "      the config      $CONFIG"

}
main "$@"
