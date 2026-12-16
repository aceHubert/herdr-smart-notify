#!/bin/bash
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
bindir="${HERDR_SMART_NOTIFY_BIN_DIR:-$HOME/.local/bin}"
dest="$bindir/herdr-smart-notify"
mkdir -p "$bindir"
if [ -L "$dest" ] || { [ -e "$dest" ] && ! grep -q 'Herdr Smart Notify CLI' "$dest"; }; then
  echo "Refusing to overwrite unrelated command: $dest" >&2
  exit 1
fi
tmp=$(mktemp "$bindir/.herdr-smart-notify.XXXXXX")
trap 'rm -f "$tmp"' EXIT
install -m 755 "$root/bin/herdr-smart-notify" "$tmp"
mv -f "$tmp" "$dest"
echo "CLI installed: $dest (requires Python 3.9+)"
case ":$PATH:" in
  *":$bindir:"*) ;;
  *) echo "Add $bindir to PATH to use herdr-smart-notify directly." ;;
esac
