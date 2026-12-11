# syntax=docker/dockerfile:1
# One Dockerfile, two runtime targets: `api` (also used by worker and migrate) and `web`.

ARG NODE_IMAGE=node:26.15.0-alpine

FROM ${NODE_IMAGE} AS base
ENV NEXT_TELEMETRY_DISABLED=1
WORKDIR /repo
# npm ci needs every workspace manifest listed in the lockfile, even for a filtered install.
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY packages/contracts/package.json packages/contracts/

FROM base AS deps
RUN --mount=type=cache,id=npm-cache,target=/root/.npm \
    npm ci --no-audit --no-fund

FROM deps AS build
COPY tsconfig.base.json ./
COPY packages/contracts packages/contracts
COPY apps/api apps/api
COPY apps/web apps/web
RUN npm run build -w @doclens/contracts

FROM build AS api-build
RUN npm run build -w @doclens/api

FROM build AS web-build
RUN npm run build -w @doclens/web

# Production dependencies of the API workspace only (no dev tooling, no web packages).
FROM base AS api-prod-deps
RUN --mount=type=cache,id=npm-cache,target=/root/.npm \
    npm ci --omit=dev --workspace @doclens/api --ignore-scripts --no-audit --no-fund

FROM ${NODE_IMAGE} AS api
ENV NODE_ENV=production
WORKDIR /app
COPY --from=api-prod-deps --chown=node:node /repo/node_modules ./node_modules
COPY --from=api-build --chown=node:node /repo/packages/contracts/package.json ./packages/contracts/
COPY --from=api-build --chown=node:node /repo/packages/contracts/dist ./packages/contracts/dist
COPY --from=api-build --chown=node:node /repo/apps/api/package.json ./apps/api/
COPY --from=api-build --chown=node:node /repo/apps/api/dist ./apps/api/dist
COPY --from=api-build --chown=node:node /repo/apps/api/drizzle ./apps/api/drizzle
# Compose commands (`node dist/...`) are relative to the API package.
WORKDIR /app/apps/api
USER node
EXPOSE 4000
CMD ["node", "dist/server.js"]

FROM ${NODE_IMAGE} AS web
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 HOSTNAME=0.0.0.0 PORT=3000
WORKDIR /app
COPY --from=web-build --chown=node:node /repo/apps/web/.next/standalone ./
COPY --from=web-build --chown=node:node /repo/apps/web/.next/static ./apps/web/.next/static
USER node
EXPOSE 3000
CMD ["node", "apps/web/server.js"]
