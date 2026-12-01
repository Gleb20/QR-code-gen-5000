#!/usr/bin/env bash
# From a checkout, send exactly the committed server code and activate it.
set -euo pipefail
repo=$(git rev-parse --show-toplevel)
revision=$(git -C "$repo" rev-parse HEAD)
[[ $revision =~ ^[0-9a-f]{40,64}$ ]]
archive=$(mktemp)
trap 'rm -f -- "$archive"' EXIT
git -C "$repo" archive -o "$archive" --format=tar "$revision" backend deploy
ssh_options=(-T -o BatchMode=yes -o StrictHostKeyChecking=yes -o ConnectTimeout=10)
vps=root@80.93.63.75
slot=$(ssh "${ssh_options[@]}" "$vps" 'mktemp /srv/qr-code-gen-5000/backups/upload-XXXXXXXX')
[[ $slot =~ ^/srv/qr-code-gen-5000/backups/upload-[a-zA-Z0-9]+$ ]]
ssh "${ssh_options[@]}" "$vps" "cat > '$slot'" < "$archive"
ssh "${ssh_options[@]}" "$vps" bash -s -- "$slot" "$revision" <<'REMOTE'
set -euo pipefail
slot=$1
revision=$2
root=/srv/qr-code-gen-5000/releases
staging=$(mktemp -d "$root/.upload-XXXXXXXX")
trap 'rm -f "$slot"; if [[ -d "$staging" ]]; then rm -rf -- "$staging"; fi' EXIT
tar --no-same-owner -xf "$slot" -C "$staging"
chmod 0755 "$staging"
if ! mv -Tn "$staging" "$root/$revision"; then
    [[ -d "$root/$revision" ]]
fi
bash "$root/$revision/deploy/activate.sh" "$revision"
REMOTE
