FROM node:22-bookworm-slim
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN corepack enable && pnpm install --frozen-lockfile
COPY . .
RUN pnpm build && pnpm prune --prod
ENV NODE_ENV=production PORT=3000
EXPOSE 3000
CMD ["node", "--disable-warning=ExperimentalWarning", "dist/server/index.js"]
