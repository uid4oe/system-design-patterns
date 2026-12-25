FROM --platform=$BUILDPLATFORM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/core/package.json packages/core/
COPY patterns/bulkhead/package.json patterns/bulkhead/
COPY patterns/circuit-breaker/package.json patterns/circuit-breaker/
COPY patterns/cqrs/package.json patterns/cqrs/
COPY patterns/load-balancer/package.json patterns/load-balancer/
COPY patterns/pub-sub/package.json patterns/pub-sub/
COPY patterns/rate-limiter/package.json patterns/rate-limiter/
COPY patterns/saga/package.json patterns/saga/
COPY server/package.json server/
COPY frontend/package.json frontend/
RUN npm ci --ignore-scripts
COPY tsconfig.base.json ./
COPY packages/ packages/
COPY patterns/ patterns/
COPY frontend/ frontend/
RUN npm run build --workspace=frontend

FROM nginx:1.27-alpine
COPY --from=build /app/frontend/dist /usr/share/nginx/html
COPY frontend/nginx.conf /etc/nginx/conf.d/default.conf
EXPOSE 80
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1/ >/dev/null || exit 1
CMD ["nginx", "-g", "daemon off;"]
