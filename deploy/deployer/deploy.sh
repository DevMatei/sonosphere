#!/bin/sh
# Polls GitHub's main every 10 seconds (every second while waiting for an image) and deploys a new commit once CI has published
# its image to GHCR. The checkout only supplies compose.yaml and deploy/. Fetches with /opt/spin/github.token
# (read-only). Posts progress to the Discord webhook in /opt/spin/discord.webhook if there is one. Purges Cloudflare
# after a release when /opt/spin/cloudflare.zone and /opt/spin/cloudflare.token are present.
# Also deploys the Discord bot when its main changes, once its settings are in /opt/spin/bot.env.
# Upgrade this deployer before the first app release that requires restored-database preflight.
A=/opt/spin
SRC=$A/src
# /opt/spin belongs to root, so retry bookkeeping lives in a directory the rootless daemon's user owns.
STATE=$A/state
REPO=github.com/sonosphere-fm/sonosphere
IMAGE=ghcr.io/sonosphere-fm/sonosphere
LOG=/tmp/deploy.log
COMPOSE="docker compose -f $SRC/compose.yaml"
BOT=$A/bot
BOT_REPO=https://github.com/sonosphere-fm/bot

git_() {
  auth=$(printf 'x-access-token:%s' "$(tr -d ' \n' < $A/github.token)" | base64 | tr -d '\n')
  git -c credential.helper= -c "http.https://$REPO.extraHeader=Authorization: Basic $auth" "$@"
}

notify() {
  [ -s $A/discord.webhook ] || return 0
  body=""
  [ -n "$3" ] && body=$(tail -n 30 "$3" | tail -c 1800)
  jq -n --arg title "$2" --argjson color "$1" --arg body "$body" '{
    username: "Sonosphere deploys",
    allowed_mentions: { parse: [] },
    embeds: [{ title: $title[:250], color: $color, description: (if $body == "" then null else "```\n\($body)\n```" end) }]
  }' | curl -s -o /dev/null --max-time 10 -H "content-type: application/json" -d @- "$(tr -d ' \n' < $A/discord.webhook)"
}

digest() {
  token=$(curl -sf --max-time 10 "https://ghcr.io/token?scope=repository:${IMAGE#ghcr.io/}:pull" | jq -r .token) &&
    curl -sfI --max-time 10 -H "Authorization: Bearer $token" \
      -H "Accept: application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.v2+json" \
      "https://ghcr.io/v2/${IMAGE#ghcr.io/}/manifests/$1" | tr -d '\r' | awk 'tolower($1) == "docker-content-digest:" { print $2 }'
}

# CI tags each image :pending before its gate passes, so its layers can download while the gate finishes.
prefetch() {
  pending=$(digest pending)
  [ -n "$pending" ] && [ "$pending" != "$prefetched" ] || return 0
  prefetched=$pending
  docker pull -q "$IMAGE@$pending" > /dev/null 2>&1 &
}

mark_deployed() {
  marker=$1.deployed
  [ "$1" != deploy ] || marker=deployed
  printf '%s\n' "$2" > "$A/$marker" || return 1
  rm -f "$STATE/$1.failed" "$STATE/$1.retry" "$STATE/$1.attempts"
}

mark_failed() {
  attempts=0
  if [ "$2" = "$(cat "$STATE/$1.failed" 2>/dev/null)" ]; then
    attempts=$(cat "$STATE/$1.attempts" 2>/dev/null || echo 0)
  fi
  attempts=$((attempts + 1))
  echo "$attempts" > "$STATE/$1.attempts"
  echo "$2" > "$STATE/$1.failed"
  if [ "$attempts" -ge 7 ]; then
    delay=3600
  else
    delay=$((60 << (attempts - 1)))
  fi
  echo $(( $(date +%s) + delay )) > "$STATE/$1.retry"
  echo "retrying $2 in ${delay}s (attempt $attempts)"
}

waiting_to_retry() {
  failed=$(cat "$STATE/$1.failed" 2>/dev/null)
  retry=$(cat "$STATE/$1.retry" 2>/dev/null)
  [ "$2" = "$failed" ] && [ -n "$retry" ] && [ "$(date +%s)" -lt "$retry" ]
}

