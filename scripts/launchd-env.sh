#!/usr/bin/env bash

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
LOCAL_ENV="${MEOWHOOK_LAUNCHD_ENV_FILE:-$PROJECT_ROOT/.meowhook-launchd.env}"

if [[ -f "$LOCAL_ENV" ]]; then
  # shellcheck source=/dev/null
  source "$LOCAL_ENV"
fi

export MEOWHOOK_LAUNCHD_LABEL="${MEOWHOOK_LAUNCHD_LABEL:-dev.meowhook}"
export MEOWHOOK_PROJECT_DIR="${MEOWHOOK_PROJECT_DIR:-$PROJECT_ROOT}"
export MEOWHOOK_HEALTH_URL="${MEOWHOOK_HEALTH_URL:-http://127.0.0.1:4310/healthz}"
export MEOWHOOK_LOG_OUT="${MEOWHOOK_LOG_OUT:-$HOME/Library/Logs/meowhook.out.log}"
export MEOWHOOK_LOG_ERR="${MEOWHOOK_LOG_ERR:-$HOME/Library/Logs/meowhook.err.log}"
