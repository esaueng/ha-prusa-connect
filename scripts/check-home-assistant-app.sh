#!/usr/bin/env bash
set -Eeuo pipefail
trap 'printf "Home Assistant smoke test failed at line %s.\n" "$LINENO" >&2' ERR

archive=${1:?Usage: $0 <app archive>}
work=$(mktemp -d)
project=ha-prusa-connect-check-$$
compose() {
  COMPOSE_PROFILES=handover docker compose --project-name "$project" --file "$work/compose.yaml" "$@"
}
cleanup() {
  if [ "$?" -ne 0 ]; then
    compose ps -a >&2 || true
    compose logs --no-color | grep -E ' \| (cp:|install:|setpriv:)' >&2 || true
  fi
  compose down --volumes >/dev/null 2>&1 || true
  rm -rf "$work"
}
trap cleanup EXIT

tar -xzf "$archive" -C "$work"
# Home Assistant offers only a newer version as an update, so the version is
# digits and dots that order by commit time.
checkout=$(cd "$(dirname "$0")/.." && pwd -P)
base=$(tr -d '[:space:]' < "$checkout/VERSION")
expected=${base%.*}.$(TZ=UTC git -C "$checkout" log -1 --format=%cd --date=format-local:%Y%m%d%H%M%S)
if ! ruby -ryaml -e '
  version = YAML.safe_load(File.read(ARGV.fetch(0)))["version"]
  exit(version == ARGV.fetch(1) && version.match?(/\A\d+\.\d+\.\d{14}\z/))
' "$work/ha-prusa-connect/config.yaml" "$expected"; then
  echo "The Home Assistant app archive must carry version $expected, the major and minor version and commit time of this checkout." >&2
  exit 1
fi
if ! ruby -ryaml -e '
  manifest = YAML.safe_load(File.read(ARGV.fetch(0)))
  exit(manifest.is_a?(Hash) && manifest["host_network"] == true)
' "$work/ha-prusa-connect/config.yaml"; then
  echo 'The Home Assistant app archive must enable host networking for live cameras.' >&2
  exit 1
fi
# Copying the app to the host can change the archive's file modes.
chmod 0644 "$work/ha-prusa-connect/rootfs/prusa_connect"
chmod 0644 "$work/ha-prusa-connect/rootfs/ha-prusa-connect-config"
buddy3d_bundle="$work/ha-prusa-connect/rootfs/opt/modules/buddy3d-camera"
chmod -R u=rwX,go= "$buddy3d_bundle"
chmod 0600 "$buddy3d_bundle"/buddy3d-camera_linux_*
slicing_bundle="$work/ha-prusa-connect/rootfs/opt/modules/server-slicing"
chmod -R u=rwX,go= "$slicing_bundle"
chmod 0600 "$slicing_bundle"/server-slicing_linux_*
spaghetti_bundle="$work/ha-prusa-connect/rootfs/opt/modules/spaghetti-detection"
chmod -R u=rwX,go= "$spaghetti_bundle"
chmod 0600 "$spaghetti_bundle"/spaghetti-detection_linux_*
cat > "$work/compose.yaml" <<'YAML'
services:
  ha-prusa-connect:
    build: ./ha-prusa-connect
    init: true
    ports:
      - "127.0.0.1::8080"
    volumes:
      - home-assistant-data:/data
      - home-assistant-share:/share
  # The same app installed from the app repository: a new app to Home
  # Assistant, with a /data of its own and the same share folder.
  ha-prusa-connect-new:
    build: ./ha-prusa-connect
    init: true
    profiles: [handover]
    ports:
      - "127.0.0.1::8080"
    volumes:
      - home-assistant-new-data:/data
      - home-assistant-share:/share
volumes:
  home-assistant-data:
  home-assistant-new-data:
  home-assistant-share:
YAML

service=ha-prusa-connect
start_app() {
  compose up -d "$@" "$service" >&2
  address=$(compose port "$service" 8080)
  origin=http://$address
}

wait_for_setup() {
  local state=$1
  for _ in $(seq 1 60); do
    if curl -fsS --max-time 2 "$origin/api/v1/setup" 2>/dev/null | jq -e --arg state "$state" '.state == $state' >/dev/null &&
      curl -fsS --max-time 2 "$origin/api/v1/readiness" >/dev/null 2>&1; then
      return
    fi
    sleep 1
  done
  echo "The app did not reach setup state $state." >&2
  return 1
}

