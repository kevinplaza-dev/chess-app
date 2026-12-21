# Free Render deploy: nginx and the API in ONE free web service (guide: docs/DEPLOY_FREE.md).
# Free web services cannot receive private-network traffic, so the split
# chess-web -> chess-api of render.yaml needs a paid API. Here nginx proxies to
# the API on 127.0.0.1 inside the same container instead.
# Build context: the repository root.

FROM node:24-bookworm-slim AS web
WORKDIR /app
RUN chown node:node /app
USER node
COPY --chown=node:node frontend/package.json frontend/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY --chown=node:node frontend/ ./
RUN npm run build

# nginx's own Debian build, same release (bookworm) as the Python image, so its
# libraries (libssl3, libpcre2, zlib, libcrypt) are already there.
FROM nginx:1.28-bookworm AS nginx

FROM python:3.12-slim-bookworm
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    APP_ENV=production \
    PORT=10000
COPY --from=nginx /usr/sbin/nginx /usr/sbin/nginx
COPY --from=nginx /etc/nginx/mime.types /etc/nginx/mime.types
RUN groupadd --system chess && useradd --system --gid chess --home-dir /app chess \
    && mkdir -p /app /etc/nginx/snippets /var/log/nginx && chown chess:chess /app /var/log/nginx \
    && nginx -V 2>&1 | head -1
WORKDIR /app
COPY backend/requirements.lock ./
RUN pip install --no-deps --require-hashes -r requirements.lock
COPY --chown=chess:chess backend/ ./
COPY frontend/security-headers.conf /etc/nginx/snippets/security-headers.conf
COPY deploy/render-free/nginx.conf /etc/nginx/nginx.conf
COPY --chmod=755 deploy/render-free/start.sh /usr/local/bin/chess-start
# The same site config as the split deploy, with the API at a fixed loopback
# address: drop the resolver and the re-resolving upstream block.
COPY frontend/nginx.conf.template /tmp/site.template
RUN sed -e '1,/^upstream api {/{/^upstream api {/!d}' \
        -e '/^upstream api {/,/^}/c\upstream api {\n    server 127.0.0.1:8000;\n}' \
        /tmp/site.template > /etc/nginx/site.conf.template \
    && rm /tmp/site.template \
    && grep -q 'server 127.0.0.1:8000;' /etc/nginx/site.conf.template \
    && ! grep -Eq '^resolver| resolve' /etc/nginx/site.conf.template
COPY --from=web /app/dist /usr/share/nginx/html
USER chess
EXPOSE 10000
CMD ["chess-start"]