# Keep the restored database and trial app off the live network, with no live data mount.
preflight() (
  trap 'docker rm -fv spin-preflight spin-preflight-db >/dev/null 2>&1 || true' EXIT
  trap 'exit 1' HUP INT TERM
  docker rm -fv spin-preflight spin-preflight-db >/dev/null 2>&1 || true
  docker run -d --name spin-preflight-db --network none --shm-size 256m \
    -e POSTGRES_USER=spin -e POSTGRES_DB=sonosphere -e POSTGRES_PASSWORD=preflight postgres:17 >/dev/null || return 1

  if ! trial_db_ready; then
    echo "Trial database did not become ready"
    docker logs --tail 30 spin-preflight-db
    return 1
  fi
  # Scrobbles dominate the dump, so restore only the schema and the migration journal it needs to apply pending migrations.
  docker exec -i spin-preflight-db pg_restore --exit-on-error --schema-only --no-owner --no-privileges \
    -U spin -d sonosphere < "$2" || return 1
  docker exec -i spin-preflight-db pg_restore --exit-on-error --data-only --no-owner --no-privileges \
    --table=__drizzle_migrations --table=__drizzle_migrations_id_seq -U spin -d sonosphere < "$2" || return 1
  docker run -d --name spin-preflight --network container:spin-preflight-db --env-file "$A/spin.env" \
    -e PREFLIGHT=1 -e MIGRATIONS= -e VALKEY_URL= -e READINESS_SOCKET=/tmp/sonosphere-ready.sock \
    -e DATABASE_URL=postgres://spin:preflight@127.0.0.1/sonosphere "sonosphere:$1" >/dev/null || return 1

  for _ in $(seq 60); do
    docker exec spin-preflight bun -e '
      fetch("http://localhost/health/ready", { unix: process.env.READINESS_SOCKET, signal: AbortSignal.timeout(3000) })
        .then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))' && return 0
    [ "$(docker inspect -f '{{.State.Running}}' spin-preflight)" = true ] || break
    sleep 1
  done
  echo "Trial app did not become ready"
  docker logs --tail 30 spin-preflight
  return 1
)

trial_db_ready() {
  for _ in $(seq 60); do
    docker exec spin-preflight-db pg_isready -h 127.0.0.1 -U spin -d sonosphere >/dev/null && return 0
    [ "$(docker inspect -f '{{.State.Running}}' spin-preflight-db)" = true ] || break
    sleep 1
  done
  return 1
}

timed() {
  label=$1
  shift
  phase_started=$(date +%s)
  if "$@"; then phase_status=0; else phase_status=$?; fi
  echo "$label: $(( $(date +%s) - phase_started ))s (exit $phase_status)"
  return "$phase_status"
}

backup_db() {
  timed "Backup image build" $COMPOSE build -q backup || return $?
  timed "Database backup" $COMPOSE run --rm --no-deps -T backup sh /deploy/backup.sh deploy "$1"
}

