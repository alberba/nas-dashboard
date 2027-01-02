# Same version as `packageManager` in package.json (CI reads it from there).
FROM oven/bun:1.4.2 AS bun

FROM node:26-bookworm-slim AS base
WORKDIR /app
# bun installs and runs the scripts; Node runs the build and the server.
COPY --from=bun /usr/local/bin/bun /usr/local/bin/bun
COPY package.json bun.lock bunfig.toml ./

FROM base AS build
RUN --mount=type=cache,target=/root/.bun/install/cache bun install --frozen-lockfile
COPY . .
ARG NEXT_PUBLIC_APP_DOMAIN=example.com
ENV NEXT_PUBLIC_APP_DOMAIN=$NEXT_PUBLIC_APP_DOMAIN
ENV NEXT_TELEMETRY_DISABLED=1
# Only commits that passed `typecheck` are deployed.
RUN HUB_SKIP_BUILD_TYPES=1 BETTER_AUTH_SECRET=build-placeholder-never-used-at-runtime-32 bun run build && rm -rf .next/cache

# Only changes with the lockfile, so a deployment reuses its layer. The musl
# binaries never run on this Debian image.
FROM base
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1
RUN --mount=type=cache,target=/root/.bun/install/cache \
  bun install --frozen-lockfile --production \
  && rm -rf node_modules/.bun/*musl*
COPY . .
COPY --from=build --chown=node:node /app/.next ./.next
USER node
EXPOSE 3000
CMD ["bun", "run", "start", "--hostname", "0.0.0.0"]
