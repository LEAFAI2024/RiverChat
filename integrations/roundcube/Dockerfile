FROM roundcube/roundcubemail:1.7.5-apache@sha256:c02e3741d79751648ee687413fb5bd52224cfc338bb708dbcfc80f62c9872481

COPY session-persistence/apply-session-policy.php /tmp/apply-session-policy.php
RUN php /tmp/apply-session-policy.php /usr/src/roundcubemail \
  && rm /tmp/apply-session-policy.php
COPY session-persistence/riverchat-session.php /var/roundcube/config/riverchat-session.php
COPY riverchat_session /var/www/html/plugins/riverchat_session
COPY riverchat_filex_attachment /var/www/html/plugins/riverchat_filex_attachment
COPY riverchat_signin/riverchat_signin.php /var/www/html/plugins/riverchat_signin/riverchat_signin.php
COPY riverchat_draft/riverchat_draft.php /var/www/html/plugins/riverchat_draft/riverchat_draft.php
COPY riverchat_send/riverchat_send.php /var/www/html/plugins/riverchat_send/riverchat_send.php
COPY --chmod=755 callback/trust.sh /entrypoint-tasks/post-setup/zy-leaf-email-callback-ca
COPY riverchat_identity/riverchat_identity.php /var/www/html/plugins/riverchat_identity/riverchat_identity.php
COPY riverchat_identity/boot-check.php /usr/local/lib/riverchat-email/boot-check.php
COPY --chmod=755 riverchat_identity/boot-check.sh /entrypoint-tasks/post-setup/zz-riverchat-email
COPY branding/leaf-logo.png /var/www/html/skins/elastic/images/leaf-logo.png
COPY branding/leaf-logo.png /usr/src/roundcubemail/skins/elastic/images/leaf-logo.png
COPY branding/watermark.html /var/www/html/skins/elastic/watermark.html
COPY branding/watermark.html /usr/src/roundcubemail/skins/elastic/watermark.html
RUN cp /var/www/html/plugins/riverchat_session/config.inc.php.dist \
  /var/www/html/plugins/riverchat_session/config.inc.php
