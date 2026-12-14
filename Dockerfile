FROM node:22-alpine
WORKDIR /app
RUN mkdir -p /data && chown 568:568 /data
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY app.js portal.js index.html ui.js style.css test.js portal.test.js ./
USER 568:568
VOLUME ["/data"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 CMD ["node","app.js","health"]
CMD ["node","app.js"]