start_app --build
wait_for_setup pending
curl -fsS "$origin/" | grep -F '<html' >/dev/null
curl -fsS "$origin/api/v1/health" | jq -ec 'select(.status == "ok" and (.version | length > 0)) | {status,version}'
compose exec -T ha-prusa-connect setpriv --reuid=prusa --regid=prusa --clear-groups \
  test -r /etc/ssl/certs/ca-certificates.crt
# The server takes stills from an RTSP stream with ffmpeg, as its own user.
compose exec -T ha-prusa-connect setpriv --reuid=prusa --regid=prusa --clear-groups \
  ffmpeg -nostdin -hide_banner -loglevel error -f lavfi -i color=c=gray:s=64x36 \
  -frames:v 1 -f image2 -c:v mjpeg -y /tmp/still.jpg
# shellcheck disable=SC2016 # Expand process paths inside the container.
compose exec -T ha-prusa-connect sh -ec '
  for process in /proc/[0-9]*; do
    if grep -qx prusa_connect "$process/comm" 2>/dev/null; then
      grep -Eq "^Uid:[[:space:]]+10001[[:space:]]" "$process/status"
      exit
    fi
  done
  exit 1
'

code=$(compose logs --no-color | sed -n 's/.*setup_code=\([A-Z0-9-]*\).*/\1/p' | tail -n 1)
test -n "$code"
password=$(openssl rand -hex 18)
login=$(jq -nc --arg password "$password" '{username:"app-smoke",password:$password}')
jq -nc --arg code "$code" --argjson account "$login" \
  '{code:$code,mode:"required",account:$account,admission:"ask",configuration:{},storage:{root:"./storage"}}' |
  curl -fsS -H 'Content-Type: application/json' --data-binary @- "$origin/api/v1/setup" >/dev/null
wait_for_setup 'done'

sign_in() {
  curl -fsS -c "$work/cookies" -H 'Content-Type: application/json' \
    --data-binary "$login" "$origin/api/v1/auth/login" >/dev/null
}

wait_for_record_store() {
  for _ in $(seq 1 30); do
    if curl -fsS --max-time 2 -b "$work/cookies" \
      "$origin/api/v1/resources/db/records" 2>/dev/null | jq -e '.status.serving == true' >/dev/null; then
      return
    fi
    sleep 1
  done
  echo 'The SQLite record database did not start.' >&2
  curl -sS --max-time 2 -b "$work/cookies" "$origin/api/v1/resources/db/records" |
    jq -c '{code,status}' >&2 || true
  return 1
}

sign_in
wait_for_record_store
buddy3d_module=github.com/prusa3d/buddy3d-camera
buddy3d_source=/opt/modules/buddy3d-camera
buddy3d_namespace=com.github.aux.prusa3d.buddy3d-camera
# Buddy3D is offered by the app even with the marketplace disabled.
curl -fsS -b "$work/cookies" -X PUT -H 'Content-Type: application/json' \
  --data-binary '{"enabled":false}' "$origin/api/v1/modules/marketplace" >/dev/null
buddy3d_install=$(
  curl -fsS -b "$work/cookies" "$origin/api/v1/modules/index" |
    jq -ec --arg module "$buddy3d_module" --arg source "$buddy3d_source" '
      .items[] | select(.module == $module and .source == $source and .installed == false and
        any(.listen[]; .name == "camera" and .network == "tcp" and .port == 9443)) |
      {module,version,from:.source,approve:true,approve_listen:true,settings:{address:"127.0.0.1"}}
    '
)
printf '%s\n' "$buddy3d_install" |
  curl -fsS -b "$work/cookies" -H 'Content-Type: application/json' \
    --data-binary @- "$origin/api/v1/modules" |
  jq -ec 'select(.running == true and .state == "ready") | {namespace,version,state}'

check_buddy3d() {
  curl -fsS --retry 10 --retry-delay 1 -b "$work/cookies" \
    "$origin/api/v1/modules/$buddy3d_namespace/ui/ui/index.js" -o "$work/buddy3d.js"
  test -s "$work/buddy3d.js"
  curl -fsS -b "$work/cookies" "$origin/api/v1/camera-types" |
    jq -e --arg type "$buddy3d_namespace/buddy3d" 'any(.items[]; .type == $type)' >/dev/null
  compose exec -T "$service" bash -ec 'exec 3<>/dev/tcp/127.0.0.1/9443'
}
check_buddy3d

