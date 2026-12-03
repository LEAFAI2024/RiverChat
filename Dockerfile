# v0.8.8

FROM golang:1.24.0-alpine AS openim-agent-receiver-build
RUN apk add --no-cache build-base
WORKDIR /src
COPY packages/api/scripts/openim-agent-receiver/go.mod packages/api/scripts/openim-agent-receiver/go.sum ./
RUN go mod download
COPY packages/api/scripts/openim-agent-receiver/ ./
RUN go run ./sdklogpatch "$(go env GOMODCACHE)/github.com/openimsdk/openim-sdk-core/v3@v3.8.3-patch.15" /tmp/openim-sdk-log-overlay
RUN sdkdir="$(go env GOMODCACHE)/github.com/openimsdk/openim-sdk-core/v3@v3.8.3-patch.15/internal/conversation_msg" && \
    chmod u+w "$sdkdir/api.go" "$sdkdir/conversion.go" && \
    cp /tmp/openim-sdk-log-overlay/api.go "$sdkdir/api.go" && \
    cp /tmp/openim-sdk-log-overlay/conversion.go "$sdkdir/conversion.go"
RUN CGO_ENABLED=1 go build -trimpath -tags sqlite_omit_load_extension -o /out/openim-agent-receiver .

# Base node image
FROM node:24.16.0-alpine AS runtime-base

RUN apk upgrade --no-cache
RUN apk add --no-cache jemalloc
RUN apk add --no-cache python3 py3-pip uv

# Set environment variable to use jemalloc
ENV LD_PRELOAD=/usr/lib/libjemalloc.so.2
# Disable dependency installation analytics before any npm lifecycle scripts run.
ENV SCARF_ANALYTICS=false

# Add `uv` for extended MCP support
COPY --from=ghcr.io/astral-sh/uv:0.9.5-python3.12-alpine /usr/local/bin/uv /usr/local/bin/uvx /bin/
RUN uv --version

FROM runtime-base AS build

# Set configurable max-old-space-size with default
ARG NODE_MAX_OLD_SPACE_SIZE=4096
ARG NPM_CI_TIMEOUT_SECONDS=1500
ARG NPM_CI_ATTEMPTS=2

RUN mkdir -p /app && chown node:node /app
WORKDIR /app

USER node

COPY --chown=node:node package.json package-lock.json ./
COPY --chown=node:node api/package.json ./api/package.json
COPY --chown=node:node client/package.json ./client/package.json
COPY --chown=node:node packages/data-provider/package.json ./packages/data-provider/package.json
COPY --chown=node:node packages/data-schemas/package.json ./packages/data-schemas/package.json
COPY --chown=node:node packages/api/package.json ./packages/api/package.json
COPY --chown=node:node packages/client/package.json ./packages/client/package.json
COPY --chown=node:node vendor/voice ./vendor/voice
COPY --chown=node:node packages/chat/package.json ./packages/chat/package.json

RUN \
    # Allow mounting of these files, which have no default
    touch .env ; \
    # Create directories for the volumes to inherit the correct permissions
    mkdir -p /app/client/public/images /app/logs /app/uploads /app/skill /app/data ; \
    chmod 1777 /app/data ; \
    npm config set fetch-retry-maxtimeout 600000 ; \
    npm config set fetch-retries 5 ; \
    npm config set fetch-retry-mintimeout 15000 ; \
    attempt=1 ; \
    until timeout "$NPM_CI_TIMEOUT_SECONDS" npm ci --no-audit ; do \
        status=$? ; \
        if [ "$attempt" -ge "$NPM_CI_ATTEMPTS" ]; then \
            exit "$status" ; \
        fi ; \
        echo "npm ci --no-audit failed with exit code $status; retrying attempt $((attempt + 1))/$NPM_CI_ATTEMPTS" ; \
        attempt=$((attempt + 1)) ; \
        npm cache clean --force || true ; \
        sleep 10 ; \
    done

COPY --chown=node:node . .

USER root
RUN chown node:node /app/api /app/client /app/packages \
    /app/packages/api /app/packages/client \
    /app/packages/data-provider /app/packages/data-schemas && \
    chmod u+w /app/api /app/client /app/packages \
    /app/packages/api /app/packages/client \
    /app/packages/data-provider /app/packages/data-schemas
USER node

ARG VITE_MCP_SANDBOX_URL=
ARG VITE_LEAF_ENGLISH_ONLY=false
ENV VITE_LEAF_ENGLISH_ONLY=${VITE_LEAF_ENGLISH_ONLY}

RUN set -eu; \
    # React client build with configurable memory
    NODE_OPTIONS="--max-old-space-size=${NODE_MAX_OLD_SPACE_SIZE}" npm run frontend

RUN npm prune --production --no-audit --no-fund

FROM runtime-base AS runtime
WORKDIR /app
COPY --from=build --chown=node:node /app /app
ARG VITE_LEAF_ENGLISH_ONLY=false
ENV VITE_LEAF_ENGLISH_ONLY=${VITE_LEAF_ENGLISH_ONLY}

# Preserve the original LEAF deployment's explicit empty-plugin policy.
USER root
RUN mkdir -p /opt/riverchat/plugins-empty && chown node:node /opt/riverchat/plugins-empty
USER node
ENV DEPLOYMENT_PLUGINS_DIR=/opt/riverchat/plugins-empty
ENV DEPLOYMENT_PLUGIN_DATA_DIR=/app/data/plugins-empty

# Optional build metadata surfaced in Settings -> About for support triage.
# Declared here (after the heavy install/build steps) so that commit/date
# changing on every CI run does not bust the cache for dependency install
# and frontend build layers. When unset, the backend falls back to local
# git resolution (if .git is present), and finally to empty values.
ARG BUILD_COMMIT=
ARG BUILD_BRANCH=
ARG BUILD_DATE=
ARG BUILD_SHUTDOWN_SOURCE_SHA256=
ENV BUILD_COMMIT=${BUILD_COMMIT}
ENV BUILD_BRANCH=${BUILD_BRANCH}
ENV BUILD_DATE=${BUILD_DATE}
LABEL org.opencontainers.image.revision=${BUILD_COMMIT} \
      org.opencontainers.image.ref.name=${BUILD_BRANCH} \
      org.opencontainers.image.created=${BUILD_DATE} \
      org.leaf.runtime.cooperative-shutdown=v1 \
      org.leaf.runtime.shutdown-git-blob-sha256=${BUILD_SHUTDOWN_SOURCE_SHA256}

COPY --from=openim-agent-receiver-build /out/openim-agent-receiver /usr/local/bin/openim-agent-receiver

# Node API setup
EXPOSE 33080
ENV HOST=0.0.0.0
CMD ["npm", "run", "backend"]

# Optional: for client with nginx routing
# FROM nginx:stable-alpine AS nginx-client
# WORKDIR /usr/share/nginx/html
# COPY --from=node /app/client/dist /usr/share/nginx/html
# COPY client/nginx.conf /etc/nginx/conf.d/default.conf
# ENTRYPOINT ["nginx", "-g", "daemon off;"]