pull() {
  docker pull -q "$IMAGE:$1" > /dev/null || return 1
  revision=$(docker image inspect -f '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$IMAGE:$1")
  if [ "$revision" != "$1" ]; then
    echo "$IMAGE:$1 was built from ${revision:-an unknown commit}"
    return 1
  fi
  docker tag "$IMAGE:$1" "sonosphere:$1" && docker rmi -f "$IMAGE:$1" > /dev/null
}

purge_cloudflare() {
  [ -s $A/cloudflare.zone ] && [ -s $A/cloudflare.token ] || return 0
  zone=$(tr -d ' \n' < $A/cloudflare.zone)
  token=$(tr -d ' \n' < $A/cloudflare.token)
  curl -sS --max-time 15 -X POST "https://api.cloudflare.com/client/v4/zones/$zone/purge_cache" \
    -H "Authorization: Bearer $token" -H 'content-type: application/json' \
    --data '{"purge_everything":true}' | jq -e '.success == true' > /dev/null
}

# Without a provable migration-free diff from the live commit, take the backup and run preflight.
migrates() {
  live=$(cat $A/deployed 2>/dev/null)
  [ -z "$live" ] || ! git -C $SRC diff --quiet "$live" "$1" -- server/db/migrations
}

# Index builds can outlast the app healthcheck, so migrations run before the replicas start.
apply_migrations() {
  $COMPOSE run --rm --no-deps -T app bun -e 'await import("/app/server/db/client.ts"); process.exit(0)'
}

# New replicas start beside the old ones (the app binds with reusePort). The old ones keep serving until retire stops
# them after the release is announced.
replace_services() {
  old=$($COMPOSE ps -q app)
  # Allow two minutes for readiness, then remove the new replicas and let ship restore the live tag.
  if ! $COMPOSE up -d --wait --wait-timeout 120 --no-deps --no-recreate --scale app=$(($(echo $old | wc -w) + 2)) app; then
    $COMPOSE ps -aq app | grep -vxF "$old" | xargs -r docker rm -f > /dev/null
    return 1
  fi
  echo $old > /tmp/retiring
}

retire() {
  retiring=$(cat /tmp/retiring 2>/dev/null)
  rm -f /tmp/retiring
  [ -n "$retiring" ] || return 0
  docker stop $retiring > /dev/null
  docker rm -f $retiring > /dev/null
}

ship() {
  set -e
  migrating=
  $COMPOSE up -d --wait postgres valkey caddy backup > /tmp/infra.log 2>&1 &
  infra=$!
  if ! migrates "$1"; then
    echo "no migrations since the live commit, skipping backup and preflight"
    timed "App image pull" pull "$1" || { wait $infra; return 1; }
  else
    # The one-off backup needs the live database to be ready.
    wait $infra || { cat /tmp/infra.log; return 1; }
    infra=
    backup_stamp=$(date -u +%Y%m%d-%H%M%S)
    backup_db "$backup_stamp" > /tmp/backup.log 2>&1 &
    backup=$!
    timed "App image pull" pull "$1" || { wait $backup; return 1; }
    if ! wait $backup; then
      cat /tmp/backup.log
      return 1
    fi
    cat /tmp/backup.log
    timed "Preflight" preflight "$1" "/opt/spin-backup/spin-$backup_stamp-deploy.dump" || return $?
    migrating=1
  fi
  if [ -n "$infra" ] && ! wait $infra; then
    cat /tmp/infra.log
    return 1
  fi
  previous=$(docker image inspect -f '{{.Id}}' sonosphere:live 2>/dev/null || true)
  docker tag "sonosphere:$1" sonosphere:live || return $?
  if { [ -n "$migrating" ] && ! timed "Migrations" apply_migrations; } ||
    ! timed "Service replacement" replace_services; then
    if [ -n "$previous" ]; then
      docker tag "$previous" sonosphere:live && echo "restored the previous live image"
    else
      docker rmi -f sonosphere:live > /dev/null 2>&1 || true
    fi
    return 1
  fi
}

prune_images() {
  docker image ls sonosphere --format '{{.Tag}}' | grep -v live | tail -n +4 | sed 's/^/sonosphere:/' | xargs -r docker rmi -f &&
  docker image prune -f > /dev/null
}

post_release() (
  [ -r "$STATE/post.pending" ] || return 0
  read -r release prior < "$STATE/post.pending"
  [ "$release" = "$1" ] || return 0
  waiting_to_retry post "$release" && return 0
  if (
    git -C "$SRC" checkout -q --detach "$release" || exit 1
    if [ -z "$prior" ] || ! git -C "$SRC" diff --quiet "$prior" "$release" -- deploy/Caddyfile; then
      timed "Caddy reload" $COMPOSE exec -T caddy caddy reload --config /etc/caddy/Caddyfile || exit 1
    fi
    timed "Cloudflare cache purge" purge_cloudflare && prune_images
  ) > "$STATE/post.log" 2>&1; then
    cat "$STATE/post.log"
    rm -f "$STATE/post.pending" "$STATE/post.failed" "$STATE/post.retry" "$STATE/post.attempts" "$STATE/post.log"
  else
    cat "$STATE/post.log"
    notify 15548997 "Post-deploy work failed for ${release}; the release is still live" "$STATE/post.log"
    mark_failed post "$release"
  fi
)

fetch() {
  git -C $SRC cat-file -e "$1^{commit}" 2>/dev/null || git_ -C $SRC fetch -q --depth 50 "https://$REPO" main
}

deploy() {
  head=$1
  short=$(echo "$head" | cut -c1-7)
  if ! { fetch "$head" && git -C $SRC checkout -q --force --detach "$head"; } > $LOG 2>&1; then
    notify 15548997 "Deploy failed: couldn't fetch $short" $LOG
    mark_failed deploy "$head"
    return
  fi
  what=$(git -C $SRC log -1 --format='%h %an: %s')
  echo "deploying $what"
  notify 16705372 "Deploying $what" &
  started=$(date +%s)
  if ! (ship "$head") > $LOG 2>&1; then
    cat $LOG
    notify 15548997 "Deploy failed: $what (the live site was left as it was)" $LOG
    mark_failed deploy "$head"
    return
  fi
  cat $LOG
  if ! printf '%s %s\n' "$head" "$live" > "$STATE/post.pending"; then
    notify 15548997 "Could not record post-deploy work for $what"
  fi
  if ! mark_deployed deploy "$head"; then
    notify 15548997 "Deployed $what but could not update the deployment marker; stopping retries"
    exit 1
  fi
  notify 5763719 "Deployed $what in $(( $(date +%s) - started ))s"
  retire
  post_release "$head"
}

upgrade_deployer() (
  [ -n "$1" ] || return 0
  files=$(git -C "$SRC" ls-tree "$1" -- compose.yaml deploy/deployer) || return 1
  [ -n "$files" ] || return 1
  revision=$(printf '%s\n' "$files" | git -C "$SRC" hash-object --stdin) || return 1
  [ "$revision" != "${DEPLOYER_REVISION:-}" ] || return 0
  waiting_to_retry deployer "$revision" && return 0
  # Only the replacement can confirm startup and clear these retries.
  mark_failed deployer "$revision"
  if ! {
    git -C "$SRC" checkout -q --detach "$1" &&
      $COMPOSE build -q --build-arg "DEPLOYER_REVISION=$revision" deployer &&
      docker run -d --rm -v /run/user/1001/docker.sock:/var/run/docker.sock -v "$A:$A" \
        sonosphere-deployer $COMPOSE up -d deployer
  } > "$STATE/deployer.log" 2>&1; then
    cat "$STATE/deployer.log"
    notify 15548997 "Deployer upgrade failed" "$STATE/deployer.log"
  fi
)

deploy_bot() {
  head=$1
  if ! {
    { [ -d $BOT/.git ] || git clone -q --depth 1 $BOT_REPO $BOT; } &&
      git -C $BOT fetch -q --depth 1 $BOT_REPO main &&
      git -C $BOT checkout -q --force --detach "$head" &&
      ln -sf $A/bot.env $BOT/.env
  } > $LOG 2>&1; then
    notify 15548997 "Bot deploy failed: couldn't fetch $(echo "$head" | cut -c1-7)" $LOG
    mark_failed bot "$head"
    return
  fi
  what=$(git -C $BOT log -1 --format='%h %an: %s')
  echo "deploying bot $what"
  if timed "Bot build and start" docker compose -p sono-bot -f $BOT/compose.yaml up -d --build --wait > $LOG 2>&1; then
    mark_deployed bot "$head"
    notify 5763719 "Deployed bot $what"
  else
    cat $LOG
    notify 15548997 "Bot deploy failed: $what" $LOG
    mark_failed bot "$head"
  fi
}

restart_database_if_requested() {
  request=$A/data/database-restart.pending
  handled=$A/data/database-restart.handled
  if [ -d "$request" ] && [ ! -L "$request" ] && [ ! -e "$handled" ] && mv -T "$request" "$handled"; then
    if $COMPOSE restart postgres > "$LOG" 2>&1; then
      notify 5763719 "PostgreSQL container restarted at an admin's request"
    else
      notify 15548997 "PostgreSQL restart failed" "$LOG"
    fi
    rmdir "$handled"
  fi
}

# Walk past unpublished docs commits, but stop at the first unpublished release change.
release_candidate() (
  cd "$SRC" || exit 1
  . "$(dirname "$0")/release-paths.sh" || exit 1
  candidate=$1
  while [ "$candidate" != "$2" ]; do
    if [ -n "$(digest "$candidate")" ]; then
      echo "$candidate"
      return 0
    fi
    if ! git cat-file -e "$candidate^" 2>/dev/null; then
      git_ fetch -q --depth 50 "https://$REPO" main || return 1
    fi
    parent=$(git rev-parse --verify "$candidate^" 2>/dev/null) || return 1
    docs_only "$parent" "$candidate" || return 1
    candidate=$parent
  done
  return 0
)

rmdir "$A/data/database-restart.handled" 2>/dev/null || true
if [ -n "${DEPLOYER_REVISION:-}" ]; then
  mark_deployed deployer "$DEPLOYER_REVISION"
fi
while true; do
  pause=10
  restart_database_if_requested
  head=$(git_ ls-remote "https://$REPO" refs/heads/main | cut -f1)
  live=$(cat "$A/deployed" 2>/dev/null)
  if [ -n "$head" ] && [ "$head" != "$live" ]; then
    if candidate=$(release_candidate "$head" "$live"); then
      if [ -n "$candidate" ] && ! waiting_to_retry deploy "$candidate"; then
        deploy "$candidate"
      fi
    else
      if [ "$head" != "$waiting" ]; then
        echo "waiting for $IMAGE:$head"
        waiting=$head
        waiting_since=$(date +%s)
        fetch "$head" > /dev/null 2>&1
      fi
      prefetch
      # Catch the image as soon as CI publishes it, without polling fast forever after a failed gate.
      [ $(( $(date +%s) - waiting_since )) -lt 300 ] && pause=1
    fi
  fi
  live=$(cat "$A/deployed" 2>/dev/null)
  post_release "$live"
  upgrade_deployer "$live"
  bot=$(git ls-remote "$BOT_REPO" refs/heads/main | cut -f1)
  if [ -s $A/bot.env ] && [ -n "$bot" ] && [ "$bot" != "$(cat $A/bot.deployed 2>/dev/null)" ] && ! waiting_to_retry bot "$bot"; then
    deploy_bot "$bot"
  fi
  sleep $pause
done
