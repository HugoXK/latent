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
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /app/package.json /app/pnpm-lock.yaml /app/pnpm-workspace.yaml ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/packages ./packages
COPY --from=build /app/apps ./apps
COPY --from=build /app/data ./data
USER node
CMD ["node", "--experimental-sqlite", "-e", "import('@latent/store').then((m) => { new m.Store(':memory:').close(); console.log('latent runtime ok'); })"]
