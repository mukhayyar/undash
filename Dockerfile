FROM node:24-alpine
WORKDIR /app
COPY package.json package-lock.json ./
# --ignore-scripts: the only install script is an optional native speed-up (bufferutil) that has no
# prebuilt binary for Alpine; the WebSocket library works without it.
RUN npm ci --omit=dev --no-audit --no-fund --ignore-scripts
COPY serve.mjs ./
COPY lib ./lib
COPY net ./net
COPY web ./web
ENV HOST=0.0.0.0 PORT=8080 NODE_ENV=production
EXPOSE 8080
USER node
CMD ["node", "serve.mjs"]
