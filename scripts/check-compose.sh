#!/bin/sh
set -eu

cd "$(dirname "$0")/.."
project="convs-check-$(date +%s)-$$"
export CONVS_HTTP_PORT="${CONVS_CHECK_PORT:-18080}"
base="http://127.0.0.1:$CONVS_HTTP_PORT"
cleanup() {
  docker compose -p "$project" down --volumes --remove-orphans >/dev/null 2>&1 || true
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
compose() { docker compose -p "$project" "$@"; }
status() { curl --silent --show-error --max-time 5 --output /dev/null --write-out '%{http_code}' "$@"; }
wait_status() {
  expected="$1"
  url="$2"
  count=0
  while [ "$count" -lt 40 ]; do
    if [ "$(status "$url" || true)" = "$expected" ]; then return 0; fi
    count=$((count + 1))
    sleep 2
  done
  echo "Expected HTTP $expected from $url" >&2
  return 1
}

compose config --quiet
compose up --build --detach --wait --wait-timeout 300
curl --fail --silent --show-error --max-time 10 "$base/api/v1/health/ready" >/dev/null
curl --fail --silent --show-error --max-time 10 "$base/" >/dev/null
test "$(status -H 'Host: invalid.example' "$base/")" = "421"
test "$(status -H "Origin: $base" -X POST "$base/api/v1/health/live")" = "405"
compose exec -T db psql -U convs_migrator -d convs -v ON_ERROR_STOP=1 -c \
  "CREATE TABLE convs.smoke_probe (value text PRIMARY KEY); INSERT INTO convs.smoke_probe VALUES ('persisted');" >/dev/null
compose down
compose up --detach --wait --wait-timeout 180
value="$(compose exec -T db psql -U convs_migrator -d convs -At -c 'SELECT value FROM convs.smoke_probe')"
test "$value" = "persisted"
wait_status 200 "$base/api/v1/health/ready"
compose stop db
wait_status 503 "$base/api/v1/health/ready"
test "$(status "$base/api/v1/health/live")" = "200"
compose start db
wait_status 200 "$base/api/v1/health/ready"

# Damage only the disposable database's migration checksum to test failed startup.
compose exec -T db psql -U convs_migrator -d convs -v ON_ERROR_STOP=1 -c \
  "UPDATE public._sqlx_migrations SET checksum = decode('00', 'hex') WHERE version = 1;" >/dev/null
compose down
if compose up --detach --wait --wait-timeout 120; then
  echo "Expected migration startup to fail" >&2
  exit 1
fi
migration_container="$(compose ps --all --quiet migrate)"
test -n "$migration_container"
test "$(docker inspect --format '{{.State.ExitCode}}' "$migration_container")" = "1"
for service in api worker web; do
  test -z "$(compose ps --status running --quiet "$service")"
done
echo "Container startup, persistence, readiness and failed-migration checks passed."
