FROM node:22-alpine AS base
WORKDIR /app
RUN mkdir -p /data && chown 568:568 /data
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY src/ ./src/
COPY public/ ./public/
COPY LICENSE ./
COPY licenses/ ./licenses/
RUN ln -s src/app.js /app/app.js

FROM base AS test
COPY tests/ ./tests/
COPY scripts/release.js ./scripts/release.js
USER 568:568
WORKDIR /tmp
CMD ["sh","-ec","node /app/tests/app.test.js && node /app/tests/portal.test.js && node /app/tests/updates.test.js"]

FROM base AS production
ARG VERSION
ARG REVISION
ARG CREATED
ARG REPOSITORY
LABEL org.opencontainers.image.version="$VERSION" org.opencontainers.image.revision="$REVISION" org.opencontainers.image.created="$CREATED"
RUN node -e 'const {VERSION,REVISION,CREATED,REPOSITORY}=process.env; require("node:fs").writeFileSync("build.json",JSON.stringify({version:VERSION||require("./package.json").version,revision:REVISION,created:CREATED,repository:REPOSITORY}))'
USER 568:568
VOLUME ["/data"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 CMD ["node","app.js","health"]
CMD ["node","app.js"]
