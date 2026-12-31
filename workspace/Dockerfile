FROM node:24-slim AS build

WORKDIR /src
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0 HUSKY=0
RUN corepack enable

COPY . .
RUN pnpm install --frozen-lockfile \
    && pnpm workspace:build \
    && pnpm --filter @workspace/server deploy --prod --legacy /out

FROM node:24-slim AS runtime

ENV NODE_ENV=production HOST=0.0.0.0 PORT=3101 DATA_DIR=/data STATIC_DIR=/app/public
WORKDIR /app
COPY --from=build /out ./
COPY --from=build /src/workspace/app/dist ./public
RUN mkdir /data && chown node:node /data

USER node
VOLUME /data
EXPOSE 3101
HEALTHCHECK CMD node -e "fetch('http://127.0.0.1:3101/healthz').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"
CMD ["node", "--disable-warning=ExperimentalWarning", "src/index.ts"]

# Fly.io mounts volumes owned by root: hand it over, then drop all privileges
FROM runtime AS fly
USER root
ENTRYPOINT ["sh", "-c", "chown node:node /data && exec setpriv --reuid=node --regid=node --init-groups --no-new-privs \"$@\"", "--"]
CMD ["node", "--disable-warning=ExperimentalWarning", "src/index.ts"]

# what a plain `docker build` makes
FROM runtime
