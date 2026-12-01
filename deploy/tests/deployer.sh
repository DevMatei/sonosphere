#!/bin/bash
set -Eeu
cd "$(dirname "$0")/../.."
fixture=$(mktemp -d "$PWD/deploy/tests/.fixture.XXXXXX")
trap 'cat "$fixture/output" "$fixture/calls" >&2' ERR
trap 'rm -r -- "$fixture"' EXIT
export fixture
mkdir -p "$fixture/bin" "$fixture/source/src" "$fixture/source/state" "$fixture/dumps"
# Relocate the production paths; all external deploy operations go through fixture commands.
sed -e "s|/opt/spin-backup|$fixture/dumps|g" -e "s|/opt/spin|$fixture/source|g" \
  -e "s|/tmp/deploy.log|$fixture/deploy.log|g" -e "s|/tmp/backup.log|$fixture/backup.log|g" \
  -e "s|/tmp/retiring|$fixture/retiring|g" -e "s|/tmp/infra.log|$fixture/infra.log|g" \
  -e '/^  sleep $pause$/a\  exit 0' \
  deploy/deployer/deploy.sh > "$fixture/deploy.sh"
cp deploy/deployer/release-paths.sh "$fixture/"
cat > "$fixture/bin/git" <<'STUB'
#!/bin/sh
case "$*" in
  *ls-remote*sonosphere-fm/sonosphere*) printf '%s\trefs/heads/main\n' "${main_head:-candidate}";;
  *ls-remote*) ;;
  'rev-parse --verify docs^') echo candidate;;
  *'ls-tree '*deploy/deployer) echo fixture-tree;;
  *'hash-object --stdin') cat >/dev/null; echo fixture-deployer;;
  'diff --quiet --no-renames candidate docs -- '*) [ "$scenario" = docs_only ];;
  *'log -1'*) echo 'candidate: fixture';;
  *diff*) [ "$scenario" = no_migrations ];;
