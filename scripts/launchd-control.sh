#!/usr/bin/env bash
set -euo pipefail

source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/launchd-env.sh"

LABEL="$MEOWHOOK_LAUNCHD_LABEL"
PLIST="$HOME/Library/LaunchAgents/${LABEL}.plist"
SERVICE="gui/$(id -u)/${LABEL}"

cmd="${1:-status}"

case "$cmd" in
  status)
    launchctl print "$SERVICE" | rg "state =|pid =|last exit code"
    ;;
  restart)
    launchctl kickstart -k "$SERVICE"
    ;;
  health)
    curl -fsS "$MEOWHOOK_HEALTH_URL"
    ;;
  logs)
    tail -f "$MEOWHOOK_LOG_OUT" "$MEOWHOOK_LOG_ERR"
    ;;
  plist)
    printf '%s\n' "$PLIST"
    ;;
  *)
    echo "Usage: $0 {status|restart|health|logs|plist}" >&2
    exit 2
    ;;
esac