# The app slices with the PrusaSlicer of its image, with no slicer setting and
# no download. The slice proves the executable runs in a container with no
# display and that its own presets are found.
slicing_namespace=com.github.aux.prusa3d.server-slicing
slicing_url=$origin/api/v1/modules/$slicing_namespace
curl -fsS -b "$work/cookies" "$origin/api/v1/modules/index" |
  jq -ec '.items[] | select(.module == "github.com/prusa3d/server-slicing" and
    .source == "/opt/modules/server-slicing" and .installed == false) |
    {module,version,from:.source,approve:true,settings:{github_releases:false}}' |
  curl -fsS -b "$work/cookies" -H 'Content-Type: application/json' \
    --data-binary @- "$origin/api/v1/modules" |
  jq -ec 'select(.running == true and .state == "ready") | {namespace,version,state}'

check_slicing() {
  local slicers job
  for _ in $(seq 1 60); do
    slicers=$(curl -fsS -b "$work/cookies" "$slicing_url/slicers" || true)
    if jq -e '.default | startswith("2.")' <<< "$slicers" >/dev/null 2>&1; then
      break
    fi
    sleep 1
  done
  jq -ec '{default,problems} | select((.default | startswith("2.")) and .problems == [])' <<< "$slicers"
  cp "$checkout/extensions/server-slicing/ui/src/preview/testdata/cube.stl" "$work/cube.stl"
  curl -fsS --retry 10 --retry-delay 1 -b "$work/cookies" \
    -H 'Content-Type: application/octet-stream' -T "$work/cube.stl" \
    "$origin/api/v1/storages/local/content?path=cube.stl" >/dev/null
  job=$(curl -fsS -b "$work/cookies" -H 'Content-Type: application/json' --data-binary '{
    "source":{"storage":"local","path":"cube.stl"},
    "presets":{"printer":"vendor:Original Prusa MK4S HF0.4 nozzle",
      "print":"vendor:0.20mm SPEED @MK4S HF0.4","filament":"vendor:Prusament PLA @MK4S HF0.4"}}' \
    "$slicing_url/jobs" | jq -er .id)
  for _ in $(seq 1 120); do
    curl -fsS -b "$work/cookies" "$slicing_url/jobs/$job" > "$work/slice.json"
    if jq -e '.state == "done" or .state == "failed"' "$work/slice.json" >/dev/null; then
      break
    fi
    sleep 1
  done
  jq -ec 'select(.state == "done" and .result.estimated_seconds > 0) |
    {slicer,seconds:.result.estimated_seconds,grams:.result.filament_g}' "$work/slice.json" || {
    jq -c '{state,error}' "$work/slice.json" >&2
    return 1
  }
}
check_slicing

# The app carries the failed print detection without its model, and offers the
# download with the name of the model's author. The check downloads nothing.
spaghetti_namespace=com.github.aux.esaueng.spaghetti-detection
curl -fsS -b "$work/cookies" "$origin/api/v1/modules/index" |
  jq -ec '.items[] | select(.module == "github.com/esaueng/spaghetti-detection" and
    .source == "/opt/modules/spaghetti-detection" and .installed == false) |
    {module,version,from:.source,approve:true}' |
  curl -fsS -b "$work/cookies" -H 'Content-Type: application/json' \
    --data-binary @- "$origin/api/v1/modules" |
  jq -ec 'select(.running == true and .state == "ready") | {namespace,version,state}'
curl -fsS --retry 10 --retry-delay 1 -b "$work/cookies" \
  "$origin/api/v1/modules/$spaghetti_namespace/ui/ui/index.js" -o "$work/spaghetti.js"
test -s "$work/spaghetti.js"
curl -fsS --retry 10 --retry-delay 1 -b "$work/cookies" \
  "$origin/api/v1/modules/$spaghetti_namespace/detector" |
  jq -ec 'select(.state == "missing" and (.model.author | length > 0)) | {state,model:.model.name}'

state_url=/api/v1/modules/$buddy3d_namespace/state
curl -fsS -b "$work/cookies" "$origin$state_url" |
  jq -e '.items == []' >/dev/null
curl -fsS -b "$work/cookies" -X PUT -H 'Content-Type: application/json' \
  --data-binary '{"value":{"units":"metric"}}' "$origin$state_url/smoke-test" |
  jq -e '.value == {units:"metric"}' >/dev/null
