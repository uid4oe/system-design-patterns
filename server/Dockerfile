FROM node:22-slim AS build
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
COPY tsconfig.base.json tsconfig.json ./
COPY packages/ packages/
COPY patterns/ patterns/
COPY server/ server/
RUN npm run build:server \
  && mkdir -p /runtime/packages /runtime/patterns /runtime/server \
  && for dir in packages/*; do \
       mkdir -p "/runtime/$dir" \
       && cp "$dir/package.json" "/runtime/$dir/" \
       && cp -r "$dir/dist" "/runtime/$dir/dist"; \
     done \
  && cp server/package.json /runtime/server/ \
  && cp -r server/dist /runtime/server/dist \
  && for dir in patterns/*; do \
       mkdir -p "/runtime/$dir" \
       && cp "$dir/package.json" "/runtime/$dir/" \
       && cp -r "$dir/dist" "/runtime/$dir/dist" \
       && if [ -d "$dir/src/eval" ]; then \
            mkdir -p "/runtime/$dir/src/eval" \
            && find "$dir/src/eval" -maxdepth 1 -name '*.json' -exec cp {} "/runtime/$dir/src/eval/" \; ; \
          fi; \
     done

FROM node:22-slim AS prod-deps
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
RUN npm ci --omit=dev --ignore-scripts --workspace=server --include-workspace-root=false \
  && rm -rf node_modules/@system-design-patterns/frontend

FROM node:22-slim
ENV NODE_ENV=production
RUN groupadd --system app && useradd --system --gid app app
WORKDIR /app
COPY --from=prod-deps --chown=app:app /app/package.json /app/package-lock.json ./
COPY --from=prod-deps --chown=app:app /app/node_modules ./node_modules
COPY --from=build --chown=app:app /runtime/packages ./packages
COPY --from=build --chown=app:app /runtime/patterns ./patterns
COPY --from=build --chown=app:app /runtime/server ./server
USER app
EXPOSE 3001
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.SERVER_PORT || 3001) + '/api/health').then(r => { if (!r.ok) process.exit(1) }).catch(() => process.exit(1))"
CMD ["node", "server/dist/index.js"]
