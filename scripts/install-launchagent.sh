#!/bin/bash
set -euo pipefail
conf="$HOME/.config/herdr-smart-notify"
label=dev.herdr.smart-notify.gateway
plist="$HOME/Library/LaunchAgents/$label.plist"
[ "$(uname)" = Darwin ] || { echo 'macOS only'; exit 1; }
[ -f "$conf/gateway.py" ] || { echo 'Run install-gateway.sh first'; exit 1; }
python=$(command -v python3)
hc=$(command -v hc)
mkdir -p "$(dirname "$plist")"
if [ -e "$plist" ]; then echo "LaunchAgent already exists: $plist"; exit 1; fi
"$python" - "$plist" "$python" "$hc" "$conf" "$label" <<'PY'
import json, plistlib, sys
from pathlib import Path
p, python, hc, conf, label = sys.argv[1:]
if json.loads(Path(conf,'config.json').read_text()).get('runtime') not in ('gateway','mod'):
    raise SystemExit('Set runtime to gateway or mod before installing the LaunchAgent')
with open(p,'xb') as f:
    plistlib.dump(dict(Label=label,ProgramArguments=[python,conf+'/gateway.py','--hc',hc],RunAtLoad=True,KeepAlive=True,ThrottleInterval=15,StandardOutPath=conf+'/gateway.log',StandardErrorPath=conf+'/gateway.log'),f)
PY
launchctl bootstrap "gui/$(id -u)" "$plist"
echo "Enabled $label. Logs: $conf/gateway.log"
