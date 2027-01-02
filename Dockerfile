# Same version as `packageManager` in package.json (CI reads it from there).
FROM oven/bun:1.5.0 AS bun

FROM node:26-bookworm-slim AS build
WORKDIR /app
# bun installs and runs the scripts; Node runs the build and the server.
COPY --from=bun /usr/local/bin/bun /usr/local/bin/bun
COPY package.json bun.lock bunfig.toml ./
RUN bun install --frozen-lockfile
COPY . .
ARG NEXT_PUBLIC_APP_DOMAIN=example.com
ENV NEXT_PUBLIC_APP_DOMAIN=$NEXT_PUBLIC_APP_DOMAIN
ENV NEXT_TELEMETRY_DISABLED=1
RUN BETTER_AUTH_SECRET=build-placeholder-never-used-at-runtime-32 bun run build

FROM node:26-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1
COPY --from=bun /usr/local/bin/bun /usr/local/bin/bun
COPY --from=build --chown=node:node /app .
USER node
EXPOSE 3000
CMD ["bun", "run", "start", "--hostname", "0.0.0.0"]
