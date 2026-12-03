# gov-contracts on c0mpute Apps. State (solicitations, documents, drafts, the
# intervention queue, CoinPay accounts) is one SQLite file in /data, which
# c0mpute snapshots and restores. No HEALTHCHECK: the c0mpute worker probes
# /health itself, and a Docker HEALTHCHECK fights its snapshot pause.
FROM node:24-alpine
WORKDIR /app
COPY package.json pnpm-lock.yaml ./
RUN corepack enable && pnpm install --prod --frozen-lockfile && pnpm store prune
COPY --chown=node:node src ./src
COPY --chown=node:node bin ./bin
COPY --chown=node:node assets ./assets
RUN chmod -R a+rX /app && install -d -o node -g node -m 750 /data
ENV NODE_ENV=production PORT=8080 HOST=0.0.0.0 DB_PATH=/data/gov-contracts.db NODE_NO_WARNINGS=1
USER node
EXPOSE 8080
CMD ["node", "src/server.js"]
