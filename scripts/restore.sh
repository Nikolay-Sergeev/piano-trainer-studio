#!/usr/bin/env bash
set -euo pipefail
source "$(dirname -- "$0")/environment.sh"
if [[ $# != 2 ]]; then echo "Usage: $0 SNAPSHOT NEW_DATA_DIRECTORY" >&2; exit 1; fi
snapshot="$(realpath -- "$1")"
target="$(realpath -m -- "$2")"
case "$target" in "$PIANO_DATA_DIR"|"$PIANO_DATA_DIR"/*) echo 'Restore to a new directory outside the live storage.' >&2; exit 1 ;; esac
if [[ -e "$target" ]]; then echo 'Restore destination must be a new directory.' >&2; exit 1; fi
mkdir -m 700 -p -- "$(dirname -- "$target")"
exec docker run --rm --network none --read-only --name piano-trainer-restore \
    --mount "type=bind,src=$snapshot,dst=/snapshot,readonly" --mount "type=bind,src=$(dirname -- "$target"),dst=/restored" \
    "piano-trainer-studio:$PIANO_REVISION" node server/admin.mjs restore /snapshot "/restored/$(basename -- "$target")"
