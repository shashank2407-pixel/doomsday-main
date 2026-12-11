FROM node:22-bookworm-slim AS builder

WORKDIR /app

COPY package.json ./
COPY backend/package.json backend/package-lock.json ./backend/
COPY frontend/package.json frontend/package-lock.json ./frontend/

RUN npm --prefix backend ci --no-audit --no-fund && \
    npm --prefix frontend ci --no-audit --no-fund

COPY backend/tsconfig.json ./backend/
COPY backend/src ./backend/src
COPY backend/assets ./backend/assets
COPY frontend ./frontend
COPY database ./database

RUN npm --prefix backend run build && \
    npm --prefix frontend run build

FROM node:22-bookworm-slim AS runner

RUN apt-get update && \
    apt-get install -y --no-install-recommends fontconfig fonts-dejavu-core && \
    rm -rf /var/lib/apt/lists/*

WORKDIR /app

ENV NODE_ENV=production \
    PORT=8080 \
    SERVE_FRONTEND=true \
    AUTO_MIGRATE=true \
    UV_THREADPOOL_SIZE=8 \
    UPLOAD_ROOT=/app/uploads

COPY package.json ./
COPY backend/package.json backend/package-lock.json ./backend/

RUN npm --prefix backend ci --omit=dev --no-audit --no-fund

COPY --from=builder /app/backend/dist ./backend/dist
COPY --from=builder /app/backend/assets ./backend/assets
COPY --from=builder /app/frontend/dist ./frontend/dist
COPY --from=builder /app/database ./database
COPY uploads ./uploads

RUN mkdir -p /app/uploads/public /app/uploads/private

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 8080) + '/api/v1/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "backend/dist/index.js"]
