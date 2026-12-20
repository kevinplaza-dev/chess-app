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
# Prints the status of /api/v1/leaderboard through each nginx before and after; exits 1
# if any request fails.
set -eu
WEB=$1
API=$2
OVERLAP=${OVERLAP:-15}
NET=nrc-net
ENV="-e APP_ENV=production -e CORS_ORIGINS=[\"https://example.test\"] \
 -e DATABASE_URL=postgresql://chess:nrc_password@nrc-db:5432/chess \
 -e JWT_SECRET=nrc-local-check-key-0123456789abcdef0123456789"

cleanup() {
    docker rm -f nrc-web nrc-web-render nrc-api-1 nrc-api-2 nrc-db >/dev/null 2>&1 || true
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

docker network create "$NET" >/dev/null
docker run -d --name nrc-db --network "$NET" -e POSTGRES_USER=chess \
    -e POSTGRES_PASSWORD=nrc_password -e POSTGRES_DB=chess postgres:17-bookworm >/dev/null
until docker exec nrc-db pg_isready -U chess -d chess >/dev/null 2>&1; do sleep 1; done
sleep 2
# shellcheck disable=SC2086
docker run --rm --network "$NET" $ENV "$API" alembic upgrade head >/dev/null 2>&1
api nrc-api-1
sleep 4
docker run -d --name nrc-web --network "$NET" -e API_UPSTREAM=api:8000 "$WEB" >/dev/null
docker run -d --name nrc-web-render --network "$NET" --dns-search svc.rv.internal \
    --dns-opt ndots:1 -e API_UPSTREAM=chess-api:8000 "$WEB" >/dev/null
sleep 2
failed=0
check() {
    for web in nrc-web nrc-web-render; do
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
[ "$failed" = 0 ] || docker logs --tail 5 nrc-web-render 2>&1
exit "$failed"
