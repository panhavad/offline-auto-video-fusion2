# syntax=docker/dockerfile:1

# Every stage starts from the same Node base image. The application image itself is always built
# locally from this file (docker compose uses pull_policy: build), so it is never looked up on
# Docker Hub and can never fail with a missing-image error.
ARG NODE_IMAGE=node:22-alpine

# ---------------------------------------------------------------------------
# deps - install node modules once so they can be reused by dev, build and test.
# ---------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci

# ---------------------------------------------------------------------------
# dev - Vite dev server with hot reload and the real API (sources are bind-mounted by compose).
# ---------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS dev
WORKDIR /app
ENV NODE_ENV=development DEV_PORT=80
COPY --from=deps /app/node_modules ./node_modules
COPY . .
EXPOSE 80
CMD ["npm", "run", "dev", "--", "--host", "0.0.0.0"]

# ---------------------------------------------------------------------------
# build - produce dist/ (landing, sign-in and app pages + the offline service worker).
# ---------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS build
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN npm run build

# ---------------------------------------------------------------------------
# test - type check, functional tests, security tests and a dependency audit.
# The runtime stage copies the report from here, so an image is only produced when every test
# passed: security testing always happens before deployment.
# ---------------------------------------------------------------------------
FROM build AS test
RUN npm test

# ---------------------------------------------------------------------------
# runtime - the Node server (no npm dependencies) serving dist/ and the auth API on port 80.
# ---------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS runtime
ENV NODE_ENV=production PORT=80 DATA_DIR=/data DIST_DIR=/app/dist
WORKDIR /app
COPY --chown=node:node package.json ./
COPY --chown=node:node server ./server
COPY --from=build --chown=node:node /app/dist ./dist
COPY --from=test --chown=node:node /app/test-reports ./test-reports
# Files under public/ keep the permissions they had in the build context; a checkout made with a
# restrictive umask would otherwise be unreadable for the unprivileged server user.
RUN mkdir -p /data && chown node:node /data && chmod -R a=rX,u+w /app/dist
USER node
VOLUME ["/data"]
EXPOSE 80
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
	CMD wget -q -O /dev/null "http://127.0.0.1:${PORT}/api/health" || exit 1
CMD ["node", "server/index.mjs"]
