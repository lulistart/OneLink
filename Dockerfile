# 生产镜像：Node 22 + 全部依赖（含 tsx，用于 worker 与运维脚本）
FROM node:22-alpine AS build
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build

FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1
RUN apk add --no-cache postgresql17-client \
    && addgroup -S onelink \
    && adduser -S onelink -G onelink
COPY --from=build --chown=onelink:onelink /app /app
RUN mkdir -p /app/backups && chown onelink:onelink /app/backups
USER onelink
EXPOSE 3108
CMD ["npm", "start"]
