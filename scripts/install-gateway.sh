#!/bin/bash
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
conf="$HOME/.config/herdr-smart-notify"
mkdir -p "$conf"; chmod 700 "$conf"
if [ ! -e "$conf/config.json" ]; then
  (umask 077; cp "$root/config.example.json" "$conf/config.json")
fi
# Keep this separate from launchd registration so the user can test before autostart.
if [ -e "$conf/gateway.py" ]; then
  printf '%s\n' "Refusing to overwrite $conf/gateway.py; back up/remove it before upgrading." >&2
  exit 1
fi
cp "$root/src/gateway.py" "$conf/gateway.py"
bash "$root/scripts/install-bin.sh"
printf '%s\n' "Gateway installed: $conf/gateway.py" "Edit $conf/config.json to set provider credentials. Select runtime with herdr-smart-notify runtime gateway." "Test: python3 '$conf/gateway.py' --test-push" "Run: python3 '$conf/gateway.py' --dry-run"
