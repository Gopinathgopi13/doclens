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

# One-off migration job: needs the Prisma CLI (a dev dependency) and the migrations, then
# enables the runtime roles' logins. Runs as the privileged migration role.
FROM api-build AS migrate
ENV CHECKPOINT_DISABLE=1 PRISMA_HIDE_UPDATE_MESSAGE=1
WORKDIR /repo/apps/api
USER node
CMD ["sh", "-c", "node ../../node_modules/prisma/build/index.js migrate deploy && node dist/db/provision-roles.js"]

FROM build AS web-build
RUN npm run build -w @doclens/web

# Production dependencies of the API workspace only (no dev tooling, no web packages).
FROM base AS api-prod-deps
# npm nests a dependency under a workspace when its version conflicts with the hoisted one
# (e.g. cookie@2 for the API vs cookie@1 for Express), so workspace node_modules ship too.
RUN --mount=type=cache,id=npm-cache,target=/root/.npm \
    npm ci --omit=dev --workspace @doclens/api --ignore-scripts --no-audit --no-fund \
 && mkdir -p apps/api/node_modules packages/contracts/node_modules

FROM ${NODE_IMAGE} AS api
ENV NODE_ENV=production
WORKDIR /app
COPY --from=api-prod-deps --chown=node:node /repo/node_modules ./node_modules
COPY --from=api-prod-deps --chown=node:node /repo/apps/api/node_modules ./apps/api/node_modules
COPY --from=api-prod-deps --chown=node:node /repo/packages/contracts/node_modules ./packages/contracts/node_modules
COPY --from=api-build --chown=node:node /repo/packages/contracts/package.json ./packages/contracts/
COPY --from=api-build --chown=node:node /repo/packages/contracts/dist ./packages/contracts/dist
COPY --from=api-build --chown=node:node /repo/apps/api/package.json ./apps/api/
COPY --from=api-build --chown=node:node /repo/apps/api/dist ./apps/api/dist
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
# Static files (the PDF.js worker copied at build time) are not part of the standalone output.
COPY --from=web-build --chown=node:node /repo/apps/web/public ./apps/web/public
# Socket-level X-Forwarded-For handling (see apps/web/src/server/forwarded-for.ts).
COPY --from=web-build --chown=node:node /repo/apps/web/preload.ts ./apps/web/preload.ts
COPY --from=web-build --chown=node:node /repo/apps/web/src/server/forwarded-for.ts ./apps/web/src/server/forwarded-for.ts
USER node
EXPOSE 3000
CMD ["node", "--import", "./apps/web/preload.ts", "apps/web/server.js"]
