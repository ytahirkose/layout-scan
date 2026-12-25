FROM node:24-slim

RUN apt-get update && apt-get install -y --no-install-recommends \
  chromium \
  ca-certificates \
  && rm -rf /var/lib/apt/lists/*

ENV LAYOUT_SCAN_BROWSER_PATH=/usr/bin/chromium \
  NODE_ENV=production

WORKDIR /app

COPY package.json package-lock.json ./
# NODE_ENV=production would skip the build tools; they are pruned again below.
RUN npm ci --include=dev --ignore-scripts

COPY src ./src
COPY scripts ./scripts
COPY tsconfig.json tsconfig.build.json tsdown.config.ts ./
RUN npm run build && npm prune --omit=dev

USER node

CMD ["node", "dist/cli.cjs", "mcp"]
