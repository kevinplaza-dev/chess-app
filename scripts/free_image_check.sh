#!/bin/sh
# Does the image Render deploys (deploy/render-free/Dockerfile) start in the right order?
#
#   docker build -f deploy/render-free/Dockerfile -t chess-free:ci .
#   sh scripts/free_image_check.sh chess-free:ci
#
# Starts it on an empty PostgreSQL and polls "/". The first answer must be 200, and the
# API must answer right after it: if nginx opened first, the visitor who woke a sleeping
# service would get an error page. Then a stop must take seconds, not the kill timeout.
# Uses its own network and containers (prefix fic-) and removes them at the end.
set -eu
IMAGE=$1
NET=fic-net
cleanup() {
    docker rm -f fic-app fic-db >/dev/null 2>&1 || true
    docker network rm "$NET" >/dev/null 2>&1 || true
}
trap cleanup EXIT
cleanup
fail() {
    echo "FAIL: $1"
    docker logs --tail 30 fic-app 2>&1 || true
    exit 1
}
probe() {
    curl -s --noproxy '*' -m 10 -o /dev/null -w '%{http_code}' "http://$ADDRESS$1" || true
}

docker network create "$NET" >/dev/null
docker run -d --name fic-db --network "$NET" -e POSTGRES_USER=chess \
    -e POSTGRES_PASSWORD=fic_password -e POSTGRES_DB=chess postgres:17-bookworm >/dev/null
until docker exec fic-db pg_isready -h 127.0.0.1 -U chess -d chess >/dev/null 2>&1; do sleep 1; done
# Throwaway key for this local check only (the image refuses the repo's marked test keys).
# One slow CPU, as on Render's free plan, keeps the gap between nginx and the API wide.
docker run -d --name fic-app --network "$NET" --cpus 0.5 --memory 512m \
    -p 127.0.0.1::10000 -e CORS_ORIGINS='["https://example.test"]' \
    -e DATABASE_URL=postgresql://chess:fic_password@fic-db:5432/chess \
    -e JWT_SECRET=fic-local-check-key-0123456789abcdef0123456789 "$IMAGE" >/dev/null
ADDRESS=$(docker port fic-app 10000/tcp)

tries=0
until [ "$(probe /)" = 200 ]; do
    tries=$((tries + 1))
    [ "$tries" -lt 600 ] || fail "no page after 600 tries"
    [ "$(docker inspect -f '{{.State.Running}}' fic-app)" = true ] || fail "the container exited"
    sleep 0.2
done
status=$(probe /api/v1/auth/csrf)
[ "$status" = 200 ] || fail "the page is up but the API answers $status"
echo "first page and API answered together"
status=$(probe /api/v1/leaderboard)
[ "$status" = 200 ] || fail "leaderboard (database) answers $status"
if docker exec fic-app sh -c 'ls /usr/share/nginx/html/audio' | grep -v '^placeholder$'; then
    fail "private songs are in the image"
fi
docker stop -t 30 fic-app >/dev/null
code=$(docker inspect -f '{{.State.ExitCode}}' fic-app)
[ "$code" != 137 ] || fail "SIGTERM was ignored until the kill"
echo "ok"
