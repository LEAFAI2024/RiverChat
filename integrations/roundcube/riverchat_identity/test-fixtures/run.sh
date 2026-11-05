#!/bin/sh
set -eu

openssl req -x509 -newkey rsa:2048 -nodes -days 1 \
  -keyout /tmp/riverchat-test-key.pem -out /tmp/riverchat-test-cert.pem \
  -subj '/CN=127.0.0.1' -addext 'subjectAltName=IP:127.0.0.1' >/dev/null 2>&1
mkdir -p /var/roundcube/config
cat > /var/roundcube/config/isolated-test.php <<'PHP'
<?php
$config['imap_host'] = 'ssl://127.0.0.1:1143';
$config['imap_conn_options'] = ['ssl' => [
    'verify_peer' => true,
    'verify_peer_name' => true,
    'cafile' => '/tmp/riverchat-test-cert.pem',
]];
PHP
php /test/imap.php >/tmp/riverchat-test-imap.log 2>&1 &
imap_pid=$!
/docker-entrypoint.sh apache2-foreground >/tmp/riverchat-test-apache.log 2>&1 &
apache_pid=$!
trap 'kill "$imap_pid" "$apache_pid" 2>/dev/null || true' EXIT
attempt=0
until curl -fsS 'http://127.0.0.1/?_task=login' >/dev/null 2>&1; do
  attempt=$((attempt + 1))
  if [ "$attempt" -ge 30 ]; then
    printf '%s\n' 'Synthetic Roundcube did not become ready'
    exit 1
  fi
  sleep 1
done
php /test/http.php
if [ "${RIVERCHAT_TEST_HOLD:-0}" = 1 ]; then
  touch /tmp/riverchat-test-ready
  wait "$apache_pid"
fi
