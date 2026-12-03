# syntax=docker/dockerfile:1
# Build context is the repo root (pnpm workspace).
#
# Proxy: see services/orders/Dockerfile — `pnpm install` uses the
# HTTP_PROXY/HTTPS_PROXY build args ONLY if the proxy host answers
# (probed with nc); strict-ssl is disabled for that step only when the
# MITM sandbox proxy is in use. No secret or credential is committed.
FROM node:24-alpine AS build
WORKDIR /app
ARG HTTP_PROXY
ARG HTTPS_PROXY
ARG NO_PROXY
RUN corepack enable
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY apps/web ./apps/web
COPY packages ./packages
RUN <<EOF
set -e
U="${HTTP_PROXY#*://}"; U="${U%%/*}"; HOST="${U%%:*}"; PORT="${U##*:}"
case "$U" in *:*) ;; *) PORT=3128;; esac
if [ -n "$HOST" ] && nc -z -w 5 "$HOST" "$PORT" 2>/dev/null; then
  echo "proxy $HOST:$PORT reachable, using it (strict-ssl off for MITM)"
  export http_proxy="$HTTP_PROXY" https_proxy="$HTTPS_PROXY" no_proxy="$NO_PROXY" npm_config_strict_ssl=false
else
  echo "no proxy reachable, direct install"
  unset http_proxy https_proxy HTTP_PROXY HTTPS_PROXY
fi
pnpm install --frozen-lockfile
EOF
RUN pnpm --filter @factorymesh/contracts run build
RUN pnpm --filter @factorymesh/web... run build

FROM node:24-alpine AS runtime
# Runtime layout mirrors the pnpm workspace: the BFF's dependencies live
# in apps/web/node_modules, symlinked into the shared store at
# /app/node_modules/.pnpm. Copying only the root node_modules leaves
# @nestjs/* etc. unresolvable, so `node dist-bff/main.js` crashes with
# "Cannot find module" and the container exits immediately. Keep both
# copies. The SPA is still served from ./dist (the BFF resolves it from
# __dirname, so the WORKDIR change does not affect it).
WORKDIR /app/apps/web
ENV NODE_ENV=production
COPY --from=build /app/node_modules /app/node_modules
COPY --from=build /app/packages/contracts /app/packages/contracts
COPY --from=build /app/apps/web/dist ./dist
COPY --from=build /app/apps/web/dist-bff ./dist-bff
COPY --from=build /app/apps/web/package.json ./package.json
COPY --from=build /app/apps/web/node_modules ./node_modules
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://localhost:3000/health || exit 1
CMD ["node", "dist-bff/main.js"]
