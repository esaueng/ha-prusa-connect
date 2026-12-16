#!/bin/sh
set -eu

data=/data/prusa-connect
# The local app and the app from the app repository are two apps to Home
# Assistant, each with its own /data. Both map the share folder, so the old
# one hands its data over there and the new one takes it on its first start.
handover=/share/ha-prusa-connect/handover
# This app's own markers: it is writing a copy, the copy is complete, and it
# is taking one. Only the app that wrote a copy removes it.
handing=/data/handing-over
handed=/data/handed-over
taking=/data/taking-handover

say() {
    printf '%s\n' "$*" >&2
}

# Missing, or a real folder with nothing in it. A file or a link at the path
# is data of some kind, and stays.
data_is_empty() {
    if [ -L "$data" ]; then
        return 1
    fi
    if [ ! -e "$data" ]; then
        return 0
    fi
    [ -d "$data" ] && [ -z "$(find "$data" -mindepth 1 -maxdepth 1 -print -quit)" ]
}

wants_handover() {
    [ -f /data/options.json ] &&
        grep -Eq '"handover"[[:space:]]*:[[:space:]]*true' /data/options.json
}

# A new app takes the handed over data only while its data folder is missing
# or empty, and removes the copy from the share folder: it holds the app's
# keys. The marker finishes the removal if the app stopped half way.
if [ -e "$taking" ] && [ -e "$data/config.yaml" ]; then
    rm -rf "$handover"
    rm -f "$taking"
fi
if [ -e "$handover/config.yaml" ] && data_is_empty; then
    rm -rf /data/prusa-connect.import
    cp -a "$handover" /data/prusa-connect.import
    : > "$taking"
    rm -rf "$data"
    mv /data/prusa-connect.import "$data"
    rm -rf "$handover"
    rm -f "$taking"
    say 'Took over the data the local app handed over, and removed its copy from the share folder.'
fi

# Supervisor can restore private files as root. Keep links inside the tree
# from changing ownership of their targets.
if [ -d "$data" ] && [ ! -L "$data" ]; then
    chown -hR -P prusa:prusa "$data"
    setpriv --reuid=prusa --regid=prusa --clear-groups --no-new-privs /usr/local/bin/ha-prusa-connect-config restore
fi

if wants_handover; then
    if [ ! -e "$data/config.yaml" ]; then
        say 'This app has no data to hand over. Turn off "handover" to start it.'
    elif [ ! -e "$handed" ]; then
        # The server is not running yet, so the copy is whole. The marker
        # comes once the copy is complete, so a stop before it starts over.
        install -d -m 0700 /share/ha-prusa-connect
        : > "$handing"
        rm -rf "$handover.partial"
        cp -a "$data" "$handover.partial"
        : > "$handed"
        rm -f "$handing"
        rm -rf "$handover"
        mv "$handover.partial" "$handover"
        say 'Handed this app'"'"'s data over. Stop this app, then start ha-prusa-connect from the app repository.'
    else
        # A stop between the marker and the rename left a complete copy,
        # newer than any copy already in place.
        if [ -d "$handover.partial" ]; then
            rm -rf "$handover"
            mv "$handover.partial" "$handover"
        fi
        say 'This app'"'"'s data is handed over. Turn off "handover" to start it again.'
    fi
    # The server stays down, so it changes nothing the new app took.
    exec sleep infinity
fi
# Turning the option off takes back the copy this app handed over, or the
# part of one it was writing when it stopped.
if [ -e "$handing" ] || [ -e "$handed" ]; then
    rm -rf "$handover.partial"
    if [ -e "$handed" ]; then
        rm -rf "$handover"
    fi
    rm -f "$handing" "$handed"
fi

# Supervisor mounts /data from the host with root ownership.
install -d -m 0750 -o prusa -g prusa "$data"
cd "$data"

exec setpriv --reuid=prusa --regid=prusa --clear-groups --no-new-privs sh -eu -c '
    umask 077
    if [ ! -e config.yaml ]; then
        cp /usr/local/share/ha-prusa-connect/server.yaml config.yaml
    else
        /usr/local/bin/ha-prusa-connect-config
    fi

    exec /prusa_connect core -config config.yaml -addr :8080
'
