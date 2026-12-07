FROM node:22-bookworm-slim

RUN apt-get update \
    && apt-get install -y --no-install-recommends git ca-certificates tzdata \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY src/ ./src/
COPY web/ ./web/
RUN chmod -R a+rX /app/src /app/web

ENV NODE_ENV=production TZ=Australia/Melbourne
EXPOSE 50926
USER node
CMD ["node", "web/server.js"]
