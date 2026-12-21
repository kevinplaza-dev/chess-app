#!/bin/sh
# Start the API on loopback and nginx on $PORT; stop the container if either exits.
set -eu
cd /app
api=
web=
# Set before the migration: PID 1 ignores a SIGTERM it has no trap for.
trap 'kill -TERM $api $web 2>/dev/null || true; [ -n "$api" ] || exit 1' TERM INT
# Free web services have no pre-deploy command, so migrate here (single instance).
alembic upgrade head
sed "s/\${PORT}/${PORT}/g" /etc/nginx/site.conf.template > /tmp/site.conf
uvicorn app.main:create_app --factory --host 127.0.0.1 --port 8000 \
    --ws-max-size 8192 --ws-max-queue 8 --no-proxy-headers --no-server-header &
api=$!
# Open $PORT only once the API answers: Render sends the waiting visitor in as soon
# as the port is up, and nginx alone would answer /api/ with 502 for about 20 s.
until bash -c ': </dev/tcp/127.0.0.1/8000' 2>/dev/null; do
    kill -0 $api 2>/dev/null || exit 1
    sleep 1
done
nginx -g 'daemon off;' &
web=$!
# POSIX sh has no `wait -n`: poll until one of them is gone.
while kill -0 $api 2>/dev/null && kill -0 $web 2>/dev/null; do
    sleep 2
done
kill -TERM $api $web 2>/dev/null || true
wait
exit 1
