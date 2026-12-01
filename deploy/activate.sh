#!/usr/bin/env bash
# On the VPS as root, activate a complete release uploaded into releases/<id>.
set -euo pipefail
[[ $EUID == 0 && $# == 1 && $1 =~ ^[0-9A-Za-z][0-9A-Za-z_-]{0,80}$ ]]
base=/srv/qr-code-gen-5000
release="$base/releases/$1"
unit=/etc/systemd/system/qr5000.service
snippet=/etc/nginx/snippets/qr5000.conf
vhost=/etc/nginx/sites-available/index.itsadesign.ru
[[ -f "$release/backend/main.py" && -f "$release/backend/requirements.txt" ]]
[[ -f "$release/deploy/qr5000.service" && -f "$release/deploy/qr5000-nginx.conf" ]]
[[ $(readlink -f /etc/nginx/sites-enabled/index.itsadesign.ru) == "$vhost" ]]
exec 9>"$base/deploy.lock"
flock -x 9

if [[ ! -x "$release/.venv/bin/python" ]]; then
    python3 -m venv "$release/.venv"
fi
"$release/.venv/bin/python" -m pip --disable-pip-version-check install -q -r "$release/backend/requirements.txt"
"$release/.venv/bin/python" -m pip check
(cd "$release/backend" && "$release/.venv/bin/python" -m compileall -q .)
nginx -t

backup=$(mktemp -d "$base/backups/$(date -u +%Y%m%dT%H%M%SZ)-XXXXXX")
runuser -u qr5000 -- pg_dump --format=custom qr5000 > "$backup/qr5000.dump"
pg_restore --list "$backup/qr5000.dump" >/dev/null
cp -p "$vhost" "$backup/vhost"
[[ ! -e "$unit" ]] || cp -p "$unit" "$backup/unit"
[[ ! -e "$snippet" ]] || cp -p "$snippet" "$backup/snippet"
prior=$(readlink "$base/current" || true)
prior_enabled=$(systemctl is-enabled qr5000.service 2>/dev/null || true)
prior_active=$(systemctl is-active qr5000.service 2>/dev/null || true)
vhost_changed=0

restore_file() {
    if [[ -f "$1" ]]; then cp -p "$1" "$2"; else rm -f -- "$2"; fi
}
point_to() {
    ln -sfn "$1" "$base/.$2-next"
    mv -Tf "$base/.$2-next" "$base/$2"
}
rollback() {
    set +e
    echo "Activation failed. Restoring previous QR deployment." >&2
    if [[ $prior_active != active ]]; then systemctl stop qr5000.service; fi
    if [[ $prior_enabled != enabled ]]; then systemctl disable qr5000.service 2>/dev/null; fi
    if [[ -n "$prior" ]]; then point_to "$prior" current; else rm -f "$base/current"; fi
    restore_file "$backup/unit" "$unit"
    restore_file "$backup/snippet" "$snippet"
    if ((vhost_changed)) && cmp -s "$backup/candidate" "$vhost"; then
        cp -p "$backup/vhost" "$vhost"
    fi
    systemctl daemon-reload
    if [[ $prior_active == active ]]; then systemctl restart qr5000.service; fi
    nginx -t && systemctl reload nginx
    echo "QR database snapshot and earlier configuration: $backup" >&2
}
# Add the include only to the uniquely identified HTTPS virtual host.
# Prepare it in the private snapshot directory before touching live files.
python3 - "$vhost" "$backup/candidate" <<'PY'
from pathlib import Path
import re
import sys

source, target = map(Path, sys.argv[1:])
config = source.read_text()
include = '    include /etc/nginx/snippets/qr5000.conf;'
blocks = list(re.finditer(r'(?m)^server\s*\{', config))
matches = []
for index, block in enumerate(blocks):
    end = blocks[index + 1].start() if index + 1 < len(blocks) else len(config)
    body = config[block.end():end]
    name = re.search(r'(?m)^\s*server_name\s+index\.itsadesign\.ru\s*;', body)
    if name and re.search(r'(?m)^\s*listen\s+443\s+ssl\b', body):
        matches.append((block.end() + name.end(), body))
if len(matches) != 1:
    raise SystemExit('Expected exactly one HTTPS server for index.itsadesign.ru')
point, body = matches[0]
if re.search(r'(?m)^\s*location\s+[^\n{]*/qr-api', body):
    raise SystemExit('A QR route already exists directly in the virtual host')
if include.strip() not in (line.strip() for line in body.splitlines()):
    config = config[:point] + '\n' + include + config[point:]
target.write_text(config)
PY

trap 'result=$?; trap - EXIT; if ((result)); then rollback; fi; exit "$result"' EXIT
check_health() {
    # Old nginx workers may still serve the site's HTML fallback during reload.
    # Retry the complete status + JSON check until the QR handler is reachable.
    for attempt in {1..20}; do
        if curl --noproxy '*' -fsS --max-time 4 "$@" 2>/dev/null | \
                python3 -c 'import json,sys; assert json.load(sys.stdin)["status"] == "ok"' 2>/dev/null; then
            return 0
        fi
        sleep 1
    done
    echo "QR endpoint did not return a healthy database status: ${!#}" >&2
    return 1
}
point_to "$release" current
install -m 0644 "$release/deploy/qr5000.service" "$unit"
systemctl daemon-reload
systemctl enable qr5000.service
systemctl restart qr5000.service
check_health http://127.0.0.1:4396/health
install -m 0644 "$release/deploy/qr5000-nginx.conf" "$snippet"
if ! cmp -s "$backup/candidate" "$vhost"; then
    cmp -s "$backup/vhost" "$vhost"
    cat "$backup/candidate" > "$vhost"
    vhost_changed=1
fi
nginx -t
systemctl reload nginx
check_health --resolve index.itsadesign.ru:443:127.0.0.1 https://index.itsadesign.ru/qr-api/health
if [[ -n "$prior" && "$prior" != "$release" ]]; then point_to "$prior" previous; fi
echo "Active release: $release. Snapshot: $backup"
