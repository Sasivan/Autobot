# Hikidashi Production Cloud Container (Render Free / Railway Free / Google Cloud Run)
# Node 22 + Python 3 + ffmpeg + yt-dlp (no heavy local Chromium — cloud fallback handles JS/anti-bot)
FROM node:22-bookworm-slim

ENV DEBIAN_FRONTEND=noninteractive \
    NODE_ENV=production \
    PORT=3000

RUN apt-get update && apt-get install -y --no-install-recommends \
      python3 \
      python3-pip \
      ffmpeg \
      ca-certificates \
      curl \
    && pip3 install --no-cache-dir --break-system-packages yt-dlp \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json package-lock.json* ./
RUN if [ -f package-lock.json ]; then npm ci --no-audit --no-fund; else npm install --no-audit --no-fund; fi

COPY . .

RUN npm run build && mkdir -p /app/data

EXPOSE 3000

CMD ["npx", "tsx", "server.ts"]
