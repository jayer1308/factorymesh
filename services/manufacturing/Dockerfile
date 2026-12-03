# syntax=docker/dockerfile:1
# Build context is the repository root (pnpm workspace). Build with:
#   docker build -f services/manufacturing/Dockerfile --secret id=egress-ca,src=/path/to/ca.pem .
FROM node:24-alpine AS build
WORKDIR /app
ARG HTTP_PROXY
ARG HTTPS_PROXY
ARG NO_PROXY
ENV HTTP_PROXY=${HTTP_PROXY} HTTPS_PROXY=${HTTPS_PROXY} NO_PROXY=${NO_PROXY} \
    COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY services/manufacturing/package.json ./services/manufacturing/package.json
RUN --mount=type=secret,id=egress-ca,target=/tmp/ca.pem \
    NODE_EXTRA_CA_CERTS=/tmp/ca.pem pnpm install --frozen-lockfile --filter @factorymesh/manufacturing
COPY services/manufacturing/tsconfig.json ./services/manufacturing/tsconfig.json
COPY services/manufacturing/src ./services/manufacturing/src
COPY services/manufacturing/drizzle ./services/manufacturing/drizzle
COPY services/manufacturing/scripts ./services/manufacturing/scripts
RUN pnpm --filter @factorymesh/manufacturing run build

FROM node:24-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/services/manufacturing/dist ./dist
COPY --from=build /app/services/manufacturing/package.json ./package.json
COPY --from=build /app/node_modules ./node_modules
EXPOSE 3003
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s \
  CMD wget -q --spider http://localhost:3003/health || exit 1
CMD ["node", "dist/main.js"]
