# syntax=docker/dockerfile:1
# Build context is the repository root (pnpm workspace). Build with:
#   docker build -f services/finance/Dockerfile --secret id=egress-ca,src=/path/to/ca.pem .
FROM node:24-alpine AS build
WORKDIR /app
ARG HTTP_PROXY
ARG HTTPS_PROXY
ARG NO_PROXY
ENV HTTP_PROXY=${HTTP_PROXY} HTTPS_PROXY=${HTTPS_PROXY} NO_PROXY=${NO_PROXY} \
    COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY services/finance/package.json ./services/finance/package.json
RUN --mount=type=secret,id=egress-ca,target=/tmp/ca.pem \
    NODE_EXTRA_CA_CERTS=/tmp/ca.pem pnpm install --frozen-lockfile --filter @factorymesh/finance
COPY services/finance/tsconfig.json ./services/finance/tsconfig.json
COPY services/finance/src ./services/finance/src
COPY services/finance/drizzle ./services/finance/drizzle
COPY services/finance/scripts ./services/finance/scripts
RUN pnpm --filter @factorymesh/finance run build

FROM node:24-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/services/finance/dist ./dist
COPY --from=build /app/services/finance/package.json ./package.json
COPY --from=build /app/node_modules ./node_modules
EXPOSE 3004
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s \
  CMD wget -q --spider http://localhost:3004/health || exit 1
CMD ["node", "dist/main.js"]
