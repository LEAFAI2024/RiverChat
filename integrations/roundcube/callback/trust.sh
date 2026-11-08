#!/bin/sh
set -eu

# The optional callback overlay mounts only its public CA, never the CA private key.
ca=/run/leaf-email-callback/ca.crt
if [ ! -e "$ca" ]; then
    exit 0
fi
if [ ! -f "$ca" ] || [ -L "$ca" ]; then
    echo 'EMAIL_CALLBACK_CA_INVALID' >&2
    exit 1
fi
openssl x509 -in "$ca" -noout -checkend 86400 >/dev/null
openssl verify -CAfile "$ca" "$ca" >/dev/null
cp "$ca" /usr/local/share/ca-certificates/leaf-email-callback.crt
update-ca-certificates >/dev/null
