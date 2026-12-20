#!/bin/sh
# Does production nginx follow the API to a new address after an API redeploy?
#
#   scripts/nginx_redeploy_check.sh <frontend production image> <backend production image>
#
# Build the images first (docker build --target production -t <tag> frontend|backend).
# Uses its own network and containers (prefix nrc-, no host ports) and removes them at
# the end. It mimics a Render deploy: a new API instance joins under the same name,
# then the old one stops; Render keeps the old one about 60 s, OVERLAP defaults to 15 s.
# Two nginx containers proxy to it:
#   nrc-web        API_UPSTREAM=api:8000, a plain Docker name (as on a laptop).
#   nrc-web-render API_UPSTREAM=chess-api:8000, a bare name that resolves only through
#                  the resolv.conf search domain, as Render's private `hostport` may.
#                  nginx's resolver ignores search domains; this catches that.
# Three more start BEFORE the API exists (an API that is still building or migrating):
#   nrc-early        api:8000, no search domain.
#   nrc-early-search api:8000 with a search domain (a host whose resolv.conf has one).
#   nrc-early-render chess-api:8000 with the search domain, as nrc-web-render.
# Prints the status of /api/v1/leaderboard through each nginx before and after; exits 1
# if any request fails.
set -eu
WEB=$1
API=$2
OVERLAP=${OVERLAP:-15}
NET=nrc-net
WEBS="nrc-web nrc-web-render nrc-early nrc-early-search nrc-early-render"
# Throwaway key for this local check only (unmarked: the production image refuses
# marked keys). Never use it anywhere else.
ENV="-e APP_ENV=production -e CORS_ORIGINS=[\"https://example.test\"] \
 -e DATABASE_URL=postgresql://chess:nrc_password@nrc-db:5432/chess \
 -e JWT_SECRET=nrc-local-check-key-0123456789abcdef0123456789"

cleanup() {
    # shellcheck disable=SC2086
    docker rm -f $WEBS nrc-api-1 nrc-api-2 nrc-db >/dev/null 2>&1 || true
    docker network rm "$NET" >/dev/null 2>&1 || true
}
trap cleanup EXIT
cleanup
probe() {
    docker run --rm --network "$NET" --entrypoint python "$API" -c "
import urllib.request, urllib.error
try:
    print(urllib.request.urlopen('http://$1:8080/api/v1/leaderboard', timeout=10).status)
except urllib.error.HTTPError as e:
    print(e.code)"
}
api() {
    # shellcheck disable=SC2086
    docker run -d --name "$1" --network "$NET" --network-alias api \
        --network-alias chess-api.svc.rv.internal $ENV "$API" >/dev/null
}

web() {
    name=$1
    shift
    docker run -d --name "$name" --network "$NET" "$@" "$WEB" >/dev/null
}
SEARCH="--dns-search svc.rv.internal --dns-opt ndots:1"

docker network create "$NET" >/dev/null
web nrc-early -e API_UPSTREAM=api:8000
# shellcheck disable=SC2086
web nrc-early-search $SEARCH -e API_UPSTREAM=api:8000
# shellcheck disable=SC2086
web nrc-early-render $SEARCH -e API_UPSTREAM=chess-api:8000
docker run -d --name nrc-db --network "$NET" -e POSTGRES_USER=chess \
    -e POSTGRES_PASSWORD=nrc_password -e POSTGRES_DB=chess postgres:17-bookworm >/dev/null
until docker exec nrc-db pg_isready -U chess -d chess >/dev/null 2>&1; do sleep 1; done
sleep 2
# shellcheck disable=SC2086
docker run --rm --network "$NET" $ENV "$API" alembic upgrade head >/dev/null 2>&1
api nrc-api-1
sleep 4
web nrc-web -e API_UPSTREAM=api:8000
# shellcheck disable=SC2086
web nrc-web-render $SEARCH -e API_UPSTREAM=chess-api:8000
# The early ones cached "not found" (resolver valid=10s) and re-resolve on their
# own schedule: give each up to 30 s after the API started to pick it up.
for web in nrc-early nrc-early-search nrc-early-render; do
    waited=4
    until [ "$(probe "$web")" = 200 ] || [ "$waited" -ge 30 ]; do
        sleep 2
        waited=$((waited + 2))
    done
    echo "$web reached the API about ${waited}s after it started"
done
failed=0
check() {
    for web in $WEBS; do
        status=$(probe "$web")
        echo "$1 $web: $status"
        [ "$status" = 200 ] || failed=1
    done
}
check "before redeploy"
api nrc-api-2
sleep "$OVERLAP"
docker rm -f nrc-api-1 >/dev/null
for i in 1 2 3; do check "after redeploy #$i"; done
if [ "$failed" != 0 ]; then
    for web in $WEBS; do echo "== $web" && docker logs --tail 3 "$web" 2>&1; done
fi
exit "$failed"
