FROM node:22-alpine

ENV NODE_ENV=production \
    PORT=3000 \
    MAGICAL_ATHLETE_AUTH_MODULE=file:///app/supabase-auth-adapter.mjs

WORKDIR /app

COPY multiplayer/package.json ./package.json
RUN npm install --omit=dev --ignore-scripts --no-audit --no-fund \
    && npm cache clean --force

COPY --chown=node:node multiplayer/ ./

USER node

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/healthz').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["sh", "-c", "export MAGICAL_ATHLETE_AUTH_MODULE=\"${MAGICAL_ATHLETE_AUTH_MODULE:-file:///app/supabase-auth-adapter.mjs}\"; exec node server.mjs"]
