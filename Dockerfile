FROM node:24.24.0-bookworm-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8 AS base
WORKDIR /app

FROM base AS bundle
COPY package.json package-lock.json LICENSE ./
COPY scripts/package-relay.mjs scripts/
COPY src/main.ts src/
COPY src/relay/ src/relay/
COPY src/shared/database.ts src/shared/team.ts src/shared/
RUN node scripts/package-relay.mjs && cd dist/relay && npm ci --ignore-scripts --omit=dev --no-audit --no-fund

FROM base
ENV SPARK_HOME=/data SPARK_RELAY_HOST=0.0.0.0 SPARK_RELAY_PORT=4311
COPY --from=bundle /app/dist/relay/ ./
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME ["/data"]
EXPOSE 4311
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD node -e 'fetch("http://127.0.0.1:"+process.env.SPARK_RELAY_PORT+"/healthz").then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))'
CMD ["node", "src/main.ts", "relay"]
