# MediQ Online — the internet-facing patient tracking site (API + the tracking page).
#
# Build from the repository root (it needs ../frontend to build the page):
#   docker build -f online/Dockerfile -t mediq-online .
# Run (secrets come from the environment, never from the image):
#   docker run -d --name mediq-online -p 3100:3100 --env-file online/.env --restart unless-stopped mediq-online
# See online/docker-compose.example.yml and the README section "หน้าติดตามคิวออนไลน์".

# ---- 1) build the tracking page (assets at the site root, ready to be served by this container)
FROM node:22-alpine AS web
WORKDIR /app/frontend
COPY frontend/package*.json ./
RUN npm ci
COPY frontend/ ./
RUN npm run build:standalone -- track

# ---- 2) the server
FROM node:22-alpine
ENV NODE_ENV=production \
    PORT=3100 \
    ONLINE_PUBLIC_DIST=/app/track
WORKDIR /app/online
COPY online/package*.json ./
RUN npm ci --omit=dev
COPY online/ ./
COPY --from=web /app/frontend/dist-standalone/track /app/track
# the node image ships an unprivileged "node" user: nothing here needs root
USER node
EXPOSE 3100
# unhealthy when the database cannot be reached (the endpoint pings it)
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3100/api/health >/dev/null || exit 1
CMD ["node", "src/index.js"]
