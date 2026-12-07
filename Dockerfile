# syntax=docker/dockerfile:1
#
# #204 AC4: build the workspace once, then run from the compiled output as a
# non-root user. `pnpm build` already produces `dist/` + declarations and copies
# the canonical schemas next to the compiled loader, so the runtime stage needs
# no `tsx` and no TypeScript.
FROM node:22-slim AS build
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json tsconfig.build.json ./
COPY packages ./packages
COPY apps ./apps
COPY scripts ./scripts
COPY data ./data
RUN pnpm install --frozen-lockfile
RUN pnpm build

FROM node:22-slim AS runtime
ENV NODE_ENV=production \
    LATENT_HOST=0.0.0.0 \
    LATENT_PORT=4310 \
    LATENT_DB_PATH=/data/latent.sqlite \
    LATENT_LOG_LEVEL=info
WORKDIR /app
COPY --from=build /app/package.json /app/pnpm-lock.yaml /app/pnpm-workspace.yaml ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/packages ./packages
COPY --from=build /app/apps ./apps
COPY --from=build /app/data ./data
RUN mkdir -p /data && chown node:node /data
USER node
EXPOSE 4310
VOLUME ["/data"]
# The console and the API share one origin. `LATENT_AUTH_TOKEN` and
# `LATENT_ALLOWED_HOSTS` are required for a non-loopback bind; the process
# refuses to start without them (`publicExposureProblem`).
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.LATENT_PORT||4310)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "--experimental-sqlite", "apps/server/dist/index.js"]
