FROM node:24-bookworm-slim AS base
WORKDIR /app
# Run as node from the start (Vite writes node_modules/.vite in development).
RUN chown node:node /app
USER node
COPY --chown=node:node package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
FROM base AS development
COPY --chown=node:node . .
EXPOSE 5173
CMD ["npm", "run", "dev"]

FROM base AS build
COPY --chown=node:node . .
RUN npm run build

FROM nginxinc/nginx-unprivileged:stable-alpine AS production
ENV PORT=8080 \
    API_UPSTREAM=api:8000 \
    NGINX_ENTRYPOINT_LOCAL_RESOLVERS=1 \
    NGINX_ENVSUBST_FILTER="^(PORT|API_UPSTREAM|API_UPSTREAM_FQDN|NGINX_LOCAL_RESOLVERS)$"
COPY nginx.conf.template /etc/nginx/templates/default.conf.template
COPY security-headers.conf /etc/nginx/snippets/security-headers.conf
COPY --chmod=755 docker-entrypoint.d/16-api-upstream-fqdn.envsh /docker-entrypoint.d/
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 8080
