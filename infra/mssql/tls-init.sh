#!/bin/sh
# One-shot: creates the development CA and the server certificate of SQL Server in the volume `mssql-tls`.
# Idempotent: it keeps what exists, and issues the server certificate again if it is missing or expires within 30 days.
# Layout (each folder is mounted only where it is needed):
#   /tls/ca/ca.crt            public CA certificate: web, db-migrate, db-init, mssql
#   /tls/ca-private/ca.key    CA key: this service only
#   /tls/server/server.{crt,key}   server certificate and key: mssql only (key owned by uid 10001, mode 0600)
set -eu
umask 077
mkdir -p /tls/ca /tls/ca-private /tls/server

if [ ! -f /tls/ca-private/ca.key ] || [ ! -f /tls/ca/ca.crt ]; then
  rm -f /tls/server/server.crt /tls/server/server.key
  openssl genrsa -out /tls/ca-private/ca.key 4096 2>/dev/null
  openssl req -x509 -new -key /tls/ca-private/ca.key -sha256 -days 3650 \
    -subj "/CN=GC-HUB development CA (SQL Server)" \
    -addext "basicConstraints=critical,CA:TRUE,pathlen:0" \
    -addext "keyUsage=critical,keyCertSign,cRLSign" \
    -out /tls/ca/ca.crt
fi

if [ ! -f /tls/server/server.crt ] || [ ! -f /tls/server/server.key ] \
  || ! openssl x509 -in /tls/server/server.crt -noout -checkend 2592000 >/dev/null; then
  openssl genrsa -out /tls/server/server.key 3072 2>/dev/null
  openssl req -new -key /tls/server/server.key -subj "/CN=mssql" -out /tmp/server.csr
  printf '%s\n' \
    "basicConstraints=critical,CA:FALSE" \
    "keyUsage=critical,digitalSignature,keyEncipherment" \
    "extendedKeyUsage=serverAuth" \
    "subjectAltName=DNS:mssql,DNS:localhost,IP:127.0.0.1" > /tmp/server.ext
  openssl x509 -req -in /tmp/server.csr -CA /tls/ca/ca.crt -CAkey /tls/ca-private/ca.key -CAcreateserial \
    -CAserial /tmp/ca.srl -sha256 -days 825 -extfile /tmp/server.ext -out /tls/server/server.crt 2>/dev/null
fi

# The server key belongs to the user of the mssql image. The certificates are public.
chown -R 0:0 /tls/ca /tls/ca-private
chmod 755 /tls/ca /tls/server
chmod 644 /tls/ca/ca.crt /tls/server/server.crt
chmod 700 /tls/ca-private
chown 10001:10001 /tls/server/server.key
chmod 600 /tls/server/server.key
echo "mssql-tls: CA and server certificate ready."
