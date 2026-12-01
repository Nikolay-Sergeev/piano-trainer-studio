#!/usr/bin/env bash
set -euo pipefail
source "$(dirname -- "$0")/environment.sh"
if [[ ! -d "$PIANO_DATA_DIR" ]]; then
    mkdir -m 700 -p -- "$PIANO_DATA_DIR"
fi
docker compose config --quiet
exec flock -w "${PIANO_DEPLOY_LOCK_TIMEOUT:-300}" "${PIANO_DOCKER_LOCK:-/tmp/piano-trainer-docker.lock}" \
    docker compose up -d --build --wait --wait-timeout 60 piano
