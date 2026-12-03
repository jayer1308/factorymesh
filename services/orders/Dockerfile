# syntax=docker/dockerfile:1
# Build context is the repository root (pnpm workspace). Build with:
#   docker build -f services/orders/Dockerfile --secret id=egress-ca,src=/path/to/ca.pem .
FROM node:24-alpine AS build
WORKDIR /app
ARG HTTP_PROXY
ARG HTTPS_PROXY
ARG NO_PROXY
ENV HTTP_PROXY=${HTTP_PROXY} HTTPS_PROXY=${HTTPS_PROXY} NO_PROXY=${NO_PROXY} \
    COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY services/orders/package.json ./services/orders/package.json
RUN --mount=type=secret,id=egress-ca,target=/tmp/ca.pem \
    NODE_EXTRA_CA_CERTS=/tmp/ca.pem pnpm install --frozen-lockfile --filter @factorymesh/orders
COPY services/orders/tsconfig.json ./services/orders/tsconfig.json
COPY services/orders/src ./services/orders/src
COPY services/orders/drizzle ./services/orders/drizzle
COPY services/orders/scripts ./services/orders/scripts
RUN pnpm --filter @factorymesh/orders run build

FROM node:24-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/services/orders/dist ./dist
COPY --from=build /app/services/orders/package.json ./package.json
COPY --from=build /app/node_modules ./node_modules
EXPOSE 3001
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s \
  CMD wget -q --spider http://localhost:3001/health || exit 1
CMD ["node", "dist/main.js"]
