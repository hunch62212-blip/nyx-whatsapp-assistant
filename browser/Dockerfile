# Pinned to amd64: the Chrome .deb below is amd64-only, and on Apple Silicon an
# unpinned FROM can resolve to an arm64 base, which makes every Chrome dependency
# "not installable". Rosetta/emulation runs it; on a Linux server it is a no-op.
FROM --platform=linux/amd64 node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends wget gnupg ca-certificates fonts-liberation xvfb x11vnc novnc websockify tini \
 && wget -q -O /tmp/chrome.deb https://dl.google.com/linux/direct/google-chrome-stable_current_amd64.deb \
 && apt-get install -y --no-install-recommends /tmp/chrome.deb && rm -f /tmp/chrome.deb && rm -rf /var/lib/apt/lists/*
WORKDIR /app
RUN npm init -y >/dev/null && npm i playwright-core@1.49.1 >/dev/null
COPY server.mjs start.sh ./
COPY lib ./lib
COPY sites ./sites
RUN chmod 755 start.sh && chmod 644 server.mjs && chmod -R a+rX lib sites \
 && mkdir -p /profile /tmp/.X11-unix && chown node /profile \
 && chmod 1777 /tmp/.X11-unix && chown -R node:node /app
USER node
ENTRYPOINT ["tini", "--"]
CMD ["./start.sh"]
