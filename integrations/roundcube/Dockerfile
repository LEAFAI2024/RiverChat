FROM roundcube/roundcubemail:1.7.5-apache

COPY riverchat_session /var/www/html/plugins/riverchat_session
RUN cp /var/www/html/plugins/riverchat_session/config.inc.php.dist \
  /var/www/html/plugins/riverchat_session/config.inc.php
