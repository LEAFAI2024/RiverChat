FROM node:22-bookworm-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    CODEX_MCP_PORT=3210 \
    CODEX_MCP_DATA_DIR=/var/lib/codex-mcp \
    PATH=/opt/codex-python/bin:$PATH

RUN apt-get update \
    && apt-get install -y --no-install-recommends python3 python3-venv ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && python3 -m venv /opt/codex-python

WORKDIR /srv/codex-mcp
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY requirements.txt ./
RUN /opt/codex-python/bin/pip install --no-cache-dir -r requirements.txt
COPY --chown=node:node execution.mjs server.mjs ./

RUN mkdir -p /var/lib/codex-mcp && chown node:node /var/lib/codex-mcp
USER node
EXPOSE 3210
CMD ["node", "server.mjs"]
