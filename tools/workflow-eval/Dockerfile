# Dedicated evaluation client image. Build from this directory, without auth files.
ARG NODE_IMAGE=node:22-bookworm-slim
FROM ${NODE_IMAGE} AS codex
ARG CODEX_VERSION=0.179.0
RUN apt-get update && apt-get install -y --no-install-recommends \
    bash bubblewrap ca-certificates chromium curl dbus git libsecret-1-0 \
    && rm -rf /var/lib/apt/lists/*
RUN npm install -g "@openai/codex@${CODEX_VERSION}" \
    && npm cache clean --force
# The outer disposable Docker boundary denies nested namespace creation.
RUN printf '#!/bin/sh\nexec /usr/bin/chromium --no-sandbox "$@"\n' > /usr/local/bin/qs-eval-chromium \
    && chmod 755 /usr/local/bin/qs-eval-chromium && codex --version

FROM codex AS all-clients
ARG CLAUDE_VERSION=2.1.337
RUN npm install -g "@anthropic-ai/claude-code@${CLAUDE_VERSION}" && npm cache clean --force
RUN curl -fsSL https://antigravity.google/cli/install.sh -o /tmp/install-antigravity.sh \
    && bash /tmp/install-antigravity.sh \
    && if [ -x /root/.local/bin/agy ]; then install -m 755 /root/.local/bin/agy /usr/local/bin/agy; else install -m 755 /root/.gemini/bin/agy /usr/local/bin/agy; fi \
    && rm -f /tmp/install-antigravity.sh
RUN codex --version && claude --version && agy --version && chromium --version
