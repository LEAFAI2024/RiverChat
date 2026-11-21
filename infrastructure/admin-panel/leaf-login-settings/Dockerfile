ARG ADMIN_BASE_IMAGE=riverchat-admin:baseline-2657f2261d9d
FROM ${ADMIN_BASE_IMAGE}
COPY apply-projects-schema.mjs apply-login-settings.mjs /opt/leaf-admin/
COPY leafLoginSettings.ts /app/src/server/leafLoginSettings.ts
COPY index.html page.js style.css navigation.js /app/leaf-login-settings/
RUN bun /opt/leaf-admin/apply-projects-schema.mjs /app \
    && bun /opt/leaf-admin/apply-login-settings.mjs /app
