# syntax=docker/dockerfile:1
# Build context is the repository root (pnpm workspace). Build with:
#   docker build -f services/telemetry/Dockerfile .
#
# Proxy: `pnpm install` uses the HTTP_PROXY/HTTPS_PROXY build args ONLY if
# the proxy host answers (probed with nc). When the proxy is in use (the
# sandbox egress proxy, which MITMs TLS) certificate verification is
# disabled for that step only (npm_config_strict_ssl=false); on networks
# without the proxy (e.g. GitHub Actions runners) the install runs direct
# with strict SSL. No secret or credential is committed: the build args
# carry only the credential-less proxy host URL.
FROM node:24-alpine AS build
WORKDIR /app
ARG HTTP_PROXY
ARG HTTPS_PROXY
ARG NO_PROXY
RUN corepack enable
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY services/telemetry/package.json ./services/telemetry/package.json
COPY packages/contracts/package.json ./packages/contracts/package.json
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
COPY packages/contracts/tsconfig.json ./packages/contracts/tsconfig.json
COPY packages/contracts/src ./packages/contracts/src
RUN pnpm --filter @factorymesh/contracts run build
COPY services/telemetry/tsconfig.json ./services/telemetry/tsconfig.json
COPY services/telemetry/src ./services/telemetry/src
COPY services/telemetry/drizzle ./services/telemetry/drizzle
COPY services/telemetry/scripts ./services/telemetry/scripts
RUN pnpm --filter @factorymesh/telemetry run build

FROM node:24-alpine AS runtime
# Runtime layout mirrors the pnpm workspace: each package's dependencies
# live in its OWN node_modules (services/telemetry/node_modules), symlinked
# into the shared store at /app/node_modules/.pnpm. Copying only the root
# node_modules leaves @nestjs/* etc. unresolvable, so `node dist/main.js`
# crashes with "Cannot find module" and the container exits immediately
# (compose then reports the service unhealthy). Keep both copies.
WORKDIR /app/services/telemetry
ENV NODE_ENV=production
COPY --from=build /app/node_modules /app/node_modules
COPY --from=build /app/packages/contracts /app/packages/contracts
COPY --from=build /app/services/telemetry/dist ./dist
COPY --from=build /app/services/telemetry/package.json ./package.json
COPY --from=build /app/services/telemetry/node_modules ./node_modules
EXPOSE 3005
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s \
  CMD wget -q --spider http://localhost:3005/health || exit 1
CMD ["node", "dist/main.js"]
