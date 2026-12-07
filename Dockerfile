FROM --platform=$BUILDPLATFORM node:24-bookworm-slim AS web
WORKDIR /app
RUN npm install -g pnpm@11.25.0
COPY . .
RUN pnpm install --frozen-lockfile && pnpm --filter @voicemate/mobile build

FROM node:24-bookworm-slim AS server
WORKDIR /app
RUN npm install -g pnpm@11.25.0
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/ packages/
COPY apps/server/ apps/server/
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
