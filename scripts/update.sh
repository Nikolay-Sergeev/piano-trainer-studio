#!/usr/bin/env bash
set -euo pipefail
source "$(dirname -- "$0")/environment.sh"
"$(dirname -- "${BASH_SOURCE[0]}")/backup.sh"
exec bash "$(dirname -- "${BASH_SOURCE[0]}")/deploy.sh"
