#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../.."
fixture=$(mktemp -d "$PWD/deploy/tests/.database.XXXXXX")
container="sonosphere-deploy-${fixture##*.}"
trap 'docker stop "$container" >/dev/null 2>&1 || true; rm -r -- "$fixture"' EXIT

docker run -d --rm --name "$container" -e POSTGRES_PASSWORD=deploy-fixture -p 127.0.0.1::5432 postgres:17 >/dev/null
for _ in $(seq 30); do
  if docker exec "$container" pg_isready -h 127.0.0.1 -U postgres >/dev/null; then break; fi
  sleep 1
done
port=$(docker port "$container" 5432/tcp | cut -d: -f2)
psql() { docker exec -i "$container" psql -X -v ON_ERROR_STOP=1 -U postgres "$@"; }
boot() {
  DATABASE_URL="postgres://postgres:deploy-fixture@127.0.0.1:$port/$1" MIGRATIONS="$2" PREFLIGHT="$3" \
    bun --no-env-file -e 'const { pg, preflight } = await import("./server/db/client"); await pg.end(); if (!preflight) process.exit(1);'
}
snapshot() {
  docker exec "$container" pg_dump -U postgres --no-owner --no-privileges source_db | sed '/^\\restrict /d; /^\\unrestrict /d'
}

psql -c 'CREATE DATABASE source_db'
# A database with the baseline applied and every later migration still pending.
psql -d source_db < server/db/migrations/0000_baseline.sql > /dev/null
psql -d source_db > /dev/null <<'SQL'
CREATE SCHEMA drizzle;
CREATE TABLE drizzle.__drizzle_migrations (id serial PRIMARY KEY, hash text NOT NULL, created_at bigint);
INSERT INTO drizzle.__drizzle_migrations (hash, created_at) VALUES ('baseline', 1795220829424);
INSERT INTO users (username, username_norm, email, password_hash, registered_at)
VALUES ('fixture', 'fixture', 'fixture@example.test', 'unused', 0);
SQL
snapshot > "$fixture/before.sql"
echo 'Legacy preflight rolls back pending migrations'
boot source_db check 0
snapshot > "$fixture/after.sql"
# PostgreSQL sequences are nontransactional; legacy data and DDL must still roll back.
diff -u <(grep -v '^SELECT pg_catalog.setval' "$fixture/before.sql") \
  <(grep -v '^SELECT pg_catalog.setval' "$fixture/after.sql")

restore() {
  psql -c "CREATE DATABASE $1"
  docker exec -i "$container" pg_restore --exit-on-error --no-owner --no-privileges -U postgres -d "$1" < "$fixture/source.dump"
}

docker exec "$container" pg_dump -Fc -U postgres source_db > "$fixture/source.dump"
echo 'Restored preflight applies pending migrations to a copy'
restore trial_db
boot trial_db '' 1
test "$(psql -At -d trial_db -c 'SELECT count(*) FROM drizzle.__drizzle_migrations')" -gt 1
test "$(psql -At -d trial_db -c 'SELECT username FROM users')" = fixture
snapshot > "$fixture/restored.sql"
diff -u "$fixture/after.sql" "$fixture/restored.sql"

echo 'Concurrent boots can migrate a fresh database and validate it again'
psql -c 'CREATE DATABASE concurrent_db'
boot concurrent_db '' 1 &
first_boot=$!
boot concurrent_db '' 1
wait "$first_boot"
boot concurrent_db '' 1
test "$(psql -At -d concurrent_db -c 'SELECT count(*) FROM drizzle.__drizzle_migrations')" = \
  "$(psql -At -d trial_db -c 'SELECT count(*) FROM drizzle.__drizzle_migrations')"

echo 'A current migration journal does not hide schema drift'
psql -d concurrent_db -c 'ALTER TABLE users RENAME COLUMN username TO broken_username' > /dev/null
if boot concurrent_db '' 1 > "$fixture/error" 2>&1; then
  echo 'Expected boot to fail with a missing column' >&2
  exit 1
fi
grep -F 'column users.username' "$fixture/error"

echo 'Failed legacy and restored preflights leave source data and schema unchanged'
# A relation colliding with migration 0002 forces a failure after 0001 starts applying.
psql -d source_db -c 'ALTER TABLE images ADD COLUMN key text' > /dev/null
snapshot > "$fixture/before.sql"
docker exec "$container" pg_dump -Fc -U postgres source_db > "$fixture/source.dump"
restore broken_trial
for mode in source_db broken_trial; do
  legacy=''
  if [ "$mode" = source_db ]; then legacy=check; fi
  if boot "$mode" "$legacy" 1 > "$fixture/error" 2>&1; then
    echo "Expected preflight to fail for $mode" >&2
    exit 1
  fi
  grep -F 'column "key" of relation "images" already exists' "$fixture/error"
  snapshot > "$fixture/after.sql"
  diff -u "$fixture/before.sql" "$fixture/after.sql"
done
