ARG RUNTIME_IMAGE
FROM ${RUNTIME_IMAGE}
COPY packages/api/dist /app/node_modules/@librechat/api/dist
EXPOSE 33190
CMD ["node", "/app/node_modules/@librechat/api/dist/leaf/login/authority-server.cjs"]
