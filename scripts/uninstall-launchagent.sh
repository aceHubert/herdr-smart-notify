#!/bin/bash
set -euo pipefail
label=dev.herdr.smart-notify.gateway
plist="$HOME/Library/LaunchAgents/$label.plist"
if [ -f "$plist" ]; then
  launchctl bootout "gui/$(id -u)" "$plist" || true
  rm -- "$plist"
fi
# Deliberately retain configuration, credentials and gateway code.
