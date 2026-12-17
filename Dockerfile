# Stage 1: Build TypeScript
FROM node:22-slim AS builder
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY tsconfig.json ./
COPY src ./src
RUN npm run build

# Stage 2: Minimal production runtime
FROM node:22-slim AS runtime
WORKDIR /app

ENV NODE_ENV=production \
    WIKIATLAS_TRANSPORT=http \
    WIKIATLAS_HOST=0.0.0.0 \
    WIKIATLAS_PORT=3000 \
    WIKIATLAS_MCP_PATH=/mcp

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY --from=builder /app/dist ./dist
COPY LICENSE README.md ./

USER node
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.WIKIATLAS_PORT || '3000') + '/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

ENTRYPOINT ["node", "dist/index.js"]
