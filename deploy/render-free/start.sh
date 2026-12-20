#!/bin/sh
# Start the API on loopback and nginx on $PORT; stop the container if either exits.
set -eu
cd /app
# Free web services have no pre-deploy command, so migrate here (single instance).
alembic upgrade head
sed "s/\${PORT}/${PORT}/g" /etc/nginx/site.conf.template > /tmp/site.conf
uvicorn app.main:create_app --factory --host 127.0.0.1 --port 8000 \
    --ws-max-size 8192 --ws-max-queue 8 --no-proxy-headers --no-server-header &
api=$!
nginx -g 'daemon off;' &
web=$!
trap 'kill -TERM $api $web 2>/dev/null' TERM INT
# POSIX sh has no `wait -n`: poll until one of them is gone.
while kill -0 $api 2>/dev/null && kill -0 $web 2>/dev/null; do
    sleep 2
done
kill -TERM $api $web 2>/dev/null || true
wait
exit 1
