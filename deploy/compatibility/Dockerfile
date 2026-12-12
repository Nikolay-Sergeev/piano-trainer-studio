FROM node:24-bookworm-slim@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f
WORKDIR /app
COPY assets ./assets
COPY js ./js
COPY index.html style.css site.webmanifest version.json quick-start.html LICENSE ./
COPY local-web-server.js desktop-audiveris.js ./
COPY deploy/compatibility/probe.* /compatibility/
ENV PIANO_TRAINER_APP_HOST=0.0.0.0 PIANO_TRAINER_APP_PORT=8080
USER node
CMD ["node", "/compatibility/probe.cjs"]
