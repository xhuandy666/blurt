FROM --platform=$BUILDPLATFORM node:24-bookworm-slim AS web
WORKDIR /app
RUN npm install -g pnpm@11.25.0
COPY . .
RUN pnpm install --frozen-lockfile && pnpm --filter @voicemate/mobile build
RUN pnpm exec turbo prune @voicemate/server --out-dir=/server-workspace

FROM node:24-bookworm-slim AS server
WORKDIR /app
RUN npm install -g pnpm@11.25.0
COPY --from=web /server-workspace/ ./
RUN pnpm install --prod --frozen-lockfile

FROM node:24-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=8787
COPY --from=server /app /app
COPY --from=web /app/apps/mobile/dist apps/mobile/dist
RUN mkdir data && chown node:node data
USER node
EXPOSE 8787
CMD ["node", "--import", "tsx", "apps/server/src/index.ts"]
