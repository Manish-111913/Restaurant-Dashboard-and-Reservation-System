# syntax=docker/dockerfile:1
# Multi-stage build: one image runs migrations, the seed and the app (API + built web UI, same origin).

# ---------- Build ----------
FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
RUN npm ci --no-audit --no-fund
COPY packages/shared packages/shared
COPY apps/api apps/api
COPY apps/web apps/web
RUN npm run build

# ---------- Runtime ----------
FROM node:24-bookworm-slim AS runtime
ENV NODE_ENV=production \
    PORT=8080 \
    WEB_DIST_DIR=/app/apps/web/dist \
    MIGRATIONS_DIR=/app/db/migrations
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
# Production dependencies of the API and shared package only (the web app ships as static files).
RUN npm ci --omit=dev --no-audit --no-fund -w @rr/api -w @rr/shared && npm cache clean --force
COPY --from=build /app/packages/shared/dist packages/shared/dist
COPY --from=build /app/apps/api/dist apps/api/dist
COPY --from=build /app/apps/web/dist apps/web/dist
COPY db/migrations db/migrations
USER node
EXPOSE 8080
CMD ["sh", "-c", "node apps/api/dist/scripts/migrate.js && exec node apps/api/dist/server.js"]
