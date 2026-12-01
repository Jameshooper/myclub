ARG BUILD_FROM=ghcr.io/home-assistant/base:latest
FROM $BUILD_FROM
RUN apk add --no-cache nodejs npm
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY server.mjs sync.mjs run.sh ./
RUN chmod +x run.sh
CMD ["/app/run.sh"]
