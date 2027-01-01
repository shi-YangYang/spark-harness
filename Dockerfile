FROM node:24.24.0-bookworm-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8 AS base
WORKDIR /app

FROM base AS bundle
COPY package.json package-lock.json ./
# Build only the independent panel. Keep the root dependency lock, not the workbench dependency tree.
RUN node -e "const p = require('./package.json'), d = p.devDependencies; \
  p.dependencies = { react: p.dependencies.react, 'react-dom': d['react-dom'], \
  '@radix-ui/react-alert-dialog': d['@radix-ui/react-alert-dialog'], esbuild: d.esbuild }; \
  delete p.devDependencies; require('fs').writeFileSync('package.json', JSON.stringify(p))" \
  && npm ci --ignore-scripts --no-audit --no-fund
COPY package.json LICENSE ./
COPY scripts/package-relay.mjs scripts/build-admin.mjs scripts/
COPY src/main.ts src/
COPY src/relay/ src/relay/
COPY src/shared/android-version.ts src/shared/database.ts src/shared/desktop-release.ts src/shared/environment.ts src/shared/notifications.ts src/shared/relay-http.ts \
     src/shared/mobile-wire.ts src/shared/model-endpoint.ts src/shared/release.ts src/shared/release-bundle.ts src/shared/team.ts src/shared/upload.ts src/shared/
COPY web/public/spark.svg web/public/
COPY web/src/service-message.ts web/src/
COPY web/src/admin/ web/src/admin/
RUN node scripts/package-relay.mjs && cd dist/relay && npm ci --ignore-scripts --omit=dev --no-audit --no-fund

FROM base
ENV SPARK_HOME=/data SPARK_RELAY_HOST=0.0.0.0 SPARK_RELAY_PORT=6667
COPY --from=bundle /app/dist/relay/ ./
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME ["/data"]
EXPOSE 6667
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD node -e 'require("node:http").get("http://127.0.0.1:"+process.env.SPARK_RELAY_PORT+"/healthz",r=>process.exit(r.statusCode===200?0:1)).on("error",()=>process.exit(1))'
CMD ["node", "src/main.ts", "relay"]
