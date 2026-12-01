#!/usr/bin/env bash
# On the VPS as root, provision the dedicated local account and PostgreSQL DB.
set -euo pipefail
[[ $EUID == 0 ]]
base=/srv/qr-code-gen-5000
if ! id qr5000 >/dev/null 2>&1; then
    useradd --system --user-group --no-create-home --home-dir "$base" --shell /usr/sbin/nologin qr5000
fi
install -d -m 0755 "$base" "$base/releases"
install -d -m 0700 "$base/backups"
if ! runuser -u postgres -- psql -Atqc "SELECT 1 FROM pg_roles WHERE rolname='qr5000'" | grep -qx 1; then
    runuser -u postgres -- createuser --no-createdb --no-createrole --no-superuser qr5000
fi
if ! runuser -u postgres -- psql -Atqc "SELECT 1 FROM pg_database WHERE datname='qr5000'" | grep -qx 1; then
    runuser -u postgres -- createdb --owner=qr5000 qr5000
fi
runuser -u qr5000 -- psql -d qr5000 -v ON_ERROR_STOP=1 -Atqc \
    "SELECT current_user, has_schema_privilege('public', 'CREATE')"