second_db_status=$(curl -sS -b "$work/cookies" -X PUT -H 'If-None-Match: *' \
  -H 'Content-Type: application/json' -o "$work/second-db" -w '%{http_code}' \
  --data-binary '{"type":"sqlite","enabled":true,"required":false,"config":{"path":"./other-records.db"}}' \
  "$origin/api/v1/resources/db/other-records")
test "$second_db_status" = 422
jq -e '.code == "core.validation/REQUEST_INVALID" and .params.location == "body.enabled"' \
  "$work/second-db" >/dev/null
curl -fsS -b "$work/cookies" "$origin$state_url/smoke-test" |
  jq -e '.value == {units:"metric"}' >/dev/null

printf 'G28\n' > "$work/sample.gcode"
# Storage can still be starting after required modules are ready.
curl -fsS --retry 10 --retry-delay 1 -b "$work/cookies" \
  -H 'Content-Type: application/octet-stream' -T "$work/sample.gcode" \
  "$origin/api/v1/storages/local/content?path=sample.gcode" >/dev/null
curl -fsS -D "$work/printer-headers" -o /dev/null -H 'Content-Type: application/json' \
  --data-binary '{"sn":"APP-SMOKE","fingerprint":"APP-SMOKE-1","printer_type":"1.4.0","firmware":"6.4.0"}' \
  "$origin/p/register"
registration=$(awk 'tolower($1) == "code:" { sub(/\r$/, "", $2); print $2 }' "$work/printer-headers")
test -n "$registration"
curl -fsS -b "$work/cookies" -X POST "$origin/api/v1/registrations/$registration/approve" >/dev/null
token=$(curl -fsS -D - -o /dev/null -H "Code: $registration" "$origin/p/register" |
  awk 'tolower($1) == "token:" { sub(/\r$/, "", $2); print $2 }')
test -n "$token"

# Run the manifest hooks while the server serves the record store.
run_backup_hook() {
  local command
  command=$(ruby -ryaml -e 'puts YAML.safe_load(File.read(ARGV.fetch(0))).fetch(ARGV.fetch(1))' \
    "$work/ha-prusa-connect/config.yaml" "$1")
  compose exec -T "$service" sh -ec "$command"
}
run_backup_hook backup_pre
compose exec -T "$service" test -s /data/prusa-connect/.ha-sqlite-snapshot/records.db
curl -fsS -b "$work/cookies" "$origin$state_url/smoke-test" |
  jq -e '.value == {units:"metric"}' >/dev/null
run_backup_hook backup_post
compose exec -T "$service" test ! -e /data/prusa-connect/.ha-sqlite-snapshot

# A stop between hooks must leave a stopped backup with only the live data.
run_backup_hook backup_pre
compose stop -t 30 "$service"
compose run --rm --no-deps --entrypoint sh "$service" -ec '
  test ! -e /data/prusa-connect/.ha-sqlite-snapshot
  test ! -e /data/prusa-connect/.ha-backup-origin
'
start_app
wait_for_setup 'done'
sign_in
wait_for_record_store

# Supervisor can restore a private snapshot with root ownership.
run_backup_hook backup_pre
compose exec -T "$service" sh -ec '
  cd /data/prusa-connect
  rm .ha-backup-origin
  chown -R root:root .ha-sqlite-snapshot
'
start_app --force-recreate
wait_for_setup 'done'
sign_in
wait_for_record_store
curl -fsS -b "$work/cookies" "$origin$state_url/smoke-test" |
  jq -e '.value == {units:"metric"}' >/dev/null

# Upgrade an existing app whose operator file predates the record backend.
compose exec -T ha-prusa-connect setpriv --reuid=prusa --regid=prusa --clear-groups \
  sh -ec 'cat > /data/prusa-connect/config.yaml' <<'YAML'
core:
  modules_local:
    github.com/prusa3d/buddy3d-camera: /opt/modules/buddy3d-camera
  discovery:
    enabled: false
  upgrade:
    enabled: false
YAML
start_app --force-recreate
wait_for_setup 'done'
sign_in
wait_for_record_store
check_buddy3d
curl -fsS -b "$work/cookies" "$origin$state_url/smoke-test" |
  jq -e '.value == {units:"metric"}' >/dev/null
curl -fsS --retry 10 --retry-delay 1 -b "$work/cookies" \
  "$origin/api/v1/storages/local/content?path=sample.gcode" -o "$work/reloaded.gcode"
