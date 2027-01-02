#!/usr/bin/env bash
# Waits for the PostgreSQL that `.github/actions/setup` starts in the background.
set -euo pipefail
for _ in $(seq 1 120); do
  # Over TCP: the temporary server of initdb only listens on the socket.
  if docker exec postgres pg_isready -q -h 127.0.0.1 -U hub 2>/dev/null; then exit 0; fi
  sleep 0.5
done
echo "PostgreSQL did not start" >&2
cat "$RUNNER_TEMP/postgres.log" >&2
docker logs postgres >&2 || true
exit 1
