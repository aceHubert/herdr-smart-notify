#!/bin/bash
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
conf="$HOME/.config/herdr-smart-notify"
app_home="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"
dest="$app_home/mods/smart-notify"
mkdir -p "$conf" "$app_home/mods"
chmod 700 "$conf"
if [ ! -e "$conf/config.json" ]; then
  (umask 077; cp "$root/config.example.json" "$conf/config.json")
fi
if [ -e "$dest" ]; then
  printf '%s\n' "Refusing to overwrite $dest. Back up/remove it before upgrading." >&2
  exit 1
fi
# Check the native mod before installing if the CLI is available.
if command -v herdr-app >/dev/null 2>&1; then
  herdr-app check "$root/src/mod"
else
  echo 'Warning: herdr-app CLI unavailable; run herdr-app check before enabling.' >&2
fi
mkdir -p "$dest"
cp "$root/src/mod/"*.js "$root/src/mod/mod.json" "$dest/"
bash "$root/scripts/install-bin.sh"
printf '%s\n' "Mod installed: $dest" "Edit $conf/config.json to set provider credentials. Select runtime with herdr-smart-notify runtime mod." 'Show one docked copy in Herdr; leave the app running.'
