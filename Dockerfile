# SPDX-License-Identifier: MIT
FROM node:26-alpine AS base
# Knocknock runtime shared by the test and production stages.
WORKDIR /app
RUN mkdir -p /data && chown 568:568 /data
COPY package.json package-lock.json ./
# Run only locked production dependencies. The tests use Node built-ins and runtime packages.
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY src/ ./src/
COPY public/ ./public/
COPY firmware/dist/ ./firmware/dist/
COPY LICENSE ./
COPY licenses/ ./licenses/
RUN ln -s src/app.js /app/app.js

# The test stage exercises the same sources as production without shipping fixtures.
FROM base AS test
COPY tests/ ./tests/
COPY scripts/release.js ./scripts/release.js
USER 568:568
WORKDIR /tmp
CMD ["sh","-ec","node /app/tests/app.test.js && node /app/tests/portal.test.js && node /app/tests/updates.test.js && node /app/tests/firmware.test.mjs"]

# Build metadata lets the admin portal compare this image with registry annotations.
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
