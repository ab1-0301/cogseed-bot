#!/bin/bash
# CogSeed source launcher. Each runtime variant owns its data, Electron
# userData, application identity, and single-instance lock.
set -euo pipefail

APP_DIR="$(cd "$(dirname "$0")" && pwd)"

usage() {
  cat <<'EOF'
Usage: ./run.sh

The source runtime identity is locked by this checkout's package.json.
Optional source/dev loopback debugging: COGSEED_DEV_CDP_PORT and
COGSEED_DEV_INSPECT_PORT (1024..65535). Debugging is off by default.
EOF
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "[CogSeed] Unknown argument: $1" >&2
      usage >&2
      exit 2
      ;;
  esac
  shift
done

# shellcheck source=scripts/lib/source-launch.sh
source "$APP_DIR/scripts/lib/source-launch.sh"
unset ELECTRON_RUN_AS_NODE

if [ ! -f "$APP_DIR/package.json" ]; then
  echo "[CogSeed] $APP_DIR/package.json not found; check the project directory layout." >&2
  exit 1
fi

is_wsl() {
  [ -n "${WSL_DISTRO_NAME:-}" ] || [ -n "${WSL_INTEROP:-}" ] || {
    [ -r /proc/version ] && grep -qiE 'microsoft|wsl' /proc/version
  }
}

if is_wsl; then
  if command -v cmd.exe >/dev/null 2>&1 && command -v wslpath >/dev/null 2>&1; then
    WIN_APP_DIR="$(wslpath -w "$APP_DIR")"
    cat >&2 <<EOF
[CogSeed] WSL/WSLg detected.
[CogSeed] Launching the Windows-native $VARIANT runtime via run.cmd.
EOF
    exec cmd.exe /d /s /c "pushd \"$WIN_APP_DIR\" && run.cmd"
  fi
  cat >&2 <<'EOF'
[CogSeed] WSL/WSLg detected, but cmd.exe/wslpath is unavailable.
[CogSeed] On Windows, launch CogSeed with run.cmd so Windows IME works normally.
EOF
  exit 1
fi

echo "[CogSeed] Starting source runtime: $VARIANT"
if command -v git >/dev/null 2>&1; then
  export COGSEED_BUILD_COMMIT="${COGSEED_BUILD_COMMIT:-$(git -C "$APP_DIR" rev-parse HEAD 2>/dev/null || true)}"
  if [ -z "${COGSEED_BUILD_DIRTY:-}" ]; then
    if [ -n "$(git -C "$APP_DIR" status --porcelain 2>/dev/null)" ]; then export COGSEED_BUILD_DIRTY=1; else export COGSEED_BUILD_DIRTY=0; fi
  fi
fi
export COGSEED_BUILD_CHANNEL="${COGSEED_BUILD_CHANNEL:-dev}"
export COGSEED_BUILD_TIME="${COGSEED_BUILD_TIME:-$(date -u +%Y-%m-%dT%H:%M:%SZ)}"
echo "[CogSeed] Build identity: ${COGSEED_BUILD_CHANNEL} ${COGSEED_BUILD_COMMIT:-unknown} dirty=${COGSEED_BUILD_DIRTY:-unknown}"

node "$APP_DIR/scripts/ensure-deps.cjs"
node "$APP_DIR/scripts/prepare-source-runtime.cjs" --variant="$VARIANT"

cd "$APP_DIR"
npm run rebuild:sqlite:electron
npm run build
if [ "$(uname -s)" = "Darwin" ]; then
  if [ -d "$APP_BUNDLE" ]; then
    ARGS=()
    if (( ${#DEBUG_ARGS[@]} > 0 )); then ARGS+=("${DEBUG_ARGS[@]}"); fi
    ARGS+=("$APP_DIR" "--cogseed-runtime-variant=$VARIANT")
    OPEN_ENV_ARGS=(--env 'COGSEED_RUNTIME_VARIANT=' --env 'COGSEED_SOURCE_RUNTIME_VARIANT=')
    for key in COGSEED_BUILD_CHANNEL COGSEED_BUILD_COMMIT COGSEED_BUILD_DIRTY COGSEED_BUILD_TIME; do
      OPEN_ENV_ARGS+=(--env "$key=${!key}")
    done
    for key in COGSEED_LOG_LEVEL COGSEED_API_BASE_URL COGSEED_UPDATE_FEED; do
      if [ -n "${!key:-}" ]; then OPEN_ENV_ARGS+=(--env "$key=${!key}"); fi
    done
    exec open -W -n "${OPEN_ENV_ARGS[@]}" "$APP_BUNDLE" --args "${ARGS[@]}"
  fi
fi

if (( ${#DEBUG_ARGS[@]} > 0 )); then
  exec "$APP_DIR/node_modules/.bin/electron" "${DEBUG_ARGS[@]}" "$APP_DIR" "--cogseed-runtime-variant=$VARIANT"
fi
exec "$APP_DIR/node_modules/.bin/electron" "$APP_DIR" "--cogseed-runtime-variant=$VARIANT"
