# Build from this repository root: docker build --platform linux/amd64 -t demonstra .
FROM node:24-bookworm-slim AS node

FROM mcr.microsoft.com/playwright:v1.55.1-noble AS base
RUN apt-get update && apt-get install -y --no-install-recommends python3 python3-venv iptables procps && rm -rf /var/lib/apt/lists/*
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/lib/node_modules /usr/local/lib/node_modules
RUN ln -sf /usr/local/lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm && node --version && npm --version
COPY requirements.txt /tmp/requirements.txt
RUN python3 -m venv /opt/venv && /opt/venv/bin/pip install --no-cache-dir -r /tmp/requirements.txt && rm /tmp/requirements.txt
WORKDIR /app
COPY package.json package-lock.json ./

FROM base AS build
RUN npm ci --ignore-scripts=false
COPY web ./web
COPY src/contract.ts ./src/contract.ts
RUN npm run build

FROM base AS app
RUN npm ci --omit=dev && npm cache clean --force
COPY src ./src
COPY scripts ./scripts
COPY demo-pack ./demo-pack
COPY --chmod=0755 deploy/entrypoint.sh ./deploy/entrypoint.sh
COPY --from=build /app/web/dist ./web/dist
RUN mkdir -p /data && chown pwuser:pwuser /data && chmod 700 /data
ENV DEMO_PYTHON=/opt/venv/bin/python DEMO_DATA_DIR=/data HOME=/tmp/home PYTHONDONTWRITEBYTECODE=1
ENTRYPOINT ["/app/deploy/entrypoint.sh"]
CMD ["node", "--disable-warning=ExperimentalWarning", "src/main.ts"]

# Test image: same application plus the tests. Never deployed.
FROM app AS test
RUN npm ci
COPY test ./test
COPY tsconfig.json ./
COPY web ./web-src
RUN mkdir -p web && cp -r web-src/src web/src && rm -rf web-src

FROM app AS runtime
# Listening beyond loopback fails closed unless a password and public origin are provided.
ENV DEMO_HOST=0.0.0.0 DEMO_PORT=8787 NODE_ENV=production
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 CMD node -e "fetch('http://127.0.0.1:8787/api/v1/health').then(r=>r.json()).then(b=>process.exit(b.ok?0:1),()=>process.exit(1))"