esac
STUB
cat > "$fixture/bin/curl" <<'STUB'
#!/bin/sh
case "$*" in
  *ghcr.io/token*) echo '{"token":"fixture"}';;
  *ghcr.io/v2/*/manifests/candidate*) printf 'docker-content-digest: sha256:fixture\r\n';;
  *) exit 1;;
esac
STUB
cat > "$fixture/bin/sleep" <<'STUB'
#!/bin/sh
exit 0
STUB
cat > "$fixture/bin/docker" <<'STUB'
#!/bin/sh
printf '%s\n' "$*" >> "$fixture/calls"
args="$*"
case "$*" in
  'manifest inspect '*:docs) exit 1;;
  'image inspect '*org.opencontainers.image.revision*) echo candidate;;
  'image inspect '*sonosphere:live) echo previous-image;;
  'compose '*'run --rm --no-deps -T backup sh /deploy/backup.sh deploy '*)
    [ "$scenario" != backup_failure ] || exit 1
    cp "$fixture/source.db" "$fixture/dumps/spin-${args##* }-deploy.dump";;
  'exec -i spin-preflight-db pg_restore '*) cat > "$fixture/trial.db";;
  'exec spin-preflight bun '*)
    cmp "$fixture/source.db" "$fixture/trial.db" || exit 1
    echo migrated >> "$fixture/trial.db"
    [ "$scenario" != preflight_failure ];;
  'inspect '*spin-preflight) echo false;;
  'compose '*'ps -q app') printf 'old-a\nold-b\n';;
  'compose '*'ps -aq app') printf 'old-a\nold-b\nnew-a\nnew-b\n';;
  'compose '*'up -d --wait --wait-timeout 120 --no-deps --no-recreate --scale app=4 app') [ "$scenario" != unhealthy_replica ];;
  'compose '*'exec -T caddy caddy reload '*)
    if [ "$scenario" = post_reload_failure ] && [ ! -e "$fixture/reload_failed" ]; then
      touch "$fixture/reload_failed"
      exit 1
    fi;;
  'compose '*'build -q --build-arg DEPLOYER_REVISION=fixture-deployer deployer')
    if [ "$scenario" = deployer_retry ] && [ ! -e "$fixture/deployer_failed" ]; then
      touch "$fixture/deployer_failed"
      exit 1
    fi;;
  'tag sonosphere:candidate sonosphere:live') echo candidate > "$fixture/live";;
  'tag previous-image sonosphere:live') echo previous-image > "$fixture/live";;
  'run -d --rm '*sonosphere-deployer*'up -d deployer')
    test "$(cat "$fixture/source/deployed")" = candidate;;
esac
STUB
chmod +x "$fixture/bin/"*
printf 'fixture-token\n' > "$fixture/source/github.token"
printf 'original rows\n' > "$fixture/source.db"
cp "$fixture/source.db" "$fixture/source.before"

assert_call() { grep -Fq -- "$1" "$fixture/calls"; }
no_call() { ! assert_call "$1" || { echo "Unexpected Docker call: $1" >&2; return 1; }; }
run_poll() {
  local status=0
  PATH="$fixture/bin:$PATH" timeout 15s sh "$fixture/deploy.sh" > "$fixture/output" 2>&1 || status=$?
  test "$status" = "$1"
}

for scenario in backup_failure preflight_failure unhealthy_replica unwritable_marker wrong_marker same_sha no_migrations migrations docs_only pending_release post_reload_failure deployer_retry; do
  export scenario
  export main_head=candidate
  unset DEPLOYER_REVISION
  echo "Deploy fixture: $scenario"
  : > "$fixture/calls"
  echo previous-image > "$fixture/live"
  rm -f "$fixture/source/"{deployed,deploy.deployed} "$fixture/source/state/"{deploy.failed,deploy.retry,deploy.attempts}
  rm -f "$fixture/source/state/"post.*
  rm -f "$fixture/source/state/"deployer.*
  case "$scenario" in
    docs_only|pending_release) main_head=docs;;
    same_sha)
      echo candidate > "$fixture/source/deployed"
      export DEPLOYER_REVISION=fixture-deployer;;
    no_migrations|migrations) echo previous > "$fixture/source/deployed";;
    wrong_marker) echo candidate > "$fixture/source/deploy.deployed";;
    unwritable_marker) mkdir "$fixture/source/deployed";;
  esac
  if [ "$scenario" = unwritable_marker ]; then run_poll 1; else run_poll 0; fi
  cmp "$fixture/source.before" "$fixture/source.db"
  case "$scenario" in
    docs_only)
      test "$(cat "$fixture/source/deployed")" = candidate
      assert_call 'pull -q ghcr.io/sonosphere-fm/sonosphere:candidate';;
    pending_release)
      test ! -e "$fixture/source/deployed"
      no_call 'pull -q';;
    backup_failure)
      no_call 'run -d --name spin-preflight'
      no_call 'tag sonosphere:candidate sonosphere:live';;
    preflight_failure)
      assert_call '--network none'
      assert_call 'pg_restore --exit-on-error --schema-only'
      assert_call 'pg_restore --exit-on-error --data-only'
      assert_call '--table=__drizzle_migrations --table=__drizzle_migrations_id_seq'
      assert_call '--network container:spin-preflight-db'
      assert_call '-e PREFLIGHT=1 -e MIGRATIONS= -e VALKEY_URL='
      test "$(grep -c '^rm -fv spin-preflight spin-preflight-db$' "$fixture/calls")" = 2
      no_call 'tag sonosphere:candidate sonosphere:live';;
    unhealthy_replica)
      assert_call 'up -d --wait postgres valkey caddy backup'
      assert_call 'rm -f new-a new-b'
      no_call 'stop old-a'
      assert_call 'tag previous-image sonosphere:live'
      test "$(cat "$fixture/live")" = previous-image
      no_call 'caddy reload';;
    unwritable_marker)
      test -d "$fixture/source/deployed"
      rmdir "$fixture/source/deployed"
      test "$(cat "$fixture/live")" = candidate
      no_call 'up -d deployer';;
    wrong_marker)
      test "$(cat "$fixture/source/deployed")" = candidate
      assert_call 'build -q --build-arg DEPLOYER_REVISION=fixture-deployer deployer'
      assert_call 'run -d --rm -v /run/user/1001/docker.sock:/var/run/docker.sock'
      assert_call 'up -d deployer'
      : > "$fixture/calls"
      export DEPLOYER_REVISION=fixture-deployer
      run_poll 0
      test ! -s "$fixture/calls";;
    same_sha) test ! -s "$fixture/calls";;
    no_migrations)
      assert_call 'up -d --wait --wait-timeout 120 --no-deps --no-recreate --scale app=4 app'
      test "$(grep -n 'stop old-a old-b' "$fixture/calls" | cut -d: -f1)" -gt \
        "$(grep -n -- '--scale app=4' "$fixture/calls" | cut -d: -f1)"
      assert_call 'rm -f old-a old-b'
      no_call '/deploy/backup.sh deploy'
      no_call 'run -d --name spin-preflight'
      no_call 'run --rm --no-deps -T app'
      no_call 'caddy reload'
      test "$(cat "$fixture/live")" = candidate
      test "$(cat "$fixture/source/deployed")" = candidate;;
    migrations)
      assert_call '/deploy/backup.sh deploy'
      assert_call 'run -d --name spin-preflight'
      test "$(grep -n 'run --rm --no-deps -T app' "$fixture/calls" | cut -d: -f1)" -lt \
        "$(grep -n -- '--scale app=4' "$fixture/calls" | cut -d: -f1)"
      test "$(grep -n 'up -d --wait postgres valkey caddy backup' "$fixture/calls" | cut -d: -f1)" -lt \
        "$(grep -n 'backup.sh deploy' "$fixture/calls" | cut -d: -f1)"
      assert_call 'caddy reload'
      test "$(cat "$fixture/live")" = candidate;;
    post_reload_failure)
      test "$(cat "$fixture/live")" = candidate
      test "$(cat "$fixture/source/deployed")" = candidate
      test "$(cat "$fixture/source/state/post.failed")" = candidate
      test ! -e "$fixture/source/state/deploy.failed"
      echo 0 > "$fixture/source/state/post.retry"
      : > "$fixture/calls"
      run_poll 0
      assert_call 'caddy reload'
      no_call 'pull -q'
      no_call '/deploy/backup.sh deploy'
      test ! -e "$fixture/source/state/post.pending";;
    deployer_retry)
      test "$(cat "$fixture/source/deployed")" = candidate
      test "$(cat "$fixture/source/state/deployer.failed")" = fixture-deployer
      no_call 'up -d deployer'
      echo 0 > "$fixture/source/state/deployer.retry"
      : > "$fixture/calls"
      run_poll 0
      assert_call 'up -d deployer'
      no_call 'pull -q'
      test "$(cat "$fixture/source/state/deployer.attempts")" = 2
      : > "$fixture/calls"
      export DEPLOYER_REVISION=fixture-deployer
      run_poll 0
      test "$(cat "$fixture/source/deployer.deployed")" = fixture-deployer
      test ! -e "$fixture/source/state/deployer.failed"
      test ! -s "$fixture/calls";;
  esac
  case "$scenario" in
    backup_failure|preflight_failure|unhealthy_replica)
      test "$(cat "$fixture/source/state/deploy.failed")" = candidate
      test ! -e "$fixture/source/deployed"
      no_call 'up -d deployer';;
  esac
done
