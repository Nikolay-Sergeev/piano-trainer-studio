FROM node:24-bookworm-slim@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund
COPY assets ./assets
COPY js ./js
COPY server ./server
COPY docs ./docs
COPY README.html README.md index.html style.css site.webmanifest version.json quick-start.html service-worker.js LICENSE ./
USER node
ENV NODE_ENV=production PIANO_DATA_DIR=/data
CMD ["node", "server/index.mjs"]