cmp "$work/sample.gcode" "$work/reloaded.gcode"

# A reboot retains the credential's digest. Polling registration again issues
# a fresh token, so reconnect with the existing one as the printer would.
curl -s --http1.1 --max-time 3 -D "$work/websocket-headers" -o /dev/null \
  -H 'Connection: Upgrade' -H 'Upgrade: websocket' \
  -H 'Sec-WebSocket-Version: 13' -H 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==' \
  -H 'Sec-WebSocket-Protocol: prusa-connect' -H 'Fingerprint: APP-SMOKE-1' \
  -H "Token: $token" "$origin/p/ws" || true
grep -Eq '^HTTP/1\.1 101([[:space:]]|$)' "$work/websocket-headers"
echo "Administrator, uploaded file, printer registration, and module settings survived container replacement."

# The local app hands its data over through the share folder, and keeps its
# server down so the copy stays whole.
compose exec -T ha-prusa-connect sh -ec 'printf "{\"handover\": true}\n" > /data/options.json'
start_app --force-recreate
for _ in $(seq 1 30); do
  if compose exec -T ha-prusa-connect test -e /share/ha-prusa-connect/handover/config.yaml 2>/dev/null; then
    break
  fi
  sleep 1
done
compose exec -T ha-prusa-connect test -e /share/ha-prusa-connect/handover/config.yaml
compose exec -T ha-prusa-connect test -e /data/handed-over
if compose exec -T ha-prusa-connect sh -ec 'grep -qx prusa_connect /proc/[0-9]*/comm' 2>/dev/null; then
  echo 'The local app ran its server after handing its data over.' >&2
  exit 1
fi
# A restart of the old app does not copy the keys to the share folder again.
compose exec -T ha-prusa-connect rm -rf /share/ha-prusa-connect/handover
start_app --force-recreate
sleep 3
if compose exec -T ha-prusa-connect test -e /share/ha-prusa-connect/handover; then
  echo 'The local app handed its data over a second time.' >&2
  exit 1
fi
# Turning the option off takes the copy back and starts the server again.
compose exec -T ha-prusa-connect sh -ec '
  mkdir -p /share/ha-prusa-connect/handover
  touch /share/ha-prusa-connect/handover/config.yaml
  printf "{\"handover\": false}\n" > /data/options.json
'
start_app --force-recreate
wait_for_setup 'done'
if compose exec -T ha-prusa-connect test -e /share/ha-prusa-connect/handover; then
  echo 'The local app left its handed over keys in the share folder after the option was turned off.' >&2
  exit 1
fi
compose exec -T ha-prusa-connect sh -ec 'printf "{\"handover\": true}\n" > /data/options.json'
start_app --force-recreate
for _ in $(seq 1 30); do
  if compose exec -T ha-prusa-connect test -e /share/ha-prusa-connect/handover/config.yaml 2>/dev/null; then
    break
  fi
  sleep 1
done
compose stop ha-prusa-connect >&2

# An app whose data folder holds anything keeps it, and the copy waits.
# shellcheck disable=SC2016 # Expand inside the container.
compose run --rm --no-deps -T --entrypoint sh ha-prusa-connect-new -ec '
  mkdir -p /data/prusa-connect
  touch /data/prusa-connect/keep-me
  status=0
  timeout 5 /usr/local/bin/ha-prusa-connect || status=$?
  test "$status" -eq 124
  test -e /data/prusa-connect/config.yaml
  test -e /data/prusa-connect/keep-me
  test -e /share/ha-prusa-connect/handover/config.yaml
  rm -rf /data/prusa-connect
' >&2

# The new app takes the data on its first start and removes the copy.
service=ha-prusa-connect-new
start_app --build
wait_for_setup 'done'
sign_in
wait_for_record_store
check_buddy3d
curl -fsS -b "$work/cookies" "$origin$state_url/smoke-test" |
  jq -e '.value == {units:"metric"}' >/dev/null
curl -fsS --retry 10 --retry-delay 1 -b "$work/cookies" \
  "$origin/api/v1/storages/local/content?path=sample.gcode" -o "$work/moved.gcode"
cmp "$work/sample.gcode" "$work/moved.gcode"
if compose exec -T "$service" test -e /share/ha-prusa-connect/handover; then
  echo 'The new app left the handed over keys in the share folder.' >&2
  exit 1
fi
echo "The app from the app repository took over the local app's administrator, files and module settings."
