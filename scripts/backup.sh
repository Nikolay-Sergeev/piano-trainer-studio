#!/usr/bin/env bash
set -euo pipefail
source "$(dirname -- "$0")/environment.sh"
: "${PIANO_BACKUP_DIR:?Set PIANO_BACKUP_DIR to a separate directory}"
backup_dir="$(realpath -m -- "$PIANO_BACKUP_DIR")"
case "$backup_dir" in "$PIANO_DATA_DIR"|"$PIANO_DATA_DIR"/*) echo 'Backup directory must be outside the live data directory.' >&2; exit 1 ;; esac
mkdir -m 700 -p -- "$backup_dir"
configuration=()
if [[ -f .env ]]; then configuration=(--mount "type=bind,src=$PWD/.env,dst=/deployment.env,readonly"); fi
image="piano-trainer-studio:$PIANO_REVISION"
container="$(docker compose ps -q piano)"
if [[ -n "$container" ]]; then image="$(docker inspect --format '{{.Image}}' "$container")"; fi
exec flock -w 60 "$backup_dir/.lock" docker run --rm --network none --read-only --name piano-trainer-backup \
    --mount "type=bind,src=$PIANO_DATA_DIR,dst=/data" --mount "type=bind,src=$backup_dir,dst=/backups" \
    "${configuration[@]}" "$image" node server/admin.mjs backup /backups \
    "${PIANO_DAILY_BACKUPS:-7}" "${PIANO_WEEKLY_BACKUPS:-4}" /deployment.env
