#!/bin/bash
set -euo pipefail

image=$1
suffix="${GITHUB_RUN_ID:-local}-${GITHUB_RUN_ATTEMPT:-0}-$$"
network="sonosphere-smoke-$suffix"
database="$network-db"
app="$network-app"

cleanup() {
  status=$?
  if [ "$status" -ne 0 ]; then
    docker logs --tail 40 "$app" >&2 || true
    docker logs --tail 40 "$database" >&2 || true
  fi
  docker rm -fv "$app" "$database" >/dev/null 2>&1 || true
  docker network rm "$network" >/dev/null 2>&1 || true
}
trap cleanup EXIT

docker network create --internal "$network" >/dev/null
docker run -d --name "$database" --network "$network" --network-alias db \
  -e POSTGRES_PASSWORD=image-fixture -e POSTGRES_DB=sonosphere postgres:17 >/dev/null
for _ in $(seq 30); do
  if docker exec "$database" pg_isready -h 127.0.0.1 -U postgres -d sonosphere >/dev/null; then break; fi
  sleep 1
done
docker exec "$database" pg_isready -h 127.0.0.1 -U postgres -d sonosphere >/dev/null

docker run -d --pull=never --name "$app" --network "$network" \
  -e PREFLIGHT=1 -e DATA_DIR=/tmp/sonosphere-smoke \
  -e DATABASE_URL=postgres://postgres:image-fixture@db/sonosphere "$image" >/dev/null
for _ in $(seq 60); do
  if docker exec "$app" bun --no-env-file -e '
    const response = await fetch("http://127.0.0.1:3000/health/ready", { signal: AbortSignal.timeout(2000) });
    if (!response.ok) process.exit(1);
  ' >/dev/null 2>&1; then break; fi
  if [ "$(docker inspect -f '{{.State.Running}}' "$app")" != true ]; then break; fi
  sleep 1
done

docker exec "$app" bun --no-env-file -e '
  import assert from "node:assert/strict";
  assert.notEqual(process.getuid(), 0, "The image must run as a non-root user");
  assert((await Bun.file("server/changelog/history.json").json()).length, "Missing changelog entries");
  for (const path of ["/health/ready", "/", "/guidelines", "/assets/import-worker.js"]) {
    const response = await fetch("http://127.0.0.1:3000" + path, { signal: AbortSignal.timeout(3000) });
    assert(response.ok, `${path} returned ${response.status}`);
    assert((await response.arrayBuffer()).byteLength, `${path} returned an empty response`);
  }
'
