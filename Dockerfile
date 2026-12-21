FROM node:22-bookworm-slim
# git: some WhatsApp library deps are fetched from git
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates tini ffmpeg && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY tsconfig.json ./
COPY src ./src
COPY scripts ./scripts
ENV NODE_ENV=production DATA_DIR=/data CONTEXT_DIR=/data/context HISTORY_SYNC=false
VOLUME /data
USER node
ENTRYPOINT ["tini", "--"]
CMD ["npx", "tsx", "src/index.ts"]
