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
COPY apps/simulator ./apps/simulator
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
pnpm install --frozen-lockfile --filter @factorymesh/simulator...
EOF
RUN pnpm --filter @factorymesh/simulator run build

FROM node:24-alpine AS runtime
# Runtime layout mirrors the pnpm workspace: the simulator's dependencies
# live in its OWN node_modules (apps/simulator/node_modules), symlinked
# into the shared store at /app/node_modules/.pnpm. Copying only the root
# node_modules leaves its deps unresolvable, so `node dist/main.js`
# crashes with "Cannot find module" and the container exits immediately.
# Keep both copies.
WORKDIR /app/apps/simulator
ENV NODE_ENV=production
COPY --from=build /app/node_modules /app/node_modules
COPY --from=build /app/apps/simulator/dist ./dist
COPY --from=build /app/apps/simulator/package.json ./package.json
COPY --from=build /app/apps/simulator/node_modules ./node_modules
EXPOSE 3006
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://localhost:3006/health || exit 1
CMD ["node", "dist/main.js"]
