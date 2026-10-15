# syntax=docker/dockerfile:1
ARG BASE_IMAGE
FROM ${BASE_IMAGE}
USER root
RUN rm -rf /app/client/dist
COPY --chown=node:node --from=frontend_bundle / /app/client/dist/
COPY --chown=node:node image-probe.cjs /app/voice-output-probe.cjs
USER node
