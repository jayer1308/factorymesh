# syntax=docker/dockerfile:1
# Build context is the repo root (pnpm workspace).
FROM node:24-alpine AS build
WORKDIR /app
ARG HTTP_PROXY
ARG HTTPS_PROXY
ARG NO_PROXY
ENV HTTP_PROXY=${HTTP_PROXY} HTTPS_PROXY=${HTTPS_PROXY} NO_PROXY=${NO_PROXY}
RUN corepack enable
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY apps/simulator ./apps/simulator
COPY packages ./packages
RUN --mount=type=secret,id=egress-ca,target=/tmp/ca.pem \
    NODE_EXTRA_CA_CERTS=/tmp/ca.pem pnpm install --frozen-lockfile --filter @factorymesh/simulator...
RUN pnpm --filter @factorymesh/simulator run build

FROM node:24-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/apps/simulator/dist ./dist
COPY --from=build /app/apps/simulator/package.json ./package.json
COPY --from=build /app/node_modules ./node_modules
EXPOSE 3006
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://localhost:3006/health || exit 1
CMD ["node", "dist/main.js"]
