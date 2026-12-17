#!/usr/bin/env bash
# Build and run the full Arcod project: service + Redis + generated web container.
set -euo pipefail
cd "$(dirname "$0")"

PORT="${PORT:-8080}"

arcod check
exec arcod run --impl --port "$PORT"
