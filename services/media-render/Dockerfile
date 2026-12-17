FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends chromium ffmpeg fonts-inter fonts-liberation ca-certificates libgbm1 libnss3 libatk-bridge2.0-0 libcups2 libxkbcommon0 libxcomposite1 libxdamage1 libxrandr2 libasound2 && rm -rf /var/lib/apt/lists/*
ENV BROWSER_EXECUTABLE=/usr/bin/chromium REMOTION_CHROME_FLAGS="--no-sandbox --disable-dev-shm-usage"
WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund
COPY . .
RUN NODE_OPTIONS=--max-old-space-size=3000 node prebundle.mjs
EXPOSE 3000
CMD ["node", "server.mjs"]
