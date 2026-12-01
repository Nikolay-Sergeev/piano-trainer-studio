#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
if [[ -f .env ]]; then
    set -a
    source ./.env
    set +a
fi
export PIANO_DATA_DIR="$(realpath -m -- "${PIANO_DATA_DIR:-./data}")"
export PIANO_REVISION="${PIANO_REVISION:-local}"
